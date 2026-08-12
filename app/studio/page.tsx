import Link from "next/link";
import { redirect } from "next/navigation";
import { Brand } from "@/components/brand";
import { currentUser } from "@/lib/auth";
import { absoluteDate, commaNumber, plural } from "@/lib/format";
import { reactionBreakdown, studioPosts, studioTotals } from "@/lib/studio";
import { REACTIONS } from "@/lib/format";

export const metadata = { title: "Studio" };

/** A rate as a plain percentage. No ring, no bar, no colour scale — the number
    is the information, and a gauge would make it a target. */
function rate(n: number): string {
  return `${Math.round(n * 100)}%`;
}

export default async function StudioPage() {
  const me = await currentUser();
  if (!me) redirect("/login");

  const [posts, totals, reactions] = await Promise.all([
    studioPosts(me.id),
    studioTotals(me.id),
    reactionBreakdown(me.id),
  ]);

  const byPost = new Map<string, Map<string, number>>();
  for (const r of reactions) {
    const m = byPost.get(r.post_id) ?? new Map<string, number>();
    m.set(r.kind, Number(r.n));
    byPost.set(r.post_id, m);
  }

  return (
    <main className="studio-page">
      <header className="search-header">
        <Brand />
        <nav className="page-links" aria-label="Primary">
          <Link href="/">Feed</Link>
          <Link href="/write">Write</Link>
          <Link href={`/u/${me.handle}`}>Profile</Link>
          {me.is_moderator ? <Link href="/studio/moderation">Moderation</Link> : null}
        </nav>
      </header>

      <section className="studio-content" id="main">
        <span className="eyebrow">Your studio</span>
        <h1 className="serif">What your writing did.</h1>
        <p>
          Reads, finishes and replies for everything you have published. There is no growth
          chart here on purpose — these describe what happened, not what to write next.
        </p>

        <hr className="rule-accent" />

        <dl className="studio-totals">
          <div>
            <dt className="eyebrow">Published</dt>
            <dd className="meta">{plural(totals.pieces, "piece")}</dd>
          </div>
          <div>
            <dt className="eyebrow">Words</dt>
            <dd className="meta">{commaNumber(totals.words)}</dd>
          </div>
          <div>
            <dt className="eyebrow">Reads</dt>
            <dd className="meta">{commaNumber(totals.reads)}</dd>
          </div>
          <div>
            <dt className="eyebrow">Finished</dt>
            <dd className="meta">
              {commaNumber(totals.finishes)}
              {totals.reads > 0 ? ` · ${rate(totals.finish_rate)}` : ""}
            </dd>
          </div>
        </dl>

        {posts.length === 0 ? (
          <p className="empty-state">
            Nothing published yet. What you write will show its reading here.
          </p>
        ) : (
          <ul className="studio-list">
            {posts.map((post) => {
              const kinds = byPost.get(post.id);
              return (
                <li key={post.id}>
                  <article className="row studio-row">
                    <h2 className="studio-row-title">
                      <Link href={`/s/${post.id}`} prefetch>
                        {post.title}
                      </Link>
                    </h2>
                    <div className="meta hstack studio-row-meta">
                      {post.series_title && (
                        <span>
                          {post.series_title}
                          {post.part_no ? ` · Part ${post.part_no}` : ""}
                        </span>
                      )}
                      {post.visibility === "draft" && post.publish_at ? (
                        <span className="draft-mark">
                          Scheduled for {absoluteDate(post.publish_at)}
                        </span>
                      ) : post.visibility !== "public" ? (
                        <span className="draft-mark">{post.visibility}</span>
                      ) : post.published_at ? (
                        <time dateTime={new Date(post.published_at).toISOString()}>
                          {absoluteDate(post.published_at)}
                        </time>
                      ) : null}
                    </div>
                    <div className="meta hstack studio-row-figures">
                      <span>{plural(post.reads, "read")}</span>
                      <span>
                        {commaNumber(post.finishes)} finished
                        {post.reads > 0 ? ` · ${rate(post.finish_rate)}` : ""}
                      </span>
                      <span>{plural(post.comments, "reply")}</span>
                      {kinds &&
                        REACTIONS.filter((r) => kinds.get(r.kind)).map((r) => (
                          <span key={r.kind}>
                            {r.label}: {commaNumber(kinds.get(r.kind) ?? 0)}
                          </span>
                        ))}
                    </div>
                  </article>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </main>
  );
}
