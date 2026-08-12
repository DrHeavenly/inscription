"use client";

import { useEffect, useState } from "react";
import { trackReading } from "@/lib/reading-signal";

/**
 * Below this there is nothing to return to: a reader who left after the first
 * few lines is starting the piece, not resuming it, and an offer that moves the
 * page by a paragraph is noise. A depth of 1 is excluded for the mirror reason
 * — the bottom of the article has already been reached, so the offer would
 * point at where the reader already is.
 */
const MIN_RESUME_DEPTH = 0.05;

/**
 * The scroll position, in document coordinates, that reproduces `depth`.
 *
 * `trackReading()` measures depth as the fraction of the article that has
 * passed the bottom edge of the viewport, so this is that measurement inverted:
 * the furthest-read point goes back to the bottom edge, and the screen fills
 * with the last thing the reader read rather than the first thing they have
 * not. Erring towards re-reading a paragraph is the safe direction; landing
 * past unread text is not.
 *
 * Pure and unclamped so the caller can read the sign: a result at or above the
 * current scroll position means the left-off point is already on screen.
 */
export function resumeScrollTop(
  articleTop: number,
  articleHeight: number,
  viewportHeight: number,
  depth: number,
): number {
  return articleTop + depth * articleHeight - viewportHeight;
}

/**
 * Mounts §3.1's beacon against the story article and, when the reader has been
 * here before, offers §4.4's single hairline resume.
 *
 * The page renders this only for a signed-in reader who is not the author, so
 * both halves are absent — not merely inert — for everyone else.
 *
 * It finds the article by id rather than by ref because the article is
 * server-rendered: a ref would mean making the page a Client Component or
 * wrapping the article in an element that does not belong to the layout, and
 * the brief is explicit that the beacon must not change how the page renders.
 * An id changes nothing; nothing in the stylesheet selects one.
 */
export function ReadingBeacon({
  postId,
  wordCount,
  articleId,
  progress,
}: {
  postId: string;
  wordCount: number;
  articleId: string;
  /** The reader's own `reading_progress` row, flattened by the server. */
  progress: { depth: number; finished: boolean } | null;
}) {
  const depth = progress?.depth ?? 0;
  const resumable = !!progress && !progress.finished && depth >= MIN_RESUME_DEPTH && depth < 1;
  // Which post the offer has been withdrawn for, rather than a bare boolean:
  // moving from one chapter to the next is a navigation the router may serve by
  // re-rendering this component in place, and a withdrawal decided against one
  // post must not silence the offer on the one after it.
  const [withdrawn, setWithdrawn] = useState<string | null>(null);
  const offer = resumable && withdrawn !== postId;

  useEffect(() => {
    const el = document.getElementById(articleId);
    if (!el) return;
    // The teardown is the route change: React unmounts the page and the beacon
    // sends its last sample on the way out.
    return trackReading(el, postId, wordCount);
  }, [articleId, postId, wordCount]);

  useEffect(() => {
    if (!offer) return;
    const el = document.getElementById(articleId);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const top = resumeScrollTop(rect.top + window.scrollY, rect.height, window.innerHeight, depth);
    // The viewport is not knowable on the server, so the depth test there can
    // only be a floor. On a short article, or a tall window, the left-off point
    // is already on screen and the offer would scroll nowhere. Withdrawing it
    // after hydration costs one shift of the prose in that case, which is the
    // cheaper of the two wrongs.
    if (top <= window.scrollY) setWithdrawn(postId);
  }, [offer, articleId, depth, postId]);

  if (!offer) return null;

  const resume = () => {
    const el = document.getElementById(articleId);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const top = resumeScrollTop(rect.top + window.scrollY, rect.height, window.innerHeight, depth);
    window.scrollTo({
      top: Math.max(0, top),
      // A reader who has asked the system to stop moving gets the position
      // without the journey.
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
    // Focus follows the scroll, or the next Tab would come from a control now
    // a screen and a half above and haul the page back up. The article takes no
    // tabindex of its own; -1 makes it focusable without putting it in the tab
    // order, and `preventScroll` keeps it from fighting the scroll above.
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
    // The row stays. Removing it would shorten the document by its own height
    // underneath the scroll that was just performed, and land the reader a row
    // short of where they asked to be — and the scroll takes it off screen
    // anyway.
  };

  return (
    <div className="row tap resume-offer">
      <button type="button" className="ghost" onClick={resume}>
        Resume where you left off
      </button>
      <span className="meta">{Math.round(depth * 100)}% in</span>
    </div>
  );
}
