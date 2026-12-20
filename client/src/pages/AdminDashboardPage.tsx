import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { professorAuthConfigured, getSession, onAuthChange, signOut } from '../professorAuth';
import { getAdminOverview, AdminOverviewError, type AdminOverview } from '../submissionsApi';

/**
 * /admin: internal usage overview for the Human Ink team. Uses the professor
 * login (no separate auth). The server decides who is an admin (ADMIN_USERNAMES)
 * and only ever returns summary rows, so nothing here is gated client-side beyond
 * sending signed-out visitors to /login.
 */
type Phase = 'loading' | 'login' | 'forbidden' | 'error' | 'ready';

export default function AdminDashboardPage() {
  const [token, setToken] = useState<string | null>(null);
  const [sessionChecked, setSessionChecked] = useState(false);
  const [phase, setPhase] = useState<Phase>('loading');
  const [excludeTest, setExcludeTest] = useState(true);
  const [data, setData] = useState<AdminOverview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!professorAuthConfigured()) {
      setSessionChecked(true);
      return;
    }
    getSession().then((s) => {
      setToken(s?.access_token ?? null);
      setSessionChecked(true);
    });
    return onAuthChange((s) => setToken(s?.access_token ?? null));
  }, []);

  useEffect(() => {
    if (!sessionChecked) return;
    if (!token) {
      setPhase('login');
      return;
    }
    let alive = true;
    setRefreshing(true);
    getAdminOverview(token, excludeTest)
      .then((d) => {
        if (!alive) return;
        setData(d);
        setErr(null);
        setPhase('ready');
      })
      .catch((e) => {
        if (!alive) return;
        const status = e instanceof AdminOverviewError ? e.status : 0;
        if (status === 401) setPhase('login');
        else if (status === 403) setPhase('forbidden');
        else {
          setErr(e instanceof Error ? e.message : 'Could not load the overview.');
          setPhase('error');
        }
      })
      .finally(() => {
        if (alive) setRefreshing(false);
      });
    return () => {
      alive = false;
    };
  }, [token, sessionChecked, excludeTest, reloadTick]);

  if (phase === 'login') return <Navigate to="/login" replace />;

  if (phase === 'loading') return <Shell><p style={muted}>Loading…</p></Shell>;

  if (phase === 'forbidden') {
    return (
      <Shell>
        <h1 style={h1}>Not an admin account</h1>
        <p style={muted}>This account can sign in, but it is not on the admin list.</p>
        <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
          <Link to="/dashboard" style={{ ...ghost, textDecoration: 'none' }}>Go to dashboard</Link>
          <button style={ghost} onClick={() => signOut()}>Sign out</button>
        </div>
      </Shell>
    );
  }

  if (phase === 'error' || !data) {
    return (
      <Shell>
        <h1 style={h1}>Could not load the overview</h1>
        <p style={errText}>{err || 'Something went wrong.'}</p>
        <button style={{ ...ghost, marginTop: 12 }} onClick={() => setReloadTick((n) => n + 1)}>Try again</button>
      </Shell>
    );
  }

  const c = data.counts;
  const maxDaily = Math.max(1, ...data.daily.map((d) => d.count));
  const assignmentRows = data.professors.flatMap((p) =>
    p.assignments.map((a, i) => ({ p, a, first: i === 0 })),
  );
  const idleProfessors = data.professors.filter((p) => p.assignments.length === 0);

  return (
    <Shell wide>
      <div style={topBar}>
        <div>
          <div style={eyebrowCyan}><span style={eyebrowTick} />Internal</div>
          <h1 style={h1}>Admin overview</h1>
          <p style={muted}>Updated {fmtWhen(data.generated_at)}{refreshing ? ' · refreshing…' : ''}</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button style={ghost} onClick={() => setReloadTick((n) => n + 1)} disabled={refreshing}>Refresh</button>
          <button style={ghost} onClick={() => signOut()}>Sign out</button>
        </div>
      </div>

      <label style={toggleRow}>
        <input
          type="checkbox"
          checked={excludeTest}
          onChange={(e) => setExcludeTest(e.target.checked)}
        />
        Hide test data
      </label>

      <div style={statGrid}>
        <Stat label="Students who published" value={c.students_published} />
        <Stat label="Submissions" value={c.submissions_total} />
        <Stat label="Submissions, last 7 days" value={c.submissions_7d} />
        <Stat label="Students with captured writing" value={c.students_with_sessions} />
        <Stat label="Professors" value={c.professors} />
        <Stat label="Assignments" value={c.assignments} />
      </div>

      <Panel title="Submissions per day" note="Last 30 days. Days are counted in UTC.">
        <div style={barRow}>
          {data.daily.map((d) => (
            <div key={d.date} style={barCol} title={`${d.date}: ${d.count}`}>
              <span style={barNum}>{d.count || ''}</span>
              <div
                style={{
                  ...bar,
                  height: d.count ? Math.max(4, Math.round((d.count / maxDaily) * 64)) : 2,
                  background: d.count ? CYAN : LINE,
                }}
              />
            </div>
          ))}
        </div>
        <div style={barAxis}>
          <span>{fmtDay(data.daily[0]?.date)}</span>
          <span>{fmtDay(data.daily[data.daily.length - 1]?.date)}</span>
        </div>
      </Panel>

      <Panel title="By professor and assignment">
        {assignmentRows.length === 0 ? (
          <p style={muted}>No assignments yet.</p>
        ) : (
          <div style={scrollX}>
            <table style={table}>
              <thead>
                <tr>
                  <th style={th}>Professor</th>
                  <th style={th}>Assignment</th>
                  <th style={thc}>Submissions</th>
                  <th style={thc}>Students</th>
                  <th style={thr}>Most recent</th>
                </tr>
              </thead>
              <tbody>
                {assignmentRows.map(({ p, a, first }) => (
                  <tr key={`${p.username || p.name}-${a.join_code}`}>
                    <td style={td}>
                      {first ? (
                        <>
                          <strong>{p.name || p.username || 'Unknown'}</strong>
                          {p.username ? <span style={faintText}> @{p.username}</span> : null}
                          {p.school ? <div style={faintText}>{p.school}</div> : null}
                        </>
                      ) : null}
                    </td>
                    <td style={td}>
                      {a.title} <span style={codePill}>{a.join_code}</span>
                    </td>
                    <td style={tdc}>{a.submission_count}</td>
                    <td style={tdc}>{a.distinct_students}</td>
                    <td style={tdr}>{fmtWhen(a.last_submission_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {idleProfessors.length > 0 && (
          <p style={{ ...muted, marginTop: 10 }}>
            No assignments yet: {idleProfessors.map((p) => p.name || p.username || 'Unknown').join(', ')}
          </p>
        )}
      </Panel>

      <Panel
        title={`Unattached submissions (${c.unattached})`}
        note="Published, but not attached to any assignment, so no professor sees them in a roster."
      >
        {data.unattached.length === 0 ? (
          <p style={muted}>None.</p>
        ) : (
          <div style={scrollX}>
            <table style={table}>
              <thead>
                <tr>
                  <th style={th}>Student</th>
                  <th style={thc}>Process</th>
                  <th style={thc}>AI</th>
                  <th style={thr}>Published</th>
                </tr>
              </thead>
              <tbody>
                {data.unattached.map((s) => (
                  <tr key={s.share_slug}>
                    <td style={td}>
                      <Link to={`/s/${s.share_slug}`} style={studentLink}>
                        {s.student_name || s.student_email || 'Unknown'}
                      </Link>
                      {s.student_name && s.student_email ? <div style={faintText}>{s.student_email}</div> : null}
                    </td>
                    <td style={tdc}><ScorePill v={s.authorship_score} band={s.band} /></td>
                    <td style={tdc}><AiPill v={s.ai_score} /></td>
                    <td style={tdr}>{fmtWhen(s.published_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel
        title={`Captured but not published (${c.stuck})`}
        note="Wrote at least 1,000 keystrokes in a document in the last 14 days and has not published anything since. These people may be stuck."
      >
        {data.stuck.length === 0 ? (
          <p style={muted}>Nobody right now.</p>
        ) : (
          <div style={scrollX}>
            <table style={table}>
              <thead>
                <tr>
                  <th style={th}>Email</th>
                  <th style={th}>Document</th>
                  <th style={thc}>Keystrokes</th>
                  <th style={thc}>Active min</th>
                  <th style={thr}>Last activity</th>
                </tr>
              </thead>
              <tbody>
                {data.stuck.map((s, i) => (
                  <tr key={`${s.email}-${i}`}>
                    <td style={td}>{s.email}</td>
                    <td style={td}>{s.doc_title || 'Untitled'}</td>
                    <td style={tdc}>{s.keystrokes.toLocaleString()}</td>
                    <td style={tdc}>{s.active_minutes}</td>
                    <td style={tdr}>{fmtWhen(s.last_activity)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {c.recent_sessions_without_email > 0 && (
          <p style={{ ...muted, marginTop: 10 }}>
            {c.recent_sessions_without_email} recent session{c.recent_sessions_without_email === 1 ? ' has' : 's have'} no
            email and cannot be matched to a person.
          </p>
        )}
      </Panel>
    </Shell>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div style={statCard}>
      <div style={statValue}>{value.toLocaleString()}</div>
      <div style={statLabel}>{label}</div>
    </div>
  );
}

function Panel({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <div style={panel}>
      <div style={{ fontWeight: 700, fontSize: 16 }}>{title}</div>
      {note ? <p style={{ ...muted, fontSize: 13.5, marginTop: 2 }}>{note}</p> : null}
      <div style={{ marginTop: 12 }}>{children}</div>
    </div>
  );
}

function fmtWhen(iso?: string | null) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function fmtDay(day?: string) {
  if (!day) return '';
  const d = new Date(`${day}T00:00:00Z`);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

type Band = 'green' | 'yellow' | 'red' | null;

function ScorePill({ v, band }: { v: number | null; band: Band }) {
  const color = band === 'green' ? '#059669' : band === 'yellow' ? '#d97706' : band === 'red' ? '#dc2626' : FAINT;
  return <span style={{ ...scorePill, color, borderColor: color }}>{v ?? '-'}</span>;
}
function AiPill({ v }: { v: number | null }) {
  const color = v == null ? FAINT : v < 30 ? '#059669' : v <= 70 ? '#d97706' : '#dc2626';
  return <span style={{ ...scorePill, color, borderColor: color }}>{v == null ? '-' : `${v}%`}</span>;
}

function Shell({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <div style={page}>
      <div style={{ maxWidth: wide ? 980 : 440, margin: '0 auto', padding: '56px 22px 72px' }}>
        {children}
        <Link to="/" style={homeLink}>← Home</Link>
      </div>
    </div>
  );
}

// Same design tokens as ProfessorDashboardPage: light canvas, ink text, cyan as
// a sparing accent, hairline borders, white cards.
const FONT = "'Space Grotesk', 'Inter', system-ui, sans-serif";
const INK = '#0b0d0e';
const MUTED = 'rgba(11, 13, 14, 0.56)';
const FAINT = 'rgba(11, 13, 14, 0.40)';
const LINE = 'rgba(11, 13, 14, 0.10)';
const LINE_SOFT = 'rgba(11, 13, 14, 0.07)';
const CYAN = '#00b4d8';
const CYAN_INK = '#075985';

const page: React.CSSProperties = {
  minHeight: '100vh',
  background: 'radial-gradient(120% 70% at 88% -8%, rgba(0, 180, 216, 0.07), transparent 60%), #fbfcfd',
  color: INK,
  fontFamily: FONT,
};
const h1: React.CSSProperties = { fontSize: 30, fontWeight: 700, letterSpacing: '-0.02em', margin: '0 0 4px' };
const muted: React.CSSProperties = { color: MUTED, fontSize: 14.5, lineHeight: 1.6, margin: 0 };
const faintText: React.CSSProperties = { color: FAINT, fontSize: 12.5, fontWeight: 500 };
const ghost: React.CSSProperties = { padding: '9px 15px', borderRadius: 9, border: '1px solid ' + LINE, background: '#fff', color: INK, fontSize: 13.5, fontWeight: 600, cursor: 'pointer', fontFamily: FONT };
const errText: React.CSSProperties = { color: '#dc2626', fontSize: 13.5, marginTop: 10 };
const topBar: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 4 };
const toggleRow: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 8, marginTop: 16, fontSize: 14, fontWeight: 600, cursor: 'pointer' };
const statGrid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginTop: 16 };
const statCard: React.CSSProperties = { border: '1px solid ' + LINE, borderRadius: 14, background: '#fff', padding: '14px 16px' };
const statValue: React.CSSProperties = { fontSize: 28, fontWeight: 700, letterSpacing: '-0.02em' };
const statLabel: React.CSSProperties = { color: MUTED, fontSize: 13, marginTop: 2 };
const panel: React.CSSProperties = { border: '1px solid ' + LINE, borderRadius: 14, background: '#fff', padding: '16px 16px 14px', marginTop: 14 };
const scrollX: React.CSSProperties = { overflowX: 'auto' };
const barRow: React.CSSProperties = { display: 'flex', alignItems: 'flex-end', gap: 3, height: 84 };
const barCol: React.CSSProperties = { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%' };
const bar: React.CSSProperties = { width: '100%', borderRadius: 3 };
const barNum: React.CSSProperties = { fontSize: 10.5, fontWeight: 700, color: CYAN_INK, lineHeight: '14px', height: 14 };
const barAxis: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', color: FAINT, fontSize: 12, marginTop: 6 };
const eyebrowCyan: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 11, fontWeight: 700, letterSpacing: 0.8, textTransform: 'uppercase', color: CYAN_INK, marginBottom: 9 };
const eyebrowTick: React.CSSProperties = { width: 16, height: 2, borderRadius: 2, background: CYAN, display: 'inline-block' };
const codePill: React.CSSProperties = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12, fontWeight: 700, letterSpacing: 0.5, color: CYAN_INK, background: 'rgba(0, 180, 216, 0.10)', border: '1px solid rgba(0, 180, 216, 0.28)', borderRadius: 7, padding: '3px 8px', whiteSpace: 'nowrap' };
const table: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 13.5 };
const th: React.CSSProperties = { textAlign: 'left', padding: '8px 6px', color: FAINT, fontWeight: 600, borderBottom: '1px solid ' + LINE, whiteSpace: 'nowrap' };
const thc: React.CSSProperties = { ...th, textAlign: 'center' };
const thr: React.CSSProperties = { ...th, textAlign: 'right' };
const td: React.CSSProperties = { padding: '10px 6px', borderBottom: '1px solid ' + LINE_SOFT, verticalAlign: 'top' };
const tdc: React.CSSProperties = { ...td, textAlign: 'center' };
const tdr: React.CSSProperties = { ...td, textAlign: 'right', color: MUTED, whiteSpace: 'nowrap' };
const studentLink: React.CSSProperties = { color: CYAN_INK, textDecoration: 'none', fontWeight: 600 };
const scorePill: React.CSSProperties = { display: 'inline-block', minWidth: 34, padding: '2px 8px', borderRadius: 999, border: '1px solid', fontWeight: 700, fontSize: 12.5 };
const homeLink: React.CSSProperties = { color: CYAN_INK, fontSize: 14, fontWeight: 600, textDecoration: 'none', display: 'inline-block', marginTop: 28 };
