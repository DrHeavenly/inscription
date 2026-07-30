import Link from "next/link";

export function SearchForm({ initial = "", compact = false }: { initial?: string; compact?: boolean }) {
  return (
    <form action="/search" className={`search-form${compact ? " compact" : ""}`} role="search">
      <label className="sr-only" htmlFor={compact ? "site-search" : "search-query"}>Search Inscription</label>
      <input
        id={compact ? "site-search" : "search-query"}
        name="q"
        className="field"
        defaultValue={initial}
        placeholder="Search titles, writers, and tags"
        type="search"
        maxLength={80}
      />
      <button className="primary" type="submit">Search</button>
      {!compact && <Link href="/" className="ghost">Back to feed</Link>}
    </form>
  );
}
