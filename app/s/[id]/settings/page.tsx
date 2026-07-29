import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { postById } from "@/lib/posts";
import { PostSettingsForm } from "./form";

export default async function PostSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const post = await postById(id);
  if (!post) notFound();

  const me = await currentUser();
  if (!me) redirect("/login");
  if (post.author_id !== me.id) notFound();

  return (
    <div style={{ minHeight: "100vh" }}>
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
      <div style={{ maxWidth: 520, margin: "0 auto", padding: "44px 24px 96px" }}>
        <div className="serif" style={{ font: "400 24px/1.3 Garamond, Georgia, serif", marginBottom: 24 }}>
          Post settings
        </div>
        <PostSettingsForm
          postId={post.id}
          note={post.note}
          visibility={post.visibility}
          commentsEnabled={!!post.comments_enabled}
          handle={post.handle}
        />
      </div>
    </div>
  );
}
