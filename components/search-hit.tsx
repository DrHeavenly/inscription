import Link from "next/link";
import { absoluteDate, readingMinutes } from "@/lib/format";
import { MARK_CLOSE, MARK_OPEN, type CommentHit, type SearchHit } from "@/lib/search";

/**
 * Renders a snippet with its matched words marked.
 *
 * FTS5 hands the match back wrapped in two private-use characters rather than in
 * markup, and the split happens here, into React children. A string stays a
 * string and a match becomes a `<mark>` — so nothing is ever interpolated into
 * HTML and lib/markdown.ts's escape-first rule is not involved. Highlighting by
 * building a string of tags is the ordinary way this feature becomes an
 * injection.
 */
function Marked({ text }: { text: string }) {
  const parts = text.split(MARK_OPEN);
  return (
    <>
      {parts.map((part, i) => {
        if (i === 0) return <span key={i}>{part}</span>;
        const [hit, ...rest] = part.split(MARK_CLOSE);
        return (
          <span key={i}>
            <mark>{hit}</mark>
            {rest.join(MARK_CLOSE)}
          </span>
        );
      })}
    </>
  );
}

export function PostHit({ hit }: { hit: SearchHit }) {
  return (
    <li>
      <article className="row search-hit">
        <h2 className="search-hit-title">
          <Link href={`/s/${hit.id}`} prefetch>
            {hit.title}
          </Link>
        </h2>
        <p className="search-hit-excerpt">
          <Marked text={hit.excerpt} />
        </p>
        <div className="meta hstack search-hit-meta">
          <Link href={`/u/${hit.handle}`}>@{hit.handle}</Link>
          {hit.series_title && <span>{hit.series_title}</span>}
          <span>{readingMinutes(hit.word_count)} min</span>
          {hit.published_at && <time dateTime={new Date(hit.published_at).toISOString()}>{absoluteDate(hit.published_at)}</time>}
        </div>
      </article>
    </li>
  );
}

export function CommentHitRow({ hit }: { hit: CommentHit }) {
  return (
    <li>
      <article className="row search-hit">
        <p className="search-hit-excerpt">
          <Marked text={hit.excerpt} />
        </p>
        <div className="meta hstack search-hit-meta">
          <Link href={`/u/${hit.handle}`}>@{hit.handle}</Link>
          <span>on</span>
          <Link href={`/s/${hit.post_id}/comments`} prefetch>
            {hit.post_title}
          </Link>
        </div>
      </article>
    </li>
  );
}
