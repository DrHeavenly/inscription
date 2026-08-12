import Link from "next/link";
import { notFound } from "next/navigation";
import { Brand } from "@/components/brand";
import { MuteButton } from "@/components/safety-controls";
import { PostEntry } from "@/components/post-entry";
import { currentUser } from "@/lib/auth";
import { now } from "@/lib/db";
import { bookmarkedIds, feed, tagsForMany } from "@/lib/posts";
import { isMuted } from "@/lib/visibility";

export async function generateMetadata({ params }: { params: Promise<{ tag: string }> }) {
  const { tag } = await params;
  return { title: decodeURIComponent(tag) };
}

/**
 * §2.2's tag page.
 *
 * It reuses `feed()` with a tag filter rather than growing its own query, so the
 * visibility rules, the blocks and the mutes are the same ones every other list
 * answers to — a tag page with its own SELECT is a tag page that forgets one of
 * them eventually.
 *
 * Muting is the control offered here rather than following: §2.5 already has
 * `mutes(kind='tag')`, and a reader looking at a whole tag is at least as likely
 * to want less of it as more. Tag *following* would need its own table and a
 * place in the ranker, which is a larger change than this page.
 */
export default async function TagPage({ params }: { params: Promise<{ tag: string }> }) {
  const { tag: raw } = await params;
  const tag = decodeURIComponent(raw).trim().toLowerCase();
  if (!tag || tag.length > 40) notFound();

  const me = await currentUser();
  const viewerId = me?.id ?? null;

  const posts = await feed({ tag, viewerId, limit: 40 });
  const tags = await tagsForMany(posts.map((p) => p.id));
  const saved = await bookmarkedIds(me?.id, posts.map((p) => p.id));
  const muted = viewerId ? await isMuted(viewerId, "tag", tag) : false;
  const at = now();

  return (
    <main className="search-page">
      <header className="search-header">
        <Brand />
        <nav className="page-links" aria-label="Primary">
          <Link href="/">Feed</Link>
          <Link href="/explore">Explore</Link>
          <Link href="/search">Search</Link>
        </nav>
      </header>

      <section className="search-content" id="main">
        <span className="eyebrow">Tag</span>
        <h1 className="serif">{tag}</h1>
        {me && (
          <div className="hstack">
            <MuteButton kind="tag" value={tag} muted={muted} path={`/t/${encodeURIComponent(tag)}`} />
          </div>
        )}
        {muted && (
          <p className="meta">
            You have muted this tag, so it stays out of your feed. This page still shows it —
            muting is soft, and a URL is not a list.
          </p>
        )}

        <hr className="rule-accent" />

        {posts.length === 0 ? (
          <p className="empty-state">Nothing tagged {tag} yet.</p>
        ) : (
          posts.map((post) => (
            <PostEntry
              key={post.id}
              post={post}
              tags={tags.get(post.id) ?? []}
              now={at}
              bookmarked={me ? saved.has(post.id) : undefined}
            />
          ))
        )}
      </section>
    </main>
  );
}
