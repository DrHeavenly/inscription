import Link from "next/link";
import { notFound } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { commentTree, postById } from "@/lib/posts";
import { plural } from "@/lib/format";
import { CommentForm, CommentThread } from "@/components/comments";

export default async function CommentsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const post = await postById(id);
  if (!post) notFound();

  const me = await currentUser();
  if (post.visibility === "draft" && post.author_id !== me?.id) notFound();
  const now = Date.now();
  const roots = post.comments_enabled ? await commentTree(post.id) : [];
  const total = post.comment_count;

  return (
    <div className="comments-page" style={{ minHeight: "100vh" }}>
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
        <Link href={`/s/${post.id}`} className="ghost">
          ← {post.title}
        </Link>
      </div>

      <div className="comments-content" style={{ maxWidth: 720, margin: "0 auto", padding: "40px 24px 96px" }}>
        <div className="serif" style={{ font: "400 22px/1.35 Garamond, Georgia, serif", marginBottom: 6 }}>
          {post.title}
        </div>
        <div className="meta" style={{ marginBottom: 32 }}>
          <Link href={`/u/${post.handle}`} className="dim">
            {post.handle}
          </Link>
          {post.part_no ? ` · Chapter ${post.part_no}` : ""}
          {" · "}
          {!post.comments_enabled
            ? "comments closed"
            : total === 0
              ? "no comments yet"
              : plural(total, "comment")}
        </div>

        {!post.comments_enabled ? (
          <div
            className="col"
            style={{ borderTop: "1px solid var(--border)", paddingTop: 22, gap: 6 }}
          >
            <div style={{ fontSize: 14 }}>The author has comments closed on this piece.</div>
            <div className="meta" style={{ maxWidth: "52ch" }}>
              You can still react on the piece itself, or reply on their profile.
            </div>
            <div style={{ display: "flex", gap: 2, marginTop: 6 }}>
              <Link href={`/s/${post.id}`} className="ghost">
                Back to the piece
              </Link>
              <Link href={`/u/${post.handle}`} className="ghost">
                Visit profile
              </Link>
            </div>
          </div>
        ) : (
          <div className="col" style={{ gap: 24 }}>
            <CommentForm
              postId={post.id}
              signedIn={!!me}
              placeholder={total === 0 ? "Write the first reply…" : "Write a reply…"}
            />
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 22 }}>
              {roots.length === 0 ? (
                <div className="dim" style={{ fontSize: 14 }}>
                  No comments yet.
                </div>
              ) : (
                <CommentThread
                  nodes={roots}
                  postId={post.id}
                  meId={me?.id ?? null}
                  signedIn={!!me}
                  now={now}
                  authorId={post.author_id}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
