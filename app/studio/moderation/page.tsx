import Link from "next/link";
import { notFound } from "next/navigation";
import { Brand } from "@/components/brand";
import { currentUser } from "@/lib/auth";
import { all, now } from "@/lib/db";
import { REPORT_REASONS, relativeTime } from "@/lib/format";
import { ResolveControls } from "./actions-panel";

/**
 * §2.5's report queue.
 *
 * A non-moderator gets `notFound()`, not a refusal. A 403 confirms that the
 * route exists and that there is a queue behind it, which is a fact about the
 * site's staffing that a stranger has no business learning; a 404 is the same
 * page they would get for a misspelling.
 *
 * Nothing on this page is filtered by the reader's own blocks or mutes. A
 * moderator looking at a report must see what was reported, and a queue that
 * quietly hid the worst of it from whoever had already blocked the author would
 * be the one failure mode this page cannot have.
 */

const REASON_LABEL = new Map<string, string>(REPORT_REASONS.map((r) => [r.id, r.label]));

type ReportRow = {
  id: string;
  target_type: string;
  target_id: string;
  reason: string;
  detail: string;
  status: string;
  created_at: number;
  resolved_at: number | null;
  reporter_handle: string;
  post_title: string | null;
  post_handle: string | null;
  comment_body: string | null;
  comment_handle: string | null;
  user_handle: string | null;
};

const QUEUE = `
  SELECT r.id, r.target_type, r.target_id, r.reason, r.detail, r.status,
         r.created_at, r.resolved_at,
         reporter.handle AS reporter_handle,
         p.title         AS post_title,
         pa.handle       AS post_handle,
         c.body          AS comment_body,
         ca.handle       AS comment_handle,
         tu.handle       AS user_handle
    FROM reports r
    JOIN users reporter ON reporter.id = r.reporter_id
    LEFT JOIN posts    p  ON r.target_type = 'post'    AND p.id  = r.target_id
    LEFT JOIN users    pa ON pa.id = p.author_id
    LEFT JOIN comments c  ON r.target_type = 'comment' AND c.id  = r.target_id
    LEFT JOIN users    ca ON ca.id = c.author_id
    LEFT JOIN users    tu ON r.target_type = 'user'    AND tu.id = r.target_id
`;

export default async function ModerationPage() {
  const me = await currentUser();
  if (!me?.is_moderator) notFound();

  const ref = now();
  // Oldest first: a queue read newest-first leaves its worst cases at the
  // bottom forever.
  const [open, closed] = await Promise.all([
    all<ReportRow>(`${QUEUE} WHERE r.status = 'open' ORDER BY r.created_at ASC LIMIT 100`),
    all<ReportRow>(`${QUEUE} WHERE r.status != 'open' ORDER BY r.resolved_at DESC LIMIT 20`),
  ]);

  return (
    <main className="account-page">
      <header className="search-header">
        <Brand />
        <nav className="page-links" aria-label="Primary">
          <Link href="/">Feed</Link>
          <Link href="/account">Account</Link>
        </nav>
      </header>
      <section className="account-content" id="main">
        <span className="eyebrow">Moderation</span>
        <h1 className="serif">What people have asked us to look at.</h1>
        <p className="dim">
          Oldest first. Acting on a report tells the person whose work it was; dismissing it
          tells nobody.
        </p>

        <section className="account-section">
          <span className="label">Open · {open.length}</span>
          {open.length === 0 ? (
            <div className="empty-state">Nothing waiting.</div>
          ) : (
            <ul className="safety-list">
              {open.map((r) => (
                <li key={r.id}>
                  <article className="row report-row">
                    <div className="eyebrow">
                      {REASON_LABEL.get(r.reason) ?? r.reason} · {r.target_type}
                    </div>
                    <Target report={r} />
                    {r.detail && <p className="report-detail">{r.detail}</p>}
                    <div className="meta">
                      reported by {r.reporter_handle} · {relativeTime(r.created_at, ref)}
                    </div>
                    <ResolveControls reportId={r.id} />
                  </article>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="account-section">
          <span className="label">Recently closed</span>
          {closed.length === 0 ? (
            <div className="empty-state">Nothing closed yet.</div>
          ) : (
            <ul className="safety-list">
              {closed.map((r) => (
                <li key={r.id}>
                  <div className="row safety-list-row">
                    <span>
                      {REASON_LABEL.get(r.reason) ?? r.reason} · {r.target_type}
                    </span>
                    <span className="meta">
                      {r.status} {r.resolved_at ? relativeTime(r.resolved_at, ref) : ""}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </section>
    </main>
  );
}

/**
 * What the report points at, or the fact that it no longer exists. Deleting a
 * post deletes nothing in `reports` on purpose (migration 0003): the record of
 * a complaint outlives the thing complained about, or deleting your own piece
 * would erase the evidence about it. Such a report still closes.
 */
function Target({ report }: { report: ReportRow }) {
  if (report.target_type === "post") {
    if (!report.post_title) return <div className="report-gone">Target removed.</div>;
    return (
      <div>
        <Link href={`/s/${report.target_id}`} className="serif">
          {report.post_title}
        </Link>
        <div className="meta">by {report.post_handle}</div>
      </div>
    );
  }
  if (report.target_type === "comment") {
    if (report.comment_body == null) return <div className="report-gone">Target removed.</div>;
    return (
      <div>
        <p className="report-quote">{report.comment_body}</p>
        <div className="meta">by {report.comment_handle}</div>
      </div>
    );
  }
  if (!report.user_handle) return <div className="report-gone">Target removed.</div>;
  return (
    <div>
      <Link href={`/u/${report.user_handle}`}>{report.user_handle}</Link>
    </div>
  );
}
