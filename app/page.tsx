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
import { SiteSettingsButton } from "@/components/site-settings";
import { Brand } from "@/components/brand";
import { NotificationCount } from "@/components/notification-count";
import { SearchForm } from "@/components/search-form";
import { LibraryRow } from "./library/row";
import { signOut } from "./actions";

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

  // The rail and the phone menu are the same navigation twice over, so the three
  // runs of links are written once and placed in both.
  const destinations = (
    <>
      <Link href="/search"><span className="nav-icon" aria-hidden="true">⌕</span> Search</Link>
      <Link href={href({ view: "foryou", genre: undefined, tag: undefined, length: undefined })} className={view === "foryou" ? "active" : ""}>
        <span className="nav-icon" aria-hidden="true">◈</span> For you
      </Link>
      <Link href={href({ view: "following" })} className={view === "following" ? "active" : ""}>
        <span className="nav-icon" aria-hidden="true">◎</span> Following
      </Link>
      <Link href={href({ view: "latest" })} className={view === "latest" ? "active" : ""}>
        <span className="nav-icon" aria-hidden="true">⌁</span> Latest
      </Link>
      <Link href={href({ view: "top" })} className={view === "top" ? "active" : ""}>
        <span className="nav-icon" aria-hidden="true">↗</span> Most held
      </Link>
    </>
  );

  const genres = GENRES.map((item) => (
    <Link
      key={item}
      href={href({ view: "latest", genre: genre === item ? undefined : item })}
      className={genre === item ? "active" : ""}
    >
      {item}
    </Link>
  ));

  const account = me ? (
    <>
      <Link href="/write">Text editor</Link>
      {/* §2.4's count. It sits with the reader's own destinations rather than
          in the masthead, and it carries no colour of its own. */}
      <NotificationCount userId={me.id} />
      <Link href="/library">Your library</Link>
      <Link href={`/u/${me.handle}`}>Your profile</Link>
      <SiteSettingsButton />
      <form action={signOut}>
        <button>Sign out <span>@{me.handle}</span></button>
      </form>
    </>
  ) : (
    <>
      <SiteSettingsButton />
      <Link href="/login">Sign in</Link>
    </>
  );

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

  return (
    <div className="feed-shell">
      {/* The panel is a child of the header rather than of the summary, and
          nothing between them is positioned, so on a phone it opens across the
          screen instead of hanging off one corner of it. */}
      <header className="mobile-header chrome">
        <Brand />
        <details className="nav-menu">
          <summary>Menu</summary>
          <div className="nav-menu-panel">
            {destinations}
            {genres}
            {account}
          </div>
        </details>
        <Link href="/write" className="primary-link">Write</Link>
      </header>

      <aside className="feed-nav chrome">
        <Brand />

        <nav className="main-nav" aria-label="Feed">
          {destinations}
        </nav>

        <section className="nav-section">
          <div className="eyebrow">Browse by form</div>
          <div className="genre-list">{genres}</div>
        </section>

        <div className="account-nav">{account}</div>
      </aside>

      <main className="feed-main" id="main">
        <div className="feed-intro">
          <div>
            <span className="eyebrow">Writing worth lingering over</span>
            <h1>{HEADINGS[view]}</h1>
            <p>Essays, stories, notes, and serials—shared by the people who wrote them.</p>
          </div>
          <Link href="/write" className="primary-link">Write something</Link>
        </div>

        <div className="feed-search"><SearchForm compact /></div>

        {/* §3.7's tabs. `For you` is ranked; the other two are chronological and
            are never ranked, whatever is in the profile. */}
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
        </nav>
        {me && <RememberTab tab={view} stored={stored} />}

        {reading.length > 0 && (
          <section className="feed-continue">
            <div className="section-heading">
              <span>Continue reading</span>
              <span className="rule-accent" />
            </div>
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

        {view !== "foryou" && (
          <div className="filter-bar chrome">
            <div className="filter-scroll">
              <Link
                href={href({ view: "latest", genre: undefined })}
                className={`filter-tab${genre ? "" : " active"}`}
              >
                All writing
              </Link>
              {GENRES.slice(0, 5).map((item) => (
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
        )}

        {tag && (
          <div className="active-filter">
            Showing <strong>#{tag}</strong>
            <Link href={href({ tag: undefined })}>Clear</Link>
          </div>
        )}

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
      </main>

      <aside className="feed-context">
        <section className="plate welcome-card">
          <span className="eyebrow">Welcome to Inscription</span>
          <h2>A shared margin for good writing.</h2>
          <p>Read closely, leave thoughtful replies, or open a quiet page of your own.</p>
          {!me && <Link href="/login?mode=signup" className="primary-link">Join the community</Link>}
        </section>

        <section className="context-section">
          <div className="section-heading">
            <span>Trending threads</span>
            <span className="rule-accent" />
          </div>
          <div className="trend-list">
            {trending.length === 0 ? (
              <span className="meta">No tags yet.</span>
            ) : (
              trending.map((item, index) => (
                <Link key={item.tag} href={href({ view: "latest", tag: item.tag })} className="row">
                  <span>{String(index + 1).padStart(2, "0")}</span>
                  <strong>#{item.tag}</strong>
                  <small>{item.n} {item.n === 1 ? "piece" : "pieces"}</small>
                </Link>
              ))
            )}
          </div>
        </section>

        <section className="context-section">
          <div className="section-heading">
            <span>On Inscription</span>
            <span className="rule-accent" />
          </div>
          <div className="activity-list">
            {activity.length === 0 ? (
              <span className="meta">It’s quiet here for now.</span>
            ) : (
              activity.map((item, index) => (
                <div key={`${item.ts}-${index}`}>
                  <span className="activity-dot" />
                  <p>{item.text}</p>
                  <small>{item.sub && `${item.sub} · `}{relativeTime(item.ts, ref)}</small>
                </div>
              ))
            )}
          </div>
        </section>
      </aside>
    </div>
  );
}
