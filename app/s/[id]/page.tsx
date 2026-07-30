import Link from "next/link";
import { notFound } from "next/navigation";
import { currentUser } from "@/lib/auth";
import {
  commentTree,
  myReactions,
  postById,
  reactionCounts,
  seriesChapters,
  seriesNeighbours,
  tagsFor,
} from "@/lib/posts";
import { absoluteDate, commaNumber, plural, readingMinutes } from "@/lib/format";
import { Prose } from "@/components/prose";
import { ReaderControls, ReaderMeasure, ReaderSurface } from "@/components/reader";
import { AuthorNote } from "@/components/author-note";
import { Reactions } from "@/components/reactions";
import { CommentForm, CommentThread } from "@/components/comments";
import { ChaptersMenu } from "@/components/chapters-menu";
import { Brand } from "@/components/brand";

export default async function StoryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const post = await postById(id);
  if (!post) notFound();

  const me = await currentUser();
  if (post.visibility === "draft" && post.author_id !== me?.id) notFound();

  const now = Date.now();
  const [tags, counts, mine, neighbours, chapters, roots] = await Promise.all([
    tagsFor(post.id),
    reactionCounts(post.id),
    me ? myReactions(post.id, me.id) : Promise.resolve([]),
    seriesNeighbours(post),
    post.series_id ? seriesChapters(post.series_id) : Promise.resolve([]),
    post.comments_enabled ? commentTree(post.id) : Promise.resolve([]),
  ]);
  const { prev, next } = neighbours;
  const total = post.comment_count;

  return (
    <div className="story-page" style={{ minHeight: "100vh", position: "relative" }}>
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
        <div className="row" style={{ marginLeft: "auto", gap: 8 }}>
          <Link href="/search" className="ghost">Search</Link>
          {chapters.length > 1 && <ChaptersMenu chapters={chapters} currentId={post.id} />}
          {me?.id === post.author_id && (
            <Link href={`/s/${post.id}/settings`} className="ghost">
              Post settings
            </Link>
          )}
          <ReaderControls />
        </div>
      </div>

      <div className="story-layout" style={{ padding: "48px 24px 80px", display: "flex", justifyContent: "center" }}>
        <ReaderMeasure>
          <article className="story-article">
          {post.series_title && (
            <div className="label">
              {post.part_no ? `Chapter ${post.part_no}` : "Part"}
              {post.series_count ? ` of ${post.series_count}` : ""} · {post.series_title}
            </div>
          )}
          <h1
            className="serif"
            style={{ margin: "10px 0 14px", font: "400 32px/1.25 Garamond, Georgia, serif" }}
          >
            {post.title}
          </h1>
          <div className="row" style={{ gap: 10, marginBottom: 22 }}>
            <div className="avatar" style={{ width: 26, height: 26 }} />
            <div className="meta">
              <Link href={`/u/${post.handle}`} className="dim">
                {post.handle}
              </Link>
              {post.published_at ? ` · published ${absoluteDate(post.published_at)}` : " · unpublished draft"}
              {` · ${commaNumber(post.word_count)} words · ${readingMinutes(post.word_count)} min`}
            </div>
          </div>

          {post.note && <AuthorNote note={post.note} />}

          <ReaderSurface>
            <Prose source={post.body} />
          </ReaderSurface>

          {(prev || next) && (
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
                marginTop: 44,
                paddingTop: 16,
                borderTop: "1px solid var(--border)",
              }}
            >
              {prev ? (
                <Link href={`/s/${prev.id}`} className="ghost">
                  ← Chapter {prev.part_no} · {prev.title}
                </Link>
              ) : (
                <span />
              )}
              {next ? (
                <Link href={`/s/${next.id}`} className="ghost">
                  Chapter {next.part_no} · {next.title} →
                </Link>
              ) : (
                <span />
              )}
            </div>
          )}

          <div style={{ marginTop: 28 }}>
            <Reactions
              postId={post.id}
              counts={counts}
              mine={mine}
              path={`/s/${post.id}`}
              signedIn={!!me}
            />
          </div>

          {tags.length > 0 && (
            <div className="row" style={{ gap: 6, marginTop: 16, flexWrap: "wrap" }}>
              {post.genre && (
                <Link href={`/?genre=${encodeURIComponent(post.genre)}`} className="chip">
                  {post.genre}
                </Link>
              )}
              {tags.map((t) => (
                <Link key={t} href={`/?tag=${encodeURIComponent(t)}`} className="chip">
                  {t}
                </Link>
              ))}
            </div>
          )}

          <div style={{ marginTop: 40, paddingTop: 20, borderTop: "1px solid var(--border)" }}>
            {!post.comments_enabled ? (
              <div className="col" style={{ gap: 6 }}>
                <div style={{ fontSize: 14 }}>The author has comments closed on this piece.</div>
                <div className="meta" style={{ maxWidth: "52ch" }}>
                  You can still react, or reply on their profile.
                </div>
                <div style={{ display: "flex", gap: 2, marginTop: 6 }}>
                  <Link href={`/u/${post.handle}`} className="ghost">
                    Visit profile
                  </Link>
                </div>
              </div>
            ) : (
              <>
                <div className="label" style={{ marginBottom: 16 }}>
                  {total === 0 ? "No comments yet" : plural(total, "comment")}
                </div>
                <div style={{ paddingBottom: 18, borderBottom: "1px solid var(--border)" }}>
                  <CommentForm
                    postId={post.id}
                    signedIn={!!me}
                    placeholder={total === 0 ? "Write the first reply…" : "Write a reply…"}
                  />
                </div>
                {roots.length > 0 && (
                  <div style={{ paddingTop: 18 }}>
                    <CommentThread
                      nodes={roots.slice(0, 2)}
                      postId={post.id}
                      meId={me?.id ?? null}
                      signedIn={!!me}
                      now={now}
                      authorId={post.author_id}
                    />
                    {roots.length > 2 && (
                      <Link
                        href={`/s/${post.id}/comments`}
                        className="ghost"
                        style={{ display: "inline-block", marginTop: 20 }}
                      >
                        See the whole thread →
                      </Link>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
          </article>
        </ReaderMeasure>
      </div>
    </div>
  );
}
