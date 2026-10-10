import Link from "next/link";
import { currentUser } from "@/lib/auth";
import { feedPage, isFeedView, type FeedView } from "@/lib/candidates";
import { now } from "@/lib/db";
import { continueReading } from "@/lib/library";
import { recentActivity, trendingTags } from "@/lib/posts";
import { storedFeedTab } from "@/lib/prefs";
import { GENRES, readingMinutes, relativeTime } from "@/lib/format";
import { FeedStream } from "@/components/feed-stream";
import { RememberTab } from "@/components/remember-tab";
import { SearchForm } from "@/components/search-form";
import { SiteHeader } from "@/components/site-header";
import { LibraryRow } from "./library/row";

type Search = { view?: string; genre?: string; tag?: string; length?: string };

/** §3.7's tab bar. `top` is not in it — it is a sort, reachable from the rail,
    and it has never been one of the three places a reader lives. */
const TABS: { view: FeedView; label: string }[] = [
  { view: "foryou", label: "For you" },
  { view: "following", label: "Following" },
  { view: "latest", label: "Latest" },
];

const HEADINGS: Record<FeedView, string> = {
  foryou: "Chosen for you",
  following: "From people you follow",
  latest: "Fresh from the community",
  top: "Most held this week",
};

export default async function FeedPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const me = await currentUser();
  const ref = now();
  const genre = sp.genre || undefined;
  const tag = sp.tag || undefined;
  const length = (sp.length === "short" || sp.length === "long" ? sp.length : "any") as
    | "any"
    | "short"
    | "long";

  const stored = me ? await storedFeedTab(me.id) : null;
  // §3.7's defaults: `Latest` for a signed-out visitor, `For you` for a reader,
  // and whichever tab that reader last chose in preference to either.
  const asked: FeedView | null = isFeedView(sp.view) ? sp.view : null;
  const fallback: FeedView = me ? (stored ?? "foryou") : "latest";
  // A filter is a chronological act. Asking for #slipstream, or for essays, or
  // for the short things, is asking what has been published under that heading
  // in the order it was published — so a filter narrows `Latest` rather than
  // being quietly ignored by a ranked page that has its own ideas about the mix.
  const filtered = !!(genre || tag || length !== "any");
  const requested = asked ?? fallback;
  const view: FeedView = filtered && requested === "foryou" ? "latest" : requested;

  const [page, trending, activity, reading] = await Promise.all([
    // Every list on this page is scoped to the reader: blocks in both
    // directions, and this reader's mutes (lib/visibility.ts). The ranked tab
    // applies the same rules to its candidates in memory — see lib/candidates.ts.
    feedPage({ view, genre, tag, length }, me?.id ?? null, ref),
    trendingTags(me?.id ?? null),
    recentActivity(me?.id ?? null),
    // §4.4's "Continue reading", for a reader with something open. Three rows:
    // it is an offer at the top of a feed, not a second library.
    me ? continueReading(me.id, 3) : Promise.resolve([]),
  ]);

  const href = (patch: Partial<Search>) => {
    const next = { view: asked ?? undefined, genre, tag, length, ...patch };
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(next)) {
      if (value && value !== "any") q.set(key, String(value));
    }
    return q.size ? `/?${q}` : "/";
  };

  const empty =
    view === "foryou"
      ? me
        ? "Nothing to rank yet. Read a few pieces and this fills itself in."
        : "Sign in and this becomes a feed of what you finish."
      : view === "following"
        ? me
          ? "Your following feed is quiet for now."
          : "Sign in to follow writers and make this feed your own."
        : "No writing matches these filters yet.";

  // The dateline is set from the same clock as every timestamp on the page, so a
  // pinned test clock pins it too.
  const dateline = new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(ref));

  return (
    <div className="front-page">
      <SiteHeader current="read" />

      <main className="front" id="main">
        <section className="front-head">
          <div className="front-dateline">
            <span>{dateline}</span>
            <span>Essays, stories, notes and serials, from the people who wrote them</span>
          </div>
          <h1 className="front-title">{HEADINGS[view]}</h1>

          {/* §3.7's tabs. `For you` is ranked; the other two are chronological
              and are never ranked, whatever is in the profile. `Most held` is a
              sort rather than a place a reader lives, so it stands apart. */}
          <nav className="feed-tabs" aria-label="Feed order">
            {TABS.map((t) => (
              <Link
                key={t.view}
                href={href({ view: t.view, genre: undefined, tag: undefined, length: undefined })}
                className={`feed-tab${view === t.view ? " active" : ""}`}
                aria-current={view === t.view ? "page" : undefined}
              >
                {t.label}
              </Link>
            ))}
            <Link
              href={href({ view: "top", genre: undefined, tag: undefined, length: undefined })}
              className={`feed-tab feed-tab-aside${view === "top" ? " active" : ""}`}
              aria-current={view === "top" ? "page" : undefined}
            >
              Most held this week
            </Link>
          </nav>
        </section>
        {me && <RememberTab tab={view} stored={stored} />}

        {/* Forms are a filter, and a filter is a chronological act: each one
            narrows `Latest` rather than asking the ranker for its opinion. */}
        <div className="filter-bar">
          <div className="filter-scroll">
            <span className="filter-label" aria-hidden="true">Forms</span>
            <Link
              href={href({ view: "latest", genre: undefined })}
              className={`filter-tab${view !== "foryou" && !genre ? " active" : ""}`}
            >
              All writing
            </Link>
            {GENRES.map((item) => (
              <Link
                key={item}
                href={href({ view: "latest", genre: genre === item ? undefined : item })}
                className={`filter-tab${genre === item ? " active" : ""}`}
              >
                {item}
              </Link>
            ))}
          </div>
          <Link
            href={href({
              view: "latest",
              length: length === "any" ? "short" : length === "short" ? "long" : "any",
            })}
            className={`length-filter${length !== "any" ? " active" : ""}`}
          >
            {length === "any" ? "Any length" : length === "short" ? "Quick reads" : "Long reads"}
          </Link>
        </div>

        {tag && (
          <div className="active-filter">
            Showing <strong>#{tag}</strong>
            <Link href={href({ tag: undefined })}>Clear</Link>
          </div>
        )}

        <div className="front-grid">
          <div className="post-stream">
            <FeedStream
              initial={page.items}
              query={{ view, genre, tag, length }}
              cursor={page.cursor}
              more={page.more}
              now={ref}
              signedIn={!!me}
              ranked={view === "foryou"}
              empty={empty}
            />
          </div>

          <aside className="front-margin" aria-label="Around Inscription">
            {reading.length > 0 && (
              <section className="margin-section feed-continue">
                <h2 className="section-heading">Continue reading</h2>
                <ul className="library-list">
                  {reading.map((post) => {
                    const percent = Math.round(post.depth * 100);
                    const left = readingMinutes(post.word_count * (1 - post.depth));
                    return (
                      <LibraryRow
                        key={post.post_id}
                        post={post}
                        percent={percent}
                        meta={`${percent}% in · about ${left} min left`}
                      />
                    );
                  })}
                </ul>
              </section>
            )}

            {!me && (
              <section className="margin-section welcome-card">
                <h2>A shared margin for good writing.</h2>
                <p>Read closely, leave thoughtful replies, or open a quiet page of your own.</p>
                <Link href="/login?mode=signup" className="primary-link">Join the community</Link>
              </section>
            )}

            <section className="margin-section">
              <h2 className="section-heading">Search the shelves</h2>
              <SearchForm compact />
            </section>

            <section className="margin-section">
              <h2 className="section-heading">Threads this week</h2>
              <div className="trend-list">
                {trending.length === 0 ? (
                  <span className="meta">No tags yet.</span>
                ) : (
                  trending.map((item, index) => (
                    <Link key={item.tag} href={href({ view: "latest", tag: item.tag })}>
                      <span>{String(index + 1).padStart(2, "0")}</span>
                      <strong>#{item.tag}</strong>
                      <small>{item.n} {item.n === 1 ? "piece" : "pieces"}</small>
                    </Link>
                  ))
                )}
              </div>
            </section>

            <section className="margin-section">
              <h2 className="section-heading">Lately, on Inscription</h2>
              <div className="activity-list">
                {activity.length === 0 ? (
                  <span className="meta">It’s quiet here for now.</span>
                ) : (
                  activity.map((item, index) => (
                    <div key={`${item.ts}-${index}`}>
                      <p>{item.text}</p>
                      <small>{item.sub && `${item.sub} · `}{relativeTime(item.ts, ref)}</small>
                    </div>
                  ))
                )}
              </div>
            </section>
          </aside>
        </div>
      </main>
    </div>
  );
}
