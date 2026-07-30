import { Brand } from "@/components/brand";
import { PostEntry } from "@/components/post-entry";
import { SearchForm } from "@/components/search-form";
import { discover, tagsForMany } from "@/lib/posts";

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q = "" } = await searchParams;
  const query = q.trim().slice(0, 80);
  const posts = query ? await discover(query) : [];
  const tags = await tagsForMany(posts.map((post) => post.id));
  const now = Date.now();

  return (
    <main className="search-page">
      <header className="search-header"><Brand /><nav className="page-links" aria-label="Primary"><a href="/">Feed</a><a href="/write">Write</a></nav></header>
      <section className="search-content">
        <span className="eyebrow">Discover writing</span>
        <h1 className="serif">Find a thread to follow.</h1>
        <p className="dim">Search published titles, writers, forms, and tags. The writing itself stays for reading.</p>
        <SearchForm initial={query} />
        {query && (
          <div className="search-results" aria-live="polite">
            <div className="meta">{posts.length ? `${posts.length} result${posts.length === 1 ? "" : "s"} for “${query}”` : `No matches for “${query}”.`}</div>
            {posts.map((post) => <PostEntry key={post.id} post={post} tags={tags.get(post.id) ?? []} now={now} />)}
          </div>
        )}
      </section>
    </main>
  );
}
