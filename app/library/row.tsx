import Link from "next/link";
import type { ReactNode } from "react";
import type { LibraryPost } from "@/lib/library";

/**
 * One shelf row, shared by /library and /library/history: the piece's name,
 * one quiet line of context under it, and — where there is progress to show —
 * a hairline fill, the same 1px vocabulary the post page reads with.
 *
 * `meta` is assembled by the caller because what is worth saying about a piece
 * differs per shelf. The fill only ever restates what the meta line has already
 * said in words, so it is hidden from the accessibility tree.
 *
 * `action` sits outside the link rather than inside it: a button nested in an
 * anchor is neither valid nor operable, and the row's own link is the piece.
 */
export function LibraryRow({
  post,
  meta,
  percent = null,
  action,
}: {
  post: LibraryPost;
  meta: string;
  percent?: number | null;
  action?: ReactNode;
}) {
  const series = post.series_title
    ? `${post.series_title}${post.part_no ? ` · Part ${post.part_no}` : ""}`
    : "";
  return (
    <li>
      <div className="row library-row">
        <Link href={`/s/${post.post_id}`} prefetch className="library-row-main">
          <span className="serif library-title">{post.title}</span>
          <span className="meta">
            {[`@${post.handle}`, series, meta].filter(Boolean).join(" · ")}
          </span>
          {percent !== null && (
            <span className="library-fill" aria-hidden="true">
              <span style={{ width: `${percent}%` }} />
            </span>
          )}
        </Link>
        {action}
      </div>
    </li>
  );
}
