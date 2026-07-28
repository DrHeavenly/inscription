import Link from "next/link";
import { currentUser, followingIds } from "@/lib/auth";
import { feed, recentActivity, tagsForMany, trendingTags } from "@/lib/posts";
import { GENRES, relativeTime } from "@/lib/format";
import { PostEntry } from "@/components/post-entry";
import { SiteSettingsButton } from "@/components/site-settings";
import { signOut } from "./actions";

type Search = { view?: string; genre?: string; tag?: string; length?: string; sort?: string };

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
  const posts = await feed({
    sort: view === "top" ? "top" : "latest",
    genre,
    tag,
    length,
    authorIds,
  });
  const tagMap = await tagsForMany(posts.map((p) => p.id));
  const trending = await trendingTags();
  const activity = await recentActivity(me?.id ?? null);

  // Filters compose: changing one keeps the others in place.
  const href = (patch: Partial<Search>) => {
    const next = { view, genre, tag, length, ...patch };
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(next)) {
      if (v && v !== "any" && !(k === "view" && v === "latest")) q.set(k, String(v));
    }
    const s = q.toString();
    return s ? `/?${s}` : "/";
  };

  return (
    <div
      className="shell-3"
      style={{
        display: "grid",
        gridTemplateColumns: "240px minmax(0,1fr) 260px",
        minHeight: "100vh",
        alignItems: "start",
      }}
    >
      <aside
        className="chrome col"
        style={{
          position: "sticky",
          top: 0,
          height: "100vh",
          borderRight: "1px solid var(--border)",
          padding: "20px 16px",
          gap: 26,
          overflowY: "auto",
        }}
      >
        <Link href="/" style={{ fontSize: 15, letterSpacing: "-0.01em", color: "var(--text)" }}>
          lede
        </Link>

        <div className="col" style={{ gap: 2 }}>
          <Link href={href({ view: "following" })} className={`ghost${view === "following" ? " on" : ""}`}>
            Following
          </Link>
          <Link href={href({ view: "latest" })} className={`ghost${view === "latest" ? " on" : ""}`}>
            Latest
          </Link>
          <Link href={href({ view: "top" })} className={`ghost${view === "top" ? " on" : ""}`}>
            Top
          </Link>
        </div>

        <div className="col" style={{ gap: 8 }}>
          <div className="label">Genres</div>
          <div className="col" style={{ gap: 1 }}>
            {GENRES.map((g) => (
              <Link
                key={g}
                href={href({ genre: genre === g ? undefined : g })}
                className={`ghost${genre === g ? " on" : ""}`}
                style={{ fontSize: 13 }}
              >
                {g}
              </Link>
            ))}
          </div>
        </div>

        <div className="col" style={{ gap: 8 }}>
          <div className="label">Tags</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {trending.slice(0, 5).map((t) => (
              <Link
                key={t.tag}
                href={href({ tag: tag === t.tag ? undefined : t.tag })}
                className={`chip${tag === t.tag ? " on" : ""}`}
              >
                {t.tag}
              </Link>
            ))}
          </div>
        </div>

        <div className="col" style={{ marginTop: "auto", gap: 1 }}>
          {me ? (
            <>
              <Link href="/write" className="ghost">
                Your desk
              </Link>
              <Link href={`/u/${me.handle}`} className="ghost">
                Your profile
              </Link>
              <SiteSettingsButton />
              <form action={signOut}>
                <button className="ghost" style={{ textAlign: "left", width: "100%" }}>
                  Sign out · {me.handle}
                </button>
              </form>
            </>
          ) : (
            <>
              <SiteSettingsButton />
              <Link href="/login" className="ghost">
                Sign in
              </Link>
            </>
          )}
        </div>
      </aside>

      <main style={{ minWidth: 0 }}>
        <div
          className="chrome row"
          style={{
            position: "sticky",
            top: 0,
            zIndex: 5,
            padding: "10px 32px",
            borderBottom: "1px solid var(--border)",
          }}
        >
          <div className="label" style={{ marginRight: 6 }}>
            {view === "following" ? "Following" : view === "top" ? "Top" : "Latest"}
          </div>
          <Link href={href({ genre: undefined })} className={`ghost${genre ? "" : " on"}`}>
            {genre ?? "All genres"}
          </Link>
          <Link
            href={href({ length: length === "any" ? "short" : length === "short" ? "long" : "any" })}
            className={`ghost${length !== "any" ? " on" : ""}`}
          >
            {length === "any" ? "Any length" : length === "short" ? "Under 2,000" : "2,000+"}
          </Link>
          {tag && (
            <Link href={href({ tag: undefined })} className="ghost on">
              #{tag} ✕
            </Link>
          )}
          <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
            <Link href="/write" className="ghost">
              Write
            </Link>
          </div>
        </div>

        <div style={{ padding: "0 32px 64px" }}>
          {posts.length === 0 ? (
            <div className="dim" style={{ padding: "28px 0", fontSize: 14 }}>
              {view === "following" && me
                ? "Nothing from the writers you follow yet."
                : view === "following"
                  ? "Sign in to follow writers and see them here."
                  : "Nothing published under these filters yet."}
            </div>
          ) : (
            posts.map((p) => (
              <PostEntry key={p.id} post={p} tags={tagMap.get(p.id) ?? []} now={now} />
            ))
          )}
        </div>
      </main>

      <aside
        className="chrome col"
        style={{
          position: "sticky",
          top: 0,
          height: "100vh",
          borderLeft: "1px solid var(--border)",
          padding: "20px 16px",
          gap: 26,
          overflowY: "auto",
        }}
      >
        <div className="col" style={{ gap: 8 }}>
          <div className="label">Trending tags</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {trending.length === 0 ? (
              <span className="meta">No tags yet.</span>
            ) : (
              trending.map((t) => (
                <Link key={t.tag} href={href({ tag: t.tag })} className="chip">
                  {t.tag}
                </Link>
              ))
            )}
          </div>
        </div>

        <div className="col" style={{ gap: 10 }}>
          <div className="label">Recent activity</div>
          {activity.length === 0 ? (
            <span className="meta">Nothing yet.</span>
          ) : (
            activity.map((a, i) => (
              <div key={i} className="col" style={{ gap: 2 }}>
                <div style={{ fontSize: 13, color: "var(--text)" }}>{a.text}</div>
                <div className="meta">
                  {a.sub && `${a.sub} · `}
                  {relativeTime(a.ts, now)}
                </div>
              </div>
            ))
          )}
        </div>
      </aside>
    </div>
  );
}
