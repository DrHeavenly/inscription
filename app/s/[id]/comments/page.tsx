import Link from "next/link";
import { SiteHeader } from "@/components/site-header";
import { notFound } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { commentTree, postById } from "@/lib/posts";
import { now } from "@/lib/db";
import { plural } from "@/lib/format";
import { blockedBetween } from "@/lib/visibility";
import { CommentForm, CommentThread } from "@/components/comments";

export default async function CommentsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const post = await postById(id);
  if (!post) notFound();

  const me = await currentUser();
  if (post.visibility === "draft" && post.author_id !== me?.id) notFound();
  // The same 404 the piece itself gives a blocked pair (§2.5).
  if (await blockedBetween(me?.id, post.author_id)) notFound();
  const ref = now();
  const roots = post.comments_enabled ? await commentTree(post.id, me?.id ?? null) : [];
  const total = post.comment_count;

  return (
    <div className="comments-page">
      <SiteHeader current="read" />
      <nav className="crumb-bar" aria-label="Breadcrumb">
        <Link href={`/s/${post.id}`}>← {post.title}</Link>
      </nav>

      <div className="comments-content" id="main">
        <div className="comments-title">{post.title}</div>
        <div className="meta">
          <Link href={`/u/${post.handle}`}>{post.handle}</Link>
          {post.part_no ? ` · Chapter ${post.part_no}` : ""}
          {" · "}
          {!post.comments_enabled
            ? "comments closed"
            : total === 0
              ? "no comments yet"
              : plural(total, "comment")}
        </div>

        {!post.comments_enabled ? (
          <div className="story-section">
            <div className="empty-state">The author has comments closed on this piece.</div>
            <div className="meta" style={{ maxWidth: "52ch" }}>
              You can still react on the piece itself, or reply on their profile.
            </div>
            <div className="hstack" style={{ marginTop: "0.75rem" }}>
              <Link href={`/s/${post.id}`} className="ghost">
                Back to the piece
              </Link>
              <Link href={`/u/${post.handle}`} className="ghost">
                Visit profile
              </Link>
            </div>
          </div>
        ) : (
          <div className="story-section">
            <CommentForm
              postId={post.id}
              signedIn={!!me}
              placeholder={total === 0 ? "Write the first reply…" : "Write a reply…"}
            />
            <div className="story-section">
              {roots.length === 0 ? (
                <div className="empty-state">No comments yet.</div>
              ) : (
                <CommentThread
                  nodes={roots}
                  postId={post.id}
                  meId={me?.id ?? null}
                  signedIn={!!me}
                  now={ref}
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
