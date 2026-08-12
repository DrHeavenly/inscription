import Link from "next/link";
import { redirect } from "next/navigation";
import { BookmarkButton } from "@/components/bookmark-button";
import { Brand } from "@/components/brand";
import { NotificationCount } from "@/components/notification-count";
import { currentUser } from "@/lib/auth";
import { now } from "@/lib/db";
import { plural, readingMinutes, relativeTime } from "@/lib/format";
import { bookmarks, continueReading } from "@/lib/library";
import { listsByOwner } from "@/lib/lists";
import { LibraryRow } from "./row";

export default async function LibraryPage() {
  const me = await currentUser();
  if (!me) redirect("/login");
  // The owner reading their own shelf, so `listsByOwner` returns the private
  // ones too — this is the only page where that is the right answer.
  const [reading, saved, lists] = await Promise.all([
    continueReading(me.id),
    bookmarks(me.id),
    listsByOwner(me.id, me.id),
  ]);
  const ref = now();

  return (
    <main className="library-page">
      <header className="search-header">
        <Brand />
        <nav className="page-links" aria-label="Primary">
          <Link href="/">Feed</Link>
          <NotificationCount userId={me.id} />
          <Link href="/write">Write</Link>
          <Link href="/library/history">History</Link>
        </nav>
      </header>

      <section className="library-content" id="main">
        <span className="eyebrow">Your library</span>
        <h1 className="serif">Where you left off.</h1>
        <p>What you have started and what you have saved. Nobody else can see this page.</p>

        <section className="library-section">
          <h2 className="section-heading">
            <span>Continue reading</span>
            <span className="rule-accent" />
          </h2>
          {reading.length === 0 ? (
            <p className="empty-state">
              Nothing in progress. Anything you start will keep its place here.
            </p>
          ) : (
            <ul className="library-list">
              {reading.map((post) => {
                const percent = Math.round(post.depth * 100);
                const left = readingMinutes(post.word_count * (1 - post.depth));
                return (
                  <LibraryRow
                    key={post.post_id}
                    post={post}
                    percent={percent}
                    meta={`${percent}% in · about ${left} min left · ${relativeTime(post.updated_at, ref)}`}
                  />
                );
              })}
            </ul>
          )}
        </section>

        <section className="library-section">
          <h2 className="section-heading">
            <span>Bookmarks</span>
            <span className="rule-accent" />
          </h2>
          {saved.length === 0 ? (
            <p className="empty-state">
              No bookmarks yet. Save a piece from the feed or from its own page and it waits here.
            </p>
          ) : (
            <ul className="library-list">
              {saved.map((post) => {
                // A bookmark can be older than any reading of it, or newer, or
                // stand alone — so the state of the read is a phrase rather
                // than a number when there is no number worth printing.
                const percent = post.depth === null ? null : Math.round(post.depth * 100);
                const state = post.finished
                  ? "Finished"
                  : percent
                    ? `${percent}% in`
                    : `${readingMinutes(post.word_count)} min`;
                return (
                  <LibraryRow
                    key={post.post_id}
                    post={post}
                    percent={post.finished ? 100 : percent}
                    meta={`${state} · saved ${relativeTime(post.created_at, ref)}`}
                    // The shelf is also where a reader puts something back.
                    action={
                      <BookmarkButton postId={post.post_id} bookmarked postTitle={post.title} />
                    }
                  />
                );
              })}
            </ul>
          )}
        </section>

        {/* §2.2's reader-curated shelf, and the only way into /list/new from
            anywhere on the site. The rows are the profile's, not LibraryRow's:
            a list is not a piece and has no author, no length and nowhere to
            show progress. */}
        <section className="library-section">
          <h2 className="section-heading">
            <span>Your reading lists</span>
            <span className="rule-accent" />
          </h2>
          {lists.length === 0 ? (
            <p className="empty-state">
              No lists yet. A list gathers pieces by anyone and stays private until you say
              otherwise.
            </p>
          ) : (
            lists.map((l) => (
              <div key={l.id} className="row list-row">
                <div className="serif">
                  <Link href={`/list/${l.id}`}>{l.title}</Link>
                  {l.visibility !== "public" && (
                    <span className="draft-mark"> · {l.visibility}</span>
                  )}
                </div>
                {l.description && <p className="list-note">{l.description}</p>}
                <div className="meta" style={{ marginTop: "0.25rem" }}>
                  {plural(l.item_count, "piece")} · {relativeTime(l.updated_at, ref)}
                </div>
              </div>
            ))
          )}
          <div className="hstack" style={{ marginTop: "1rem" }}>
            <Link href="/list/new" className="ghost">
              Start a reading list
            </Link>
          </div>
        </section>
      </section>
    </main>
  );
}
