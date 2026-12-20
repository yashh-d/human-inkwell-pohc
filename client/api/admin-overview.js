/**
 * GET /api/admin-overview — internal usage numbers for the Human Ink team.
 *
 * Admin only. The caller must send a professor bearer token (same check as
 * /api/assignments) AND their professor `username` must be listed in the
 * comma-separated env var ADMIN_USERNAMES. If that var is unset, nobody gets in.
 *   401 → no valid professor session
 *   403 → a professor, but not an admin
 *
 * Query: ?exclude_test=0 includes test rows (default is to leave them out).
 *
 * Returns aggregates and summary rows only. It never selects `detail`,
 * `pending_text`, or anything from paste_events.
 */
const { send, lc, serviceClient, resolveProfessor } = require('./_accounts');

const DAY_MS = 24 * 60 * 60 * 1000;
const STUCK_WINDOW_DAYS = 14;
const STUCK_MIN_KEYSTROKES = 1000;
const DAILY_DAYS = 30;
const PAGE = 1000;

// Rows whose email or name matches any of these are our own test data.
const TEST_RE = /ydevarshi|john\.doe|john doe|yash/i;
const isTest = (...vals) => vals.some((v) => v != null && TEST_RE.test(String(v)));

function adminUsernames() {
  return String(process.env.ADMIN_USERNAMES || '')
    .split(',')
    .map(lc)
    .filter(Boolean);
}

/** Read every row of a table (PostgREST caps a single response at 1000 rows). */
async function fetchAll(supabase, table, columns, orderBy, since) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    let q = supabase.from(table).select(columns);
    if (since) q = q.gte(since.column, since.value);
    const { data, error } = await q.order(orderBy, { ascending: true }).range(from, from + PAGE - 1);
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < PAGE) return rows;
  }
}

const ms = (iso) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

/** One person = their email, or their name when no email was recorded. */
const studentKey = (s) => lc(s.student_email) || (lc(s.student_name) ? `name:${lc(s.student_name)}` : '');

/**
 * Pure aggregation, kept separate from the handler so it can be run against a
 * snapshot of rows. Every input row is already limited to safe columns.
 */
function buildOverview({ submissions, sessions, professors, assignments, schools, excludeTest, now }) {
  const subs = excludeTest ? submissions.filter((s) => !isTest(s.student_email, s.student_name)) : submissions;
  const sess = excludeTest ? sessions.filter((w) => !isTest(w.author_email)) : sessions;

  // --- Headline counts ---
  const publishedStudents = new Set();
  let last7 = 0;
  for (const s of subs) {
    const k = studentKey(s);
    if (k) publishedStudents.add(k);
    const t = ms(s.published_at);
    if (t != null && t >= now - 7 * DAY_MS) last7 += 1;
  }
  const sessionStudents = new Set();
  for (const w of sess) if (lc(w.author_email)) sessionStudents.add(lc(w.author_email));

  // --- Per professor, per assignment ---
  const byAssignment = new Map();
  for (const s of subs) {
    if (!s.assignment_id) continue;
    let a = byAssignment.get(s.assignment_id);
    if (!a) {
      a = { count: 0, students: new Set(), last: null };
      byAssignment.set(s.assignment_id, a);
    }
    a.count += 1;
    const k = studentKey(s);
    if (k) a.students.add(k);
    if (s.published_at && (!a.last || s.published_at > a.last)) a.last = s.published_at;
  }
  const schoolName = new Map((schools || []).map((sc) => [sc.id, sc.name]));
  const profRows = new Map();
  for (const p of professors) {
    profRows.set(p.id, {
      username: p.username || null,
      name: p.name || null,
      school: schoolName.get(p.school_id) || null,
      submission_count: 0,
      assignments: [],
    });
  }
  for (const a of assignments) {
    let row = profRows.get(a.professor_id);
    if (!row) {
      row = { username: null, name: 'Unknown professor', school: null, submission_count: 0, assignments: [] };
      profRows.set(a.professor_id || 'unknown', row);
    }
    const agg = byAssignment.get(a.id);
    row.assignments.push({
      title: a.title,
      join_code: a.join_code,
      created_at: a.created_at,
      submission_count: agg ? agg.count : 0,
      distinct_students: agg ? agg.students.size : 0,
      last_submission_at: agg ? agg.last : null,
    });
    row.submission_count += agg ? agg.count : 0;
  }
  const professorList = [...profRows.values()];
  for (const p of professorList) {
    p.assignments.sort((x, y) => String(y.created_at || '').localeCompare(String(x.created_at || '')));
  }
  professorList.sort(
    (x, y) => y.submission_count - x.submission_count || String(x.username || x.name || '').localeCompare(String(y.username || y.name || '')),
  );

  // --- Unattached submissions ---
  const unattached = subs
    .filter((s) => !s.assignment_id)
    .sort((x, y) => String(y.published_at || '').localeCompare(String(x.published_at || '')))
    .map((s) => ({
      share_slug: s.share_slug,
      student_name: s.student_name || null,
      student_email: s.student_email || null,
      published_at: s.published_at,
      authorship_score: s.authorship_score,
      ai_score: s.ai_score,
      band: s.band,
    }));

  // --- Captured but not published ---
  // Group recent sessions by person + document. A group is "stuck" when it has
  // real writing in it and that person has published nothing since it began.
  const since = now - STUCK_WINDOW_DAYS * DAY_MS;
  const groups = new Map();
  let recentWithoutEmail = 0;
  for (const w of sess) {
    const end = ms(w.ended_at) ?? ms(w.started_at);
    if (end == null || end < since) continue;
    const email = lc(w.author_email);
    if (!email) {
      recentWithoutEmail += 1;
      continue;
    }
    const key = `${email}\n${w.doc_id}`;
    let g = groups.get(key);
    if (!g) {
      g = { email, doc_title: null, keystrokes: 0, active_ms: 0, first: null, last: null, lastTitleAt: -1 };
      groups.set(key, g);
    }
    g.keystrokes += Number(w.keystroke_count) || 0;
    g.active_ms += Number(w.active_ms) || 0;
    const start = ms(w.started_at) ?? end;
    if (g.first == null || start < g.first) g.first = start;
    if (g.last == null || end > g.last) g.last = end;
    if (w.doc_title && end > g.lastTitleAt) {
      g.doc_title = w.doc_title;
      g.lastTitleAt = end;
    }
  }
  // Deliberately checked against ALL submissions, test rows included.
  const latestPublish = new Map();
  for (const s of submissions) {
    const email = lc(s.student_email);
    const t = ms(s.published_at);
    if (!email || t == null) continue;
    if (!latestPublish.has(email) || t > latestPublish.get(email)) latestPublish.set(email, t);
  }
  const stuck = [];
  for (const g of groups.values()) {
    if (g.keystrokes < STUCK_MIN_KEYSTROKES) continue;
    const published = latestPublish.get(g.email);
    if (published != null && published >= g.first) continue;
    stuck.push({
      email: g.email,
      doc_title: g.doc_title,
      keystrokes: g.keystrokes,
      active_minutes: Math.round(g.active_ms / 60000),
      last_activity: new Date(g.last).toISOString(),
    });
  }
  stuck.sort((x, y) => y.last_activity.localeCompare(x.last_activity));

  // --- Daily submissions, last 30 days (UTC days, oldest first) ---
  const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
  const perDay = new Map();
  for (let i = DAILY_DAYS - 1; i >= 0; i -= 1) perDay.set(dayKey(now - i * DAY_MS), 0);
  for (const s of subs) {
    const t = ms(s.published_at);
    if (t == null) continue;
    const k = dayKey(t);
    if (perDay.has(k)) perDay.set(k, perDay.get(k) + 1);
  }

  return {
    generated_at: new Date(now).toISOString(),
    exclude_test: !!excludeTest,
    counts: {
      students_published: publishedStudents.size,
      submissions_total: subs.length,
      submissions_7d: last7,
      students_with_sessions: sessionStudents.size,
      professors: professors.length,
      assignments: assignments.length,
      unattached: unattached.length,
      stuck: stuck.length,
      recent_sessions_without_email: recentWithoutEmail,
    },
    professors: professorList,
    unattached,
    stuck,
    daily: [...perDay].map(([date, count]) => ({ date, count })),
  };
}

/** Load the safe columns only. `detail` and `pending_text` are never selected. */
async function loadRows(supabase) {
  const [submissions, sessions, professors, assignments, schools] = await Promise.all([
    fetchAll(
      supabase,
      'submissions',
      'id, share_slug, student_email, student_name, assignment_id, authorship_score, ai_score, band, published_at',
      'id',
    ),
    fetchAll(
      supabase,
      'writing_sessions',
      'id, author_email, doc_id, doc_title, started_at, ended_at, active_ms, keystroke_count',
      'id',
    ),
    fetchAll(supabase, 'profiles', 'id, username, name, school_id, role', 'id').then((rows) =>
      rows.filter((p) => p.role === 'professor'),
    ),
    fetchAll(supabase, 'assignments', 'id, title, join_code, professor_id, created_at', 'id'),
    fetchAll(supabase, 'schools', 'id, name', 'id'),
  ]);
  return { submissions, sessions, professors, assignments, schools };
}

const handler = async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });

  const { supabase, error: clientErr } = serviceClient();
  if (clientErr) return send(res, 500, { error: clientErr });

  const prof = await resolveProfessor(req, supabase);
  if (!prof) return send(res, 401, { error: 'Sign in required' });

  const admins = adminUsernames();
  const username = lc(prof.username);
  if (!username || !admins.includes(username)) return send(res, 403, { error: 'Not an admin account' });

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const flag = lc(url.searchParams.get('exclude_test'));
  const excludeTest = !(flag === '0' || flag === 'false');

  try {
    const rows = await loadRows(supabase);
    res.setHeader('Cache-Control', 'no-store');
    return send(res, 200, buildOverview({ ...rows, excludeTest, now: Date.now() }));
  } catch (e) {
    console.error('admin-overview', e);
    return send(res, 500, { error: 'Could not load the overview' });
  }
};

module.exports = handler;
module.exports.buildOverview = buildOverview;
module.exports.loadRows = loadRows;
