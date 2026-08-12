/**
 * The reading beacon: the only producer of §3.1's reading events.
 *
 * Two halves that never meet. `classify()` is pure — no DOM, no database, no
 * clock — because it is the single arbiter of what a "read" is, shared by the
 * capture path and by the ranker's tests. `trackReading()` is the browser half
 * that measures a sitting and hands samples to the Server Action.
 *
 * Deliberately not marked `"use client"`: the server imports `classify` and the
 * post page imports `trackReading`, and nothing here touches the DOM at module
 * scope, so one module can serve both.
 *
 * Honest limit, stated where it is easiest to forget: there is no impressions
 * table. "Shown in the feed but never opened" is not a signal this system has,
 * so nothing below tries to infer one.
 */

export type ReadingSample = {
  postId: string;
  depth: number; // 0..1, max reached
  dwellMs: number; // active only
  wordCount: number;
};

/**
 * §3.1 normalizes by length so a poem and a chapter are comparable: expected
 * reading time is `wordCount / 240` minutes, which is 250ms of expectation per
 * word. The table mixes those fractions of expected time with absolute depths,
 * so the units have to be kept apart — depth is a ratio, dwell is milliseconds.
 */
const MS_PER_WORD = 60_000 / 240;

/** Classification lives with the ranker, not the client — pure and testable. */
export function classify(sample: ReadingSample): "glance" | "partial" | "read" | "deep_read" {
  // Everything arriving here is client-reported and therefore a lie until
  // proven otherwise. Clamping inside the arbiter rather than at each call site
  // means the ranker's tests and the capture path cannot disagree about what a
  // depth of 1.4 or a dwell of -1 means.
  const depth = clamp(sample.depth, 0, 1);
  const dwellMs = Math.max(0, finite(sample.dwellMs));
  const wordCount = Math.max(0, finite(sample.wordCount));

  // A post with no words has no expected reading time, and every dwell floor
  // below would be satisfied by zero milliseconds — a scroll-past of an empty
  // post would classify as a deep read on depth alone. There is nothing to
  // measure, so there is nothing to score: it is a glance, recorded for
  // diagnostics and weighted 0. (`countWords()` strips fenced code, so a body
  // that is nothing but a code block lands here too. Undercounting a rarity is
  // the safe direction; manufacturing signal is not.)
  if (wordCount === 0) return "glance";

  const expectedMs = wordCount * MS_PER_WORD;

  // The complement of §3.1's `glance` row, written as the gate it is: dwell
  // below 20% of expected *or* depth below 0.25 and nothing else can apply.
  // The dwell floor is what defeats the scroll-past — the bottom of a
  // 4,000-word chapter reached in eleven seconds is a glance, not a read, no
  // matter the depth.
  if (depth < 0.25 || dwellMs < 0.2 * expectedMs) return "glance";
  if (depth >= 0.95 && dwellMs >= 0.85 * expectedMs) return "deep_read";
  if (depth >= 0.8 && dwellMs >= 0.5 * expectedMs) return "read";
  return "partial";
}

function finite(n: number): number {
  // A non-finite number is not a measurement. NaN and ±Infinity get no credit
  // rather than propagating through every comparison below as `false`.
  return Number.isFinite(n) ? n : 0;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, finite(n)));
}

/** Emitted every 30s while the reader is active, per §3.1. */
const HEARTBEAT_MS = 30_000;

/** Dwell stops accruing 60s after the last interaction, per §3.1. */
const IDLE_CUTOFF_MS = 60_000;

/**
 * Pointer movement fires far more often than the second the idle timer counts
 * in, so anything finer than this is arithmetic for its own sake.
 */
const POINTER_THROTTLE_MS = 1_000;

/** Mounts trackers on the article element. Returns a teardown. */
export function trackReading(el: HTMLElement, postId: string, wordCount: number): () => void {
  // A server pass, or a caller whose ref has not attached yet. The teardown
  // still has to exist and still has to be safe to call.
  if (typeof window === "undefined" || !el) return () => {};

  let maxDepth = 0;
  let activeMs = 0;
  // `performance.now()` rather than lib/db's `now()`: that clock seam lives in
  // a server module — it reaches node:fs and @libsql/client — and cannot enter
  // the browser bundle. A monotonic timer is also the right instrument for a
  // duration: a system clock adjustment mid-chapter must not invent dwell or
  // erase it.
  let accrualStart: number | null = performance.now();
  let lastActivity = accrualStart;
  let sentDepth = -1;
  let sentDwell = -1;
  let frame = 0;

  /** Banks the time since the last settle, minus whatever of it was idle. */
  const settle = (at: number) => {
    if (accrualStart === null) return;
    const until = Math.min(at, lastActivity + IDLE_CUTOFF_MS);
    if (until > accrualStart) activeMs += until - accrualStart;
    accrualStart = at;
  };

  const measure = () => {
    const rect = el.getBoundingClientRect();
    // The furthest point of the article that has been inside the viewport, as
    // a fraction of its height. An article shorter than the window is wholly
    // on screen the moment it renders — which is exactly why depth alone can
    // never make a read.
    const reached = window.innerHeight - rect.top;
    const depth = rect.height > 0 ? reached / rect.height : 1;
    if (depth > maxDepth) maxDepth = clamp(depth, 0, 1);
  };

  // Reading `getBoundingClientRect()` inside a scroll handler forces layout;
  // coalescing to one read a frame keeps the measurement off the scroll's
  // critical path.
  const scheduleMeasure = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      measure();
    });
  };

  const emit = () => {
    settle(performance.now());
    // Nothing new to report: an idle or hidden tab reaching its heartbeat, or
    // a `visibilitychange` that fired twice. The ledger's row for this sitting
    // would be rewritten with the values it already holds.
    if (maxDepth <= sentDepth && activeMs <= sentDwell) return;
    sentDepth = maxDepth;
    sentDwell = activeMs;
    const sample: ReadingSample = {
      postId,
      depth: maxDepth,
      dwellMs: Math.round(activeMs),
      wordCount,
    };
    // Imported here rather than at the top of the file: app/actions.ts imports
    // `classify` from this module, and reaching back for the action at module
    // scope would close that loop before either module has finished evaluating.
    // §3.1 chooses a Server Action over `navigator.sendBeacon` deliberately —
    // the auth story stays uniform, and the price is the last sample of a hard
    // tab kill.
    void import("@/app/actions")
      .then((m) => m.recordReading(sample))
      .catch(() => {
        // A lost measurement is not worth interrupting a reader over. The next
        // heartbeat carries the same cumulative sample anyway.
      });
  };

  const wake = (at = performance.now()) => {
    // Settle first: the idle cap applies to the stretch *before* this
    // interaction, so the old `lastActivity` is the one that bounds it.
    settle(at);
    lastActivity = at;
  };

  const onScroll = () => {
    wake();
    scheduleMeasure();
  };

  const onKeyDown = () => wake();

  const onPointerMove = () => {
    const at = performance.now();
    if (at - lastActivity < POINTER_THROTTLE_MS) return;
    wake(at);
  };

  const onVisibility = () => {
    const at = performance.now();
    if (document.visibilityState === "hidden") {
      settle(at);
      accrualStart = null;
      emit();
    } else {
      accrualStart = at;
      lastActivity = at;
    }
  };

  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", scheduleMeasure, { passive: true });
  window.addEventListener("keydown", onKeyDown, { passive: true });
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  document.addEventListener("visibilitychange", onVisibility);
  const beat = setInterval(emit, HEARTBEAT_MS);
  measure();

  return () => {
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", scheduleMeasure);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("visibilitychange", onVisibility);
    clearInterval(beat);
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    // A route change lands here — React unmounts the page — and this is the
    // last chance to report the sitting.
    emit();
  };
}
