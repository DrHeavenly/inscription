import Link from "next/link";
import { Brand } from "@/components/brand";
import { PostEntry } from "@/components/post-entry";
import { SearchForm } from "@/components/search-form";
import { CommentHitRow, PostHit } from "@/components/search-hit";
import { bookmarkedIds, discover, tagsForMany } from "@/lib/posts";
import { searchComments, searchPosts } from "@/lib/search";
import { currentUser } from "@/lib/auth";
import { now } from "@/lib/db";

/**
 * Two searches, deliberately, because readers arrive with two different
 * questions.
 *
 * `discover()` matches titles, handles, forms and tags — the quick "find me that
 * writer" box, and the one that answers instantly. `searchPosts()` reads the
 * writing itself, which is what someone chasing a half-remembered sentence
 * needs. Folding the second into the first would have made the common case slow
 * to serve the rarer one.
 */
export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; in?: string }>;
}) {
  const { q = "", in: scope = "writing" } = await searchParams;
  const query = q.trim().slice(0, 80);
  const me = await currentUser();
  const viewerId = me?.id ?? null;
  const inText = scope === "text";
  const inComments = scope === "comments";

  const posts = query && !inText && !inComments ? await discover(query, viewerId) : [];
  const hits = query && inText ? await searchPosts(query, viewerId) : [];
  const remarks = query && inComments ? await searchComments(query, viewerId) : [];

  const tags = await tagsForMany(posts.map((post) => post.id));
  const saved = await bookmarkedIds(me?.id, posts.map((post) => post.id));
  const ref = now();
  const total = posts.length + hits.length + remarks.length;

  const tab = (id: string, label: string) => (
    <Link
      href={query ? `/search?q=${encodeURIComponent(query)}&in=${id}` : `/search?in=${id}`}
      className={`chip${scope === id ? " on" : ""}`}
      aria-current={scope === id ? "page" : undefined}
    >
      {label}
    </Link>
  );

  return (
    <main className="search-page">
      <header className="search-header">
        <Brand />
        <nav className="page-links" aria-label="Primary">
          <Link href="/">Feed</Link>
          <Link href="/write">Write</Link>
        </nav>
      </header>
      <section className="search-content" id="main">
        <span className="eyebrow">Discover writing</span>
        <h1 className="serif">Find a thread to follow.</h1>
        <p>Search titles, writers, forms and tags — or the writing and the discussion itself.</p>
        <SearchForm initial={query} />
        <nav className="hstack search-scopes" aria-label="What to search">
          {tab("writing", "Titles & writers")}
          {tab("text", "Full text")}
          {tab("comments", "Discussion")}
        </nav>
        {query && (
          <div className="search-results" aria-live="polite">
            {total === 0 ? (
              <p className="empty-state">No matches for “{query}”.</p>
            ) : (
              <>
                <div className="meta">{`${total} result${total === 1 ? "" : "s"} for “${query}”`}</div>
                {posts.map((post) => (
                  <PostEntry
                    key={post.id}
                    post={post}
                    tags={tags.get(post.id) ?? []}
                    now={ref}
                    bookmarked={me ? saved.has(post.id) : undefined}
                  />
                ))}
                {hits.length > 0 && (
                  <ul className="search-hits">
                    {hits.map((hit) => (
                      <PostHit key={hit.id} hit={hit} />
                    ))}
                  </ul>
                )}
                {remarks.length > 0 && (
                  <ul className="search-hits">
                    {remarks.map((hit) => (
                      <CommentHitRow key={hit.comment_id} hit={hit} />
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
