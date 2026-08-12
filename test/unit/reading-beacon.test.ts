import { describe, expect, it } from "vitest";
import { resumeScrollTop } from "@/components/reading-beacon";

/**
 * The beacon's geometry, which is the only part of the component that can be
 * wrong arithmetically rather than visually. The component itself needs a DOM
 * and belongs to the jsdom tier vitest.config.mts describes; this function was
 * exported precisely so the sum could be checked without one.
 *
 * The invariant under all of it: `trackReading()` measures depth as the
 * fraction of the article that has passed the *bottom* edge of the viewport, so
 * the inverse must put the furthest-read point back at that edge. Landing the
 * reader past unread text is the failure this guards.
 */
describe("resumeScrollTop", () => {
  it("puts the furthest-read point at the bottom edge of the viewport", () => {
    // A 4,000px article starting at the top of the document, read halfway, in
    // an 800px window: 2,000px of article has passed the bottom edge, so the
    // bottom edge belongs at 2,000 and the scroll is 1,200.
    expect(resumeScrollTop(0, 4_000, 800, 0.5)).toBe(1_200);
  });

  it("carries the article's own offset in the document", () => {
    // The same read, with the article pushed down by a header and a title.
    expect(resumeScrollTop(300, 4_000, 800, 0.5)).toBe(1_500);
  });

  it("returns the article's foot at full depth", () => {
    // Depth 1 means the end of the article reached the bottom edge, which is
    // the scroll position that shows the last screen of it.
    expect(resumeScrollTop(0, 4_000, 800, 1)).toBe(3_200);
  });

  it("goes negative when the left-off point is already on screen", () => {
    // Deliberately unclamped: the sign is the caller's signal to withdraw the
    // offer rather than scroll nowhere. A 1,000px article a quarter read, in an
    // 800px window, has its left-off point 550px above the fold already.
    expect(resumeScrollTop(0, 1_000, 800, 0.25)).toBe(-550);
  });

  it("never scrolls for an article shorter than the window", () => {
    // The whole piece is on screen from the first paint, so every depth in it
    // resolves to a position at or above the top of the document.
    for (const depth of [0.1, 0.5, 0.9, 1]) {
      expect(resumeScrollTop(0, 600, 900, depth)).toBeLessThanOrEqual(0);
    }
  });
});
