import Link from "next/link";
import type { ReactNode } from "react";
import type { PostRow } from "@/lib/posts";
import { commaNumber, excerpt, plural, readingMinutes, relativeTime } from "@/lib/format";
import { BookmarkButton } from "@/components/bookmark-button";
import { ContentWarningEyebrow } from "@/components/content-warning";

/** One quiet row in a stream — hairline separated, never an elevated card. */
export function PostEntry({
  post,
  tags,
  showSeries = true,
  now,
  bookmarked,
  reason,
  menu,
  index,
}: {
  post: PostRow;
  tags: string[];
  showSeries?: boolean;
  now: number;
  /** Whether the reader has saved this piece. Undefined means there is no
      reader to have saved it — signed out, or a stream that hasn't asked —
      and the row draws no bookmark control at all. */
  bookmarked?: boolean;
  /** §3.7's "why am I seeing this", from `lib/rank.ts`'s largest contributing
      term. Present on ranked rows and on no others: a chronological feed is in
      the order it is in because of the clock, and inventing a sentence for that
      would make the line decoration. It is decoration nowhere — it is what
      makes the ranking defensible to the person it ranked for. */
  reason?: string;
  /** §3.7's controls: mute this tag, mute this author, show me less, not
      interested. Passed in rather than drawn here, because the row is rendered
      on four surfaces and only the feed has a profile to teach. */
  menu?: ReactNode;
  /** Position in a stream, printed as a folio in the margin. Only the feed has
      an order worth numbering; a profile's list is just a list. */
  index?: number;
}) {
  const when = post.published_at ? relativeTime(post.published_at, now) : "draft";
  const seriesBit =
    showSeries && post.series_title && post.part_no
      ? `${post.series_title} · Chapter ${post.part_no}${
          post.series_count ? ` of ${post.series_count}` : ""
        } · `
      : "";

  return (
    <article className={`row post-row${index ? " has-folio" : ""}`}>
      {index !== undefined && (
        <span className="post-folio" aria-hidden="true">
          {String(index).padStart(2, "0")}
        </span>
      )}
      <div className="post-author-line">
        {post.genre && (
          <Link href={`/?genre=${encodeURIComponent(post.genre)}`} className="post-kicker">
            {post.genre}
          </Link>
        )}
        <Link href={`/u/${post.handle}`}>{post.handle}</Link>
        <span aria-hidden="true">·</span>
        {/* Work in progress is the one state --ember exists for, and a piece
            that is not published is the only unfinished thing in a stream. */}
        <span className={post.published_at ? undefined : "draft-mark"}>{when}</span>
        {post.visibility !== "public" && <span className="draft-mark">· {post.visibility}</span>}
      </div>
      {/* Above the title, as on the post page: a warning read after the thing
          it warns about is not a warning. */}
      <ContentWarningEyebrow
        warning={post.content_warning}
        spoilerSafe={!!post.cw_spoiler_safe}
      />
      {/* A stream is read by opening things out of it, so the piece itself is the
          one link in the row worth fetching before it is asked for. */}
      <h2 className="serif">
        <Link href={`/s/${post.id}`} prefetch>
          {post.title}
        </Link>
      </h2>
      {seriesBit && <div className="post-series">{seriesBit.replace(/ · $/, "")}</div>}
      <p className="serif clamp2 post-excerpt">{excerpt(post.body)}</p>
      <div className="post-footer">
        {tags.map((t) => (
          <Link key={t} href={`/?tag=${encodeURIComponent(t)}`} className="post-tag tap">
            #{t}
          </Link>
        ))}
        {/* Ahead of the stats rather than after them: the stats take the whole
            width of a narrow row, and an action stranded under them is an
            action nobody finds. */}
        {bookmarked !== undefined && (
          <BookmarkButton postId={post.id} bookmarked={bookmarked} postTitle={post.title} />
        )}
        <span className="post-stats">
          {commaNumber(post.word_count)} words · {readingMinutes(post.word_count)} min
          {post.comments_enabled
            ? post.comment_count > 0 && ` · ${plural(post.comment_count, "comment")}`
            : " · Comments off"}
        </span>
      </div>
      {/* Under everything, in the faintest voice the ramp has: the row says what
          it is, and then says why it is here. Nothing is drawn when there is
          neither a reason nor a control, so a chronological stream keeps the
          shape it had. */}
      {(reason || menu) && (
        <div className="post-why">
          {reason && <span>{reason}</span>}
          {menu}
        </div>
      )}
    </article>
  );
}
