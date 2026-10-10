import Link from "next/link";
import { SiteHeader } from "@/components/site-header";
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
    <div className="story-page">
      <SiteHeader current="read" />
      <nav className="crumb-bar" aria-label="Breadcrumb">
        <Link href={`/s/${post.id}`}>← {post.title}</Link>
      </nav>
      {/* The settings column and its heading are the account page's, because a
          settings page is a settings page whichever record it edits. */}
      <div className="account-content" id="main">
        <h1 className="serif">Post settings</h1>
        <div className="account-grid">
          <PostSettingsForm
            postId={post.id}
            note={post.note}
            visibility={post.visibility}
            commentsEnabled={!!post.comments_enabled}
            handle={post.handle}
            contentWarning={post.content_warning}
            cwSpoilerSafe={!!post.cw_spoiler_safe}
          />
        </div>
      </div>
    </div>
  );
}
