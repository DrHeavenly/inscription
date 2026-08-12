import Link from "next/link";
import { redirect } from "next/navigation";
import { Brand } from "@/components/brand";
import { currentUser } from "@/lib/auth";
import { now } from "@/lib/db";
import { plural, relativeTime } from "@/lib/format";
import { historyCount, readingHistory } from "@/lib/library";
import { LibraryRow } from "../row";
import { ClearHistory } from "./clear-history";

const LIMIT = 200;

/** §3.1's four classifications, said the way a reader would say them. */
const KIND: Record<string, string> = {
  glance: "Glanced at",
  partial: "Read part way",
  read: "Read",
  deep_read: "Read closely",
};

export default async function HistoryPage() {
  const me = await currentUser();
  if (!me) redirect("/login");
  const [events, total] = await Promise.all([
    readingHistory(me.id, LIMIT),
    historyCount(me.id),
  ]);
  const ref = now();

  return (
    <main className="library-page">
      <header className="search-header">
        <Brand />
        <nav className="page-links" aria-label="Primary">
          <Link href="/library">Library</Link>
          <Link href="/">Feed</Link>
        </nav>
      </header>

      <section className="library-content" id="main">
        <span className="eyebrow">Reading history</span>
        <h1 className="serif">What you have read.</h1>
        <p>
          Only you can see this. It is also what the feed learns from, so clearing it clears
          what Inscription knows about your reading.
        </p>

        <div className="library-tools">
          <span className="meta">
            {total === 0
              ? "Nothing recorded yet."
              : total > LIMIT
                ? `${plural(total, "reading")} · showing the most recent ${LIMIT}`
                : plural(total, "reading")}
          </span>
          <ClearHistory count={total} />
        </div>

        {events.length === 0 ? (
          <p className="empty-state">
            {total === 0
              ? "Nothing here yet. Open a piece and read it, and it will be listed here for you alone."
              : "Everything recorded points at writing that is no longer published."}
          </p>
        ) : (
          <ul className="library-list">
            {events.map((event) => {
              const percent = Math.round(event.depth * 100);
              return (
                <LibraryRow
                  key={`${event.post_id}-${event.created_at}`}
                  post={event}
                  percent={percent}
                  meta={`${KIND[event.kind] ?? "Read"} · ${percent}% · ${relativeTime(event.created_at, ref)}`}
                />
              );
            })}
          </ul>
        )}
      </section>
    </main>
  );
}
