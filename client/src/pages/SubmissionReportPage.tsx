import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import PublishProofPage from './PublishProofPage';
import {
  fetchSubmission,
  listAssignments,
  attachSubmission,
  aiCheckStillRunning,
  type SubmissionView,
  type AssignmentRow,
} from '../submissionsApi';
import { getSession } from '../professorAuth';

/**
 * /s/:slug — the shareable report link.
 *
 *   • Anyone with the link sees the SUMMARY (process + AI score + band).
 *   • A signed-in PROFESSOR additionally gets the full detailed report (rendered
 *     by PublishProofPage in reportOnly mode) plus who submitted.
 *
 * We pass the professor's Supabase access token to the API; the server decides
 * what to return. Students never see the detail here — even for their own work.
 */
export default function SubmissionReportPage() {
  const { slug = '' } = useParams();
  const [view, setView] = useState<SubmissionView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let hadView = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // The AI check is scored on the server shortly after a submission is created
    // (its GPU worker may cold-start first). Re-fetch on a short backoff until the
    // model result lands so it "just appears" here without a reload. A failed poll
    // on an already-rendered report is ignored rather than blanking the page.
    const POLL_MS = [6_000, 10_000, 15_000, 20_000, 30_000, 30_000, 30_000];
    let attempt = 0;
    // Only keep polling for a check that was actually started and is still inside
    // its window — never for rows that have nothing to score or predate the check.
    // The server tells us authoritatively whether a score is still coming (text is
    // retained and unscored). Poll on that; fall back to the time window for rows
    // that predate the flag.
    const pending = (v: SubmissionView) => {
      if (v.aiScorePending) return true;
      if (!aiCheckStillRunning(v.published_at)) return false;
      if (v.viewer === 'professor') {
        return v.detail?.aiCheck === 'queued' && v.detail?.aiDetection?.source !== 'model';
      }
      return v.summary.ai_score == null;
    };
    const load = async () => {
      try {
        const session = await getSession();
        const data = await fetchSubmission(slug, session?.access_token);
        if (!alive) return;
        setView(data);
        hadView = true;
        if (pending(data) && attempt < POLL_MS.length) {
          timer = setTimeout(load, POLL_MS[attempt++]);
        }
      } catch (e) {
        if (alive && !hadView) setError(e instanceof Error ? e.message : 'Could not load this report.');
      }
    };
    load();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [slug]);

  if (error) {
    return (
      <div style={box}>
        <h1 style={h1}>Report unavailable</h1>
        <p style={muted}>{error}</p>
        <Link to="/" style={link}>← Home</Link>
      </div>
    );
  }
  if (!view) {
    return (
      <div style={box}>
        <p style={muted}>Loading report…</p>
      </div>
    );
  }

  // Professor: full detailed report from the stored proof.
  if (view.viewer === 'professor' && view.detail) {
    const who = view.student?.name || view.student?.email || 'this student';
    return (
      <div>
        <div style={profBar}>
          <div style={profBarInfo}>
            <span style={profBadge}>Professor view</span>
            <span style={profWho}>{who}</span>
            {view.assignment && <span style={profAsg}>{view.assignment.title}</span>}
          </div>
          <div style={profBarActions}>
            <CopyLinkButton slug={slug} />
            <AttachControl slug={slug} attached={view.assignment} />
            <Link to="/dashboard" style={dashLink}>Dashboard →</Link>
          </div>
        </div>
        <PublishProofPage
          injectedProof={view.detail}
          injectedPasteEvents={view.pasteEvents ?? undefined}
          publishedAt={view.published_at}
          submissionSlug={slug}
          aiScorePending={view.aiScorePending}
          reportOnly
        />
      </div>
    );
  }

  // Public / student: summary only.
  return <SummaryOnly view={view} />;
}

/** Copies the shareable /s/:slug link for this student's report. */
function CopyLinkButton({ slug }: { slug: string }) {
  const [copied, setCopied] = useState(false);
  const url =
    typeof window !== 'undefined' ? window.location.href : `/s/${slug}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard blocked — no-op */
    }
  };
  return (
    <button style={ghostSm} onClick={copy}>
      {copied ? 'Link copied' : 'Copy student link'}
    </button>
  );
}

/**
 * Lets the professor attach this submission to one of their assignments, if it
 * isn't already in one. Loads the professor's assignments with their token.
 */
function AttachControl({
  slug,
  attached,
}: {
  slug: string;
  attached: SubmissionView['assignment'];
}) {
  const [assignments, setAssignments] = useState<AssignmentRow[] | null>(null);
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(attached?.title ?? null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (attached) return; // already in an assignment; nothing to load
    let alive = true;
    getSession().then((s) => {
      if (!s?.access_token) return;
      listAssignments(s.access_token)
        .then((a) => alive && setAssignments(a))
        .catch(() => alive && setAssignments([]));
    });
    return () => {
      alive = false;
    };
  }, [attached]);

  const attach = async () => {
    if (!choice) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await attachSubmission({ slug, assignment_id: choice });
      setDone(r.assignment.title);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not attach.');
    } finally {
      setBusy(false);
    }
  };

  if (done) return <span style={attachedTag}>In: {done}</span>;
  if (!assignments || assignments.length === 0) return null;

  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
      <select style={selectSm} value={choice} onChange={(e) => setChoice(e.target.value)}>
        <option value="">Add to assignment…</option>
        {assignments.map((a) => (
          <option key={a.id} value={a.id}>
            {a.title}
          </option>
        ))}
      </select>
      <button style={{ ...primarySm, opacity: choice && !busy ? 1 : 0.5 }} disabled={!choice || busy} onClick={attach}>
        {busy ? 'Adding…' : 'Add'}
      </button>
      {err && <span style={errSm}>{err}</span>}
    </span>
  );
}

function SummaryOnly({ view }: { view: SubmissionView }) {
  const s = view.summary;
  // Tones dark enough to read on white.
  const tone = (c: 'green' | 'yellow' | 'red' | null) =>
    c === 'green' ? '#119b62' : c === 'yellow' ? '#c47b00' : c === 'red' ? '#d93232' : '#9c9d9f';
  const bandColor = tone(s.band ?? null);
  const aiColor = tone(s.ai_score == null ? null : s.ai_score < 30 ? 'green' : s.ai_score <= 70 ? 'yellow' : 'red');
  const aiText = s.ai_score != null ? `${s.ai_score}%` : aiCheckStillRunning(view.published_at) ? 'Pending' : 'n/a';
  const when = view.published_at
    ? new Date(view.published_at).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
    : null;

  return (
    <div style={sumWrap}>
      <div style={sumCard}>
        <div style={sumEyebrow}>Human Ink</div>
        <h1 style={sumTitle}>Proof of human writing</h1>
        {when && <p style={sumSub}>Published {when}</p>}

        <div style={sumRow}>
          <div style={sumCell}>
            <div style={{ ...sumNum, color: bandColor }}>{s.authorship_score ?? 'n/a'}</div>
            <div style={sumLabel}>Process Score</div>
          </div>
          <div style={sumDivider} />
          <div style={sumCell}>
            <div style={{ ...sumNum, color: aiColor }}>{aiText}</div>
            <div style={sumLabel}>AI probability</div>
          </div>
        </div>

        <p style={sumNote}>Professors can sign in to see the full writing record.</p>
        <Link to="/login" style={sumBtn}>Professor sign in</Link>
      </div>
      <Link to="/" style={sumHome}>humanink.xyz</Link>
    </div>
  );
}

const box: React.CSSProperties = { maxWidth: 520, margin: '0 auto', padding: '56px 20px', color: '#15181a', textAlign: 'center' };
const h1: React.CSSProperties = { fontSize: 24, fontWeight: 700, letterSpacing: '-0.02em', marginBottom: 8 };
const muted: React.CSSProperties = { color: '#6f7174', fontSize: 14, lineHeight: 1.6 };
const link: React.CSSProperties = { color: '#15181a', fontSize: 14, display: 'inline-block', marginTop: 16 };
const SUM_INK = '#15181a';
const SUM_FONT = "'Space Grotesk', 'Inter', system-ui, sans-serif";
const sumWrap: React.CSSProperties = { maxWidth: 520, margin: '0 auto', padding: '56px 20px 40px', fontFamily: SUM_FONT, textAlign: 'center' };
const sumCard: React.CSSProperties = { background: '#fff', border: '1px solid rgba(21,24,26,0.12)', borderRadius: 20, padding: '36px 28px 30px', boxShadow: '0 1px 2px rgba(21,24,26,0.04), 0 12px 32px rgba(21,24,26,0.06)' };
const sumEyebrow: React.CSSProperties = { fontSize: 12, fontWeight: 600, letterSpacing: 1.4, textTransform: 'uppercase', color: '#6f7174' };
const sumTitle: React.CSSProperties = { fontSize: 24, fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1.2, color: SUM_INK, margin: '10px 0 0' };
const sumSub: React.CSSProperties = { fontSize: 14, color: '#6f7174', margin: '8px 0 0' };
const sumRow: React.CSSProperties = { display: 'flex', alignItems: 'stretch', margin: '30px 0 26px' };
const sumCell: React.CSSProperties = { flex: 1, minWidth: 0 };
const sumDivider: React.CSSProperties = { width: 1, background: 'rgba(21,24,26,0.12)' };
const sumNum: React.CSSProperties = { fontSize: 52, fontWeight: 700, letterSpacing: '-0.03em', lineHeight: 1 };
const sumLabel: React.CSSProperties = { fontSize: 13, color: '#6f7174', marginTop: 10 };
const sumNote: React.CSSProperties = { fontSize: 14, color: '#6f7174', lineHeight: 1.5, margin: '0 0 16px' };
const sumBtn: React.CSSProperties = { display: 'inline-block', background: SUM_INK, color: '#fff', fontSize: 14, fontWeight: 600, padding: '11px 22px', borderRadius: 999, textDecoration: 'none' };
const sumHome: React.CSSProperties = { display: 'inline-block', marginTop: 22, fontSize: 13, color: '#9c9d9f', textDecoration: 'none' };
const INK = '#0b0d0e';
const CYAN_INK = '#075985';
const LINE = 'rgba(11, 13, 14, 0.10)';
const FONT = "'Space Grotesk', 'Inter', system-ui, sans-serif";

const profBar: React.CSSProperties = {
  display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap',
  maxWidth: 900, margin: '0 auto', padding: '12px 20px', fontSize: 13, color: INK,
  borderBottom: '1px solid ' + LINE, fontFamily: FONT,
};
const profBarInfo: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flexWrap: 'wrap' };
const profBadge: React.CSSProperties = { fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.6, color: CYAN_INK, border: '1px solid rgba(0,180,216,0.35)', background: 'rgba(0,180,216,0.08)', borderRadius: 999, padding: '3px 10px' };
const profWho: React.CSSProperties = { fontWeight: 700, color: INK, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const profAsg: React.CSSProperties = { color: 'rgba(11,13,14,0.56)', fontSize: 12.5 };
const profBarActions: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' };
const ghostSm: React.CSSProperties = { padding: '8px 13px', borderRadius: 9, border: '1px solid ' + LINE, background: '#fff', color: INK, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: FONT };
const primarySm: React.CSSProperties = { padding: '8px 14px', borderRadius: 9, border: '1px solid ' + INK, background: INK, color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: FONT, whiteSpace: 'nowrap' };
const selectSm: React.CSSProperties = { padding: '8px 10px', borderRadius: 9, border: '1px solid ' + LINE, background: '#fff', color: INK, fontSize: 13, fontFamily: FONT, cursor: 'pointer' };
const attachedTag: React.CSSProperties = { fontSize: 12.5, fontWeight: 600, color: CYAN_INK, background: 'rgba(0,180,216,0.08)', border: '1px solid rgba(0,180,216,0.28)', borderRadius: 999, padding: '5px 11px' };
const dashLink: React.CSSProperties = { color: CYAN_INK, fontSize: 13, fontWeight: 600, textDecoration: 'none', whiteSpace: 'nowrap' };
const errSm: React.CSSProperties = { color: '#dc2626', fontSize: 12 };
