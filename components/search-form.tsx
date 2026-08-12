import Link from "next/link";

export function SearchForm({ initial = "", compact = false }: { initial?: string; compact?: boolean }) {
  return (
    <form action="/search" className={`search-form${compact ? " compact" : ""}`} role="search">
      {/* The field's name is carried on the control itself: a visually hidden
          label needs a class the stylesheet does not define, and the row is one
          field and one button, which nothing needs a caption to read. */}
      <input
        id={compact ? "site-search" : "search-query"}
        name="q"
        className="field"
        aria-label="Search Inscription"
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
