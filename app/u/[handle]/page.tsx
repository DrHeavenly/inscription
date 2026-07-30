import Link from "next/link";
import { notFound } from "next/navigation";
import { currentUser, isFollowing, userByHandle } from "@/lib/auth";
import { all } from "@/lib/db";
import { authorStats, postsByAuthor, tagsForMany } from "@/lib/posts";
import { commaNumber, relativeTime } from "@/lib/format";
import { PostEntry } from "@/components/post-entry";
import { FollowButton, PublishButton } from "@/components/profile-actions";
import { Brand } from "@/components/brand";

const TABS = ["published", "series", "drafts", "activity"] as const;

export default async function ProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ handle: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { handle } = await params;
  const { tab: rawTab } = await searchParams;
  const user = await userByHandle(handle);
  if (!user) notFound();

  const me = await currentUser();
  const isMe = me?.id === user.id;
  const tab = (TABS as readonly string[]).includes(rawTab ?? "") ? rawTab! : "published";
  const now = Date.now();

  const posts = await postsByAuthor(user.id, isMe);
  const stats = await authorStats(user.id);
  const tagMap = await tagsForMany(posts.map((p) => p.id));

  const published = posts.filter((p) => p.visibility !== "draft");
  const drafts = posts.filter((p) => p.visibility === "draft");

  const seriesList = await all<{ id: string; title: string; n: number; last: number | null }>(
    `SELECT s.id, s.title,
            (SELECT COUNT(*) FROM posts p WHERE p.series_id = s.id AND p.visibility = 'public') AS n,
            (SELECT MAX(published_at) FROM posts p WHERE p.series_id = s.id) AS last
       FROM series s WHERE s.author_id = ? ORDER BY s.created_at DESC`,
    user.id,
  );

  const seriesOptions = seriesList.map((s) => ({ id: s.id, title: s.title, next: s.n + 1 }));

  const activity = await all<{ title: string; post_id: string; body: string; created_at: number }>(
    `SELECT p.title, p.id AS post_id, c.body, c.created_at
       FROM comments c JOIN posts p ON p.id = c.post_id
      WHERE c.author_id = ? ORDER BY c.created_at DESC LIMIT 25`,
    user.id,
  );

  const tabHref = (t: string) => `/u/${user.handle}${t === "published" ? "" : `?tab=${t}`}`;

  return (
    <div className="profile-page" style={{ minHeight: "100vh", position: "relative" }}>
      <div
        className="chrome row app-topbar"
        style={{
          position: "sticky",
          top: 0,
          zIndex: 5,
          padding: "10px 20px",
          borderBottom: "1px solid var(--border)",
        }}
      >
        <Brand back />
        <div style={{ marginLeft: "auto", display: "flex", gap: 2 }}>
          <Link href="/search" className="ghost">Search</Link>
          {isMe && (
            <>
              <Link href="/write" className="ghost">
                Text editor
              </Link>
              <Link href="/account" className="ghost">
                Account
              </Link>
              <PublishButton series={seriesOptions} />
            </>
          )}
        </div>
      </div>

      <div className="profile-content" style={{ maxWidth: 860, margin: "0 auto", padding: "44px 24px 96px" }}>
        <div className="profile-hero" style={{ display: "flex", gap: 18, alignItems: "flex-start" }}>
          <div className="avatar" style={{ width: 56, height: 56 }} />
          <div style={{ minWidth: 0 }}>
            <div className="serif" style={{ font: "400 24px/1.3 Garamond, Georgia, serif" }}>
              {user.handle}
            </div>
            {user.bio && (
              <p
                className="dim"
                style={{ margin: "6px 0 10px", fontSize: 14, lineHeight: 1.6, maxWidth: "58ch" }}
              >
                {user.bio}
              </p>
            )}
            <div className="meta">
              {commaNumber(stats.followers)} followers · {commaNumber(stats.words)} words ·{" "}
              {commaNumber(stats.pieces)} pieces
            </div>
          </div>
          {!isMe && (
            <div style={{ marginLeft: "auto", display: "flex", gap: 2 }}>
              <FollowButton
                followeeId={user.id}
                following={me ? await isFollowing(me.id, user.id) : false}
                path={`/u/${user.handle}`}
                signedIn={!!me}
              />
            </div>
          )}
        </div>

        <div
          className="profile-tabs"
          style={{
            display: "flex",
            gap: 8,
            margin: "30px 0 4px",
            paddingBottom: 10,
            borderBottom: "1px solid var(--border)",
          }}
        >
          {TABS.filter((t) => t !== "drafts" || isMe).map((t) => (
            <Link
              key={t}
              href={tabHref(t)}
              className="ghost"
              style={{ color: tab === t ? "var(--text)" : undefined, textTransform: "capitalize" }}
            >
              {t}
            </Link>
          ))}
        </div>

        {tab === "published" &&
          (published.length === 0 ? (
            <Empty>Nothing published yet.</Empty>
          ) : (
            published.map((p) => (
              <PostEntry key={p.id} post={p} tags={tagMap.get(p.id) ?? []} now={now} />
            ))
          ))}

        {tab === "series" &&
          (seriesList.length === 0 ? (
            <Empty>No series yet.</Empty>
          ) : (
            seriesList.map((s) => (
              <div key={s.id} style={{ padding: "20px 0", borderBottom: "1px solid var(--border)" }}>
                <div className="serif" style={{ font: "400 20px/1.35 Garamond, Georgia, serif" }}>
                  {s.title}
                </div>
                <div className="meta" style={{ marginTop: 4 }}>
                  {commaNumber(s.n)} chapter{s.n === 1 ? "" : "s"}
                  {s.last ? ` · last ${relativeTime(s.last, now)}` : ""}
                </div>
              </div>
            ))
          ))}

        {tab === "drafts" &&
          isMe &&
          (drafts.length === 0 ? (
            <Empty>No drafts.</Empty>
          ) : (
            drafts.map((p) => <PostEntry key={p.id} post={p} tags={tagMap.get(p.id) ?? []} now={now} />)
          ))}

        {tab === "activity" &&
          (activity.length === 0 ? (
            <Empty>No replies yet.</Empty>
          ) : (
            <div className="col" style={{ gap: 18, paddingTop: 20 }}>
              {activity.map((a, i) => (
                <div key={i} className="col" style={{ gap: 4 }}>
                  <div className="meta">
                    on <Link href={`/s/${a.post_id}`}>{a.title}</Link> ·{" "}
                    {relativeTime(a.created_at, now)}
                  </div>
                  <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6 }}>{a.body}</p>
                </div>
              ))}
            </div>
          ))}
      </div>
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="dim" style={{ padding: "28px 0", fontSize: 14 }}>
      {children}
    </div>
  );
}
