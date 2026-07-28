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
    <article style={{ padding: "20px 0", borderBottom: "1px solid var(--border)" }}>
      <h2 className="serif" style={{ margin: "0 0 4px", font: "400 20px/1.35 Garamond, Georgia, serif" }}>
        <Link href={`/s/${post.id}`} style={{ color: "var(--text)" }}>
          {post.title}
        </Link>
      </h2>
      <div className="meta" style={{ marginBottom: 8 }}>
        <Link href={`/u/${post.handle}`} className="dim">
          {post.handle}
        </Link>
        {" · "}
        {seriesBit}
        {when}
        {post.visibility !== "public" && ` · ${post.visibility}`}
      </div>
      <p
        className="serif clamp2 dim"
        style={{ margin: "0 0 10px", font: "400 15px/1.6 Garamond, Georgia, serif", maxWidth: "62ch" }}
      >
        {excerpt(post.body)}
      </p>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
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
        <span className="meta" style={{ marginLeft: 4 }}>
          {commaNumber(post.word_count)} words · {readingMinutes(post.word_count)} min
          {post.comments_enabled
            ? post.comment_count > 0 && ` · ${plural(post.comment_count, "comment")}`
            : " · Comments off"}
        </span>
      </div>
    </article>
  );
}
