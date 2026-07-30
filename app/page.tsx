import Link from "next/link";
import { currentUser, followingIds } from "@/lib/auth";
import { feed, recentActivity, tagsForMany, trendingTags } from "@/lib/posts";
import { GENRES, relativeTime } from "@/lib/format";
import { PostEntry } from "@/components/post-entry";
import { SiteSettingsButton } from "@/components/site-settings";
import { Brand } from "@/components/brand";
import { SearchForm } from "@/components/search-form";
import { signOut } from "./actions";

type Search = { view?: string; genre?: string; tag?: string; length?: string };

export default async function FeedPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const me = await currentUser();
  const now = Date.now();
  const view = sp.view === "following" || sp.view === "top" ? sp.view : "latest";
  const genre = sp.genre || undefined;
  const tag = sp.tag || undefined;
  const length = (sp.length === "short" || sp.length === "long" ? sp.length : "any") as
    | "any"
    | "short"
    | "long";
  const authorIds = view === "following" && me ? await followingIds(me.id) : null;
  const [posts, trending, activity] = await Promise.all([
    feed({
      sort: view === "top" ? "top" : "latest",
      genre,
      tag,
      length,
      authorIds,
    }),
    trendingTags(),
    recentActivity(me?.id ?? null),
  ]);
  const tagMap = await tagsForMany(posts.map((p) => p.id));

  const href = (patch: Partial<Search>) => {
    const next = { view, genre, tag, length, ...patch };
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(next)) {
      if (value && value !== "any" && !(key === "view" && value === "latest")) {
        q.set(key, String(value));
      }
    }
    return q.size ? `/?${q}` : "/";
  };

  return (
    <div className="feed-shell">
      <header className="mobile-header chrome">
        <Brand />
        <div className="row">
          <Link href="/search" className="ghost">Search</Link>
          <Link href="/write" className="primary-link">Open text editor</Link>
        </div>
      </header>

      <aside className="feed-nav chrome">
        <Brand />

        <nav className="main-nav" aria-label="Feed">
          <Link href="/search"><span className="nav-icon" aria-hidden="true">⌕</span> Search</Link>
          <Link href={href({ view: "latest" })} className={view === "latest" ? "active" : ""}>
            <span className="nav-icon" aria-hidden="true">⌁</span> Discover
          </Link>
          <Link href={href({ view: "following" })} className={view === "following" ? "active" : ""}>
            <span className="nav-icon" aria-hidden="true">◎</span> Following
          </Link>
          <Link href={href({ view: "top" })} className={view === "top" ? "active" : ""}>
            <span className="nav-icon" aria-hidden="true">↗</span> Most held
          </Link>
        </nav>

        <section className="nav-section">
          <div className="label">Browse by form</div>
          <div className="genre-list">
            {GENRES.map((item) => (
              <Link
                key={item}
                href={href({ genre: genre === item ? undefined : item })}
                className={genre === item ? "active" : ""}
              >
                {item}
              </Link>
            ))}
          </div>
        </section>

        <div className="account-nav">
          {me ? (
            <>
              <Link href="/write">Text editor</Link>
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
          )}
        </div>
      </aside>

      <main className="feed-main">
        <div className="feed-intro">
          <div>
            <span className="eyebrow">Writing worth lingering over</span>
            <h1>
              {view === "following"
                ? "From people you follow"
                : view === "top"
                  ? "Most held this week"
                  : "Fresh from the community"}
            </h1>
            <p>Essays, stories, notes, and serials—shared by the people who wrote them.</p>
          </div>
          <Link href="/write" className="primary-link">Write something</Link>
        </div>

        <div className="feed-search"><SearchForm compact /></div>

        <div className="filter-bar chrome">
          <div className="filter-scroll">
            <Link href={href({ genre: undefined })} className={`filter-tab${genre ? "" : " active"}`}>
              All writing
            </Link>
            {GENRES.slice(0, 5).map((item) => (
              <Link
                key={item}
                href={href({ genre: genre === item ? undefined : item })}
                className={`filter-tab${genre === item ? " active" : ""}`}
              >
                {item}
              </Link>
            ))}
          </div>
          <Link
            href={href({ length: length === "any" ? "short" : length === "short" ? "long" : "any" })}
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

        <div className="post-stream">
          {posts.length === 0 ? (
            <div className="empty-state">
              {view === "following" && me
                ? "Your following feed is quiet for now."
                : view === "following"
                  ? "Sign in to follow writers and make this feed your own."
                  : "No writing matches these filters yet."}
            </div>
          ) : (
            posts.map((post) => (
              <PostEntry key={post.id} post={post} tags={tagMap.get(post.id) ?? []} now={now} />
            ))
          )}
        </div>
      </main>

      <aside className="feed-context">
        <section className="context-card welcome-card">
          <span className="eyebrow">Welcome to Inscription</span>
          <h2>A shared margin for good writing.</h2>
          <p>Read closely, leave thoughtful replies, or open a quiet page of your own.</p>
          {!me && <Link href="/login?mode=signup" className="primary-link">Join the community</Link>}
        </section>

        <section className="context-section">
          <div className="section-heading">
            <span>Trending threads</span>
            <span className="leaf-rule" />
          </div>
          <div className="trend-list">
            {trending.length === 0 ? (
              <span className="meta">No tags yet.</span>
            ) : (
              trending.map((item, index) => (
                <Link key={item.tag} href={href({ tag: item.tag })}>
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
            <span className="leaf-rule" />
          </div>
          <div className="activity-list">
            {activity.length === 0 ? (
              <span className="meta">It’s quiet here for now.</span>
            ) : (
              activity.map((item, index) => (
                <div key={`${item.ts}-${index}`}>
                  <span className="activity-dot" />
                  <p>{item.text}</p>
                  <small>{item.sub && `${item.sub} · `}{relativeTime(item.ts, now)}</small>
                </div>
              ))
            )}
          </div>
        </section>
      </aside>
    </div>
  );
}
