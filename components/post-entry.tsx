import Link from "next/link";
import type { PostRow } from "@/lib/posts";
import { commaNumber, excerpt, plural, readingMinutes, relativeTime } from "@/lib/format";

/** One quiet row in a stream — hairline separated, never an elevated card. */
export function PostEntry({
  post,
  tags,
  showSeries = true,
  now,
}: {
  post: PostRow;
  tags: string[];
  showSeries?: boolean;
  now: number;
}) {
  const when = post.published_at ? relativeTime(post.published_at, now) : "draft";
  const seriesBit =
    showSeries && post.series_title && post.part_no
      ? `${post.series_title} · Chapter ${post.part_no}${
          post.series_count ? ` of ${post.series_count}` : ""
        } · `
      : "";

  return (
    <article className="post-entry">
      <div className="post-author-line">
        <span className="avatar avatar-small" />
        <Link href={`/u/${post.handle}`}>{post.handle}</Link>
        <span>·</span>
        <span>{when}</span>
        {post.visibility !== "public" && <span>· {post.visibility}</span>}
      </div>
      <h2 className="serif">
        <Link href={`/s/${post.id}`} style={{ color: "var(--text)" }}>
          {post.title}
        </Link>
      </h2>
      {seriesBit && <div className="post-series">{seriesBit.replace(/ · $/, "")}</div>}
      <p
        className="serif clamp2 post-excerpt"
      >
        {excerpt(post.body)}
      </p>
      <div className="post-footer">
        {post.genre && (
          <Link href={`/?genre=${encodeURIComponent(post.genre)}`} className="chip">
            {post.genre}
          </Link>
        )}
        {tags.map((t) => (
          <Link key={t} href={`/?tag=${encodeURIComponent(t)}`} className="chip">
            {t}
          </Link>
        ))}
        <span className="post-stats">
          {commaNumber(post.word_count)} words · {readingMinutes(post.word_count)} min
          {post.comments_enabled
            ? post.comment_count > 0 && ` · ${plural(post.comment_count, "comment")}`
            : " · Comments off"}
        </span>
      </div>
    </article>
  );
}
