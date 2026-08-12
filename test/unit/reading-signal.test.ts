import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classify, trackReading, type ReadingSample } from "@/lib/reading-signal";

// The beacon reaches for the Server Action through a dynamic import, so the
// action is the one thing that has to be stubbed to test the measurement.
vi.mock("@/app/actions", () => ({ recordReading: vi.fn(async () => {}) }));

// 240 words is exactly one minute of expected reading time, which puts every
// threshold in §3.1's table on a round number of milliseconds: 20% is 12,000,
// 50% is 30,000, 85% is 51,000. The boundaries are asserted against those
// literals rather than against the formula, so a change to the formula fails
// here instead of quietly moving the thresholds with it.
const MINUTE = 240;

const sample = (over: Partial<ReadingSample> = {}): ReadingSample => ({
  postId: "p1",
  depth: 1,
  dwellMs: 60_000,
  wordCount: MINUTE,
  ...over,
});

describe("classify — expected reading time", () => {
  it("puts one minute of expectation on 240 words", () => {
    // Right at 50% of expected with the read's depth: the read floor.
    expect(classify(sample({ depth: 0.8, dwellMs: 30_000 }))).toBe("read");
    // The same fractions on a 60-word poem, which expects 15,000ms.
    expect(classify(sample({ depth: 0.8, dwellMs: 7_500, wordCount: 60 }))).toBe("read");
    expect(classify(sample({ depth: 0.8, dwellMs: 7_499, wordCount: 60 }))).toBe("partial");
  });

  it("calls the bottom of a long chapter in eleven seconds a glance", () => {
    // §3.1's own example: depth alone never makes a read.
    expect(classify(sample({ depth: 1, dwellMs: 11_000, wordCount: 4_000 }))).toBe("glance");
  });
});

describe("classify — the partial/glance boundary", () => {
  it("is a glance just below depth 0.25 and a partial at it", () => {
    expect(classify(sample({ depth: 0.2499, dwellMs: 12_000 }))).toBe("glance");
    expect(classify(sample({ depth: 0.25, dwellMs: 12_000 }))).toBe("partial");
    expect(classify(sample({ depth: 0.2501, dwellMs: 12_000 }))).toBe("partial");
  });

  it("is a glance just below 20% of expected dwell and a partial at it", () => {
    expect(classify(sample({ depth: 0.25, dwellMs: 11_999 }))).toBe("glance");
    expect(classify(sample({ depth: 0.25, dwellMs: 12_000 }))).toBe("partial");
    expect(classify(sample({ depth: 0.25, dwellMs: 12_001 }))).toBe("partial");
  });

  it("needs both: either floor alone is a glance", () => {
    expect(classify(sample({ depth: 1, dwellMs: 11_999 }))).toBe("glance");
    expect(classify(sample({ depth: 0.24, dwellMs: 600_000 }))).toBe("glance");
  });
});

describe("classify — the read boundary", () => {
  it("is a partial just below depth 0.80 and a read at it", () => {
    expect(classify(sample({ depth: 0.7999, dwellMs: 30_000 }))).toBe("partial");
    expect(classify(sample({ depth: 0.8, dwellMs: 30_000 }))).toBe("read");
    expect(classify(sample({ depth: 0.8001, dwellMs: 30_000 }))).toBe("read");
  });

  it("is a partial just below 50% of expected dwell and a read at it", () => {
    expect(classify(sample({ depth: 0.8, dwellMs: 29_999 }))).toBe("partial");
    expect(classify(sample({ depth: 0.8, dwellMs: 30_000 }))).toBe("read");
    expect(classify(sample({ depth: 0.8, dwellMs: 30_001 }))).toBe("read");
  });
});

describe("classify — the deep_read boundary", () => {
  it("is a read just below depth 0.95 and a deep read at it", () => {
    expect(classify(sample({ depth: 0.9499, dwellMs: 51_000 }))).toBe("read");
    expect(classify(sample({ depth: 0.95, dwellMs: 51_000 }))).toBe("deep_read");
    expect(classify(sample({ depth: 0.9501, dwellMs: 51_000 }))).toBe("deep_read");
  });

  it("is a read just below 85% of expected dwell and a deep read at it", () => {
    expect(classify(sample({ depth: 0.95, dwellMs: 50_999 }))).toBe("read");
    expect(classify(sample({ depth: 0.95, dwellMs: 51_000 }))).toBe("deep_read");
    expect(classify(sample({ depth: 0.95, dwellMs: 51_001 }))).toBe("deep_read");
  });

  it("does not promote past a class whose depth it has not reached", () => {
    // Hours on the page with a third of the chapter read is still a partial.
    expect(classify(sample({ depth: 0.5, dwellMs: 3_600_000 }))).toBe("partial");
    expect(classify(sample({ depth: 0.94, dwellMs: 3_600_000 }))).toBe("read");
  });
});

describe("classify — degenerate input", () => {
  it("calls a post with no words a glance however it was scrolled", () => {
    // No words means no expected reading time, so every dwell floor would be
    // satisfied by zero milliseconds and depth alone would decide.
    expect(classify(sample({ depth: 1, dwellMs: 600_000, wordCount: 0 }))).toBe("glance");
    expect(classify(sample({ depth: 1, dwellMs: 0, wordCount: 0 }))).toBe("glance");
  });

  it("treats a negative or unusable word count as no words", () => {
    expect(classify(sample({ depth: 1, dwellMs: 600_000, wordCount: -400 }))).toBe("glance");
    expect(classify(sample({ depth: 1, dwellMs: 600_000, wordCount: Number.NaN }))).toBe("glance");
  });

  it("clamps depth above 1 rather than trusting it", () => {
    expect(classify(sample({ depth: 42, dwellMs: 51_000 }))).toBe("deep_read");
    expect(classify(sample({ depth: 42, dwellMs: 30_000 }))).toBe("read");
  });

  it("clamps depth below 0 to nothing read", () => {
    expect(classify(sample({ depth: -1, dwellMs: 600_000 }))).toBe("glance");
    expect(classify(sample({ depth: -0.0001, dwellMs: 600_000 }))).toBe("glance");
  });

  it("gives a negative dwell no credit", () => {
    expect(classify(sample({ depth: 1, dwellMs: -1 }))).toBe("glance");
    expect(classify(sample({ depth: 1, dwellMs: -600_000 }))).toBe("glance");
  });

  it("gives a non-finite dwell no credit", () => {
    // Infinity would otherwise clear every floor in the table.
    expect(classify(sample({ depth: 1, dwellMs: Number.POSITIVE_INFINITY }))).toBe("glance");
    expect(classify(sample({ depth: 1, dwellMs: Number.NaN }))).toBe("glance");
  });

  it("gives a non-finite depth no credit", () => {
    expect(classify(sample({ depth: Number.NaN, dwellMs: 600_000 }))).toBe("glance");
  });

  it("scores a zero-length sample as a glance", () => {
    expect(classify(sample({ depth: 0, dwellMs: 0 }))).toBe("glance");
  });
});

/**
 * A DOM small enough to hold in the head: the beacon needs four listeners, a
 * viewport height, an element that reports a rectangle, and a frame callback.
 * The component tier will bring jsdom when it arrives (see vitest.config.mts);
 * dwell arithmetic and listener bookkeeping do not need a browser to be tested,
 * and they are the part of this module most likely to be wrong.
 */
class FakeTarget {
  listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, fn: () => void) {
    const set = this.listeners.get(type) ?? new Set();
    set.add(fn);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, fn: () => void) {
    this.listeners.get(type)?.delete(fn);
  }
  emit(type: string) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
  }
  get bound(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }
}

describe("trackReading", () => {
  const VIEWPORT = 800;
  const ARTICLE = 4_000;

  let win: FakeTarget & { innerHeight: number };
  let doc: FakeTarget & { visibilityState: string };
  let frames: (() => void)[];
  let scrolled: number;
  let el: HTMLElement;
  let recordReading: ReturnType<typeof vi.fn>;

  const flushFrames = () => {
    const queued = frames;
    frames = [];
    for (const fn of queued) fn();
  };

  /** Advances the clock, the heartbeat and the microtask queue together. */
  const tick = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
  };

  const scrollTo = (y: number) => {
    scrolled = y;
    win.emit("scroll");
    flushFrames();
  };

  const samples = () => recordReading.mock.calls.map((c) => c[0] as ReadingSample);

  beforeEach(async () => {
    // `performance` is faked alongside the timers so the beacon's monotonic
    // clock and its heartbeat cannot drift apart inside a test.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    win = Object.assign(new FakeTarget(), { innerHeight: VIEWPORT });
    doc = Object.assign(new FakeTarget(), { visibilityState: "visible" });
    frames = [];
    scrolled = 0;
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("requestAnimationFrame", (fn: () => void) => frames.push(fn));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    el = {
      getBoundingClientRect: () => ({ top: -scrolled, height: ARTICLE }),
    } as unknown as HTMLElement;
    ({ recordReading } = (await import("@/app/actions")) as unknown as {
      recordReading: ReturnType<typeof vi.fn>;
    });
    recordReading.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("emits on the 30s heartbeat while the reader is active", async () => {
    const stop = trackReading(el, "p1", 4_000);
    await tick(30_000);
    expect(samples()).toHaveLength(1);
    expect(samples()[0]).toMatchObject({ postId: "p1", wordCount: 4_000, dwellMs: 30_000 });
    win.emit("keydown");
    await tick(30_000);
    expect(samples()[1].dwellMs).toBe(60_000);
    stop();
  });

  it("stops accumulating dwell after 60s without interaction", async () => {
    const stop = trackReading(el, "p1", 4_000);
    await tick(180_000);
    // Two heartbeats banked 30s each; every one after that had nothing new to
    // say, because the reader had been idle for a minute.
    expect(samples()).toHaveLength(2);
    expect(samples()[1].dwellMs).toBe(60_000);

    // Any interaction restarts the accrual from that moment, not from the
    // stretch that was slept through.
    win.emit("pointermove");
    await tick(30_000);
    expect(samples()[2].dwellMs).toBe(90_000);
    stop();
  });

  it("pauses on a hidden tab and reports what it had", async () => {
    const stop = trackReading(el, "p1", 4_000);
    await tick(10_000);
    doc.visibilityState = "hidden";
    doc.emit("visibilitychange");
    // The send is a dynamic import away, so it lands a microtask later — which
    // is exactly the loss §3.1 accepts on a hard tab kill.
    await tick(0);
    expect(samples()).toHaveLength(1);
    expect(samples()[0].dwellMs).toBe(10_000);

    // A tab left in the background for a minute is not reading, and a
    // `visibilitychange` that fires twice does not write the same row twice.
    await tick(60_000);
    doc.emit("visibilitychange");
    expect(samples()).toHaveLength(1);

    doc.visibilityState = "visible";
    doc.emit("visibilitychange");
    await tick(30_000);
    // The heartbeat keeps its own phase from mount rather than restarting, so
    // the next one lands 20s after the reader came back: 10s before hiding,
    // 20s after, and none of the minute in between.
    expect(samples()[1].dwellMs).toBe(30_000);
    stop();
  });

  it("reports the furthest depth reached, not the depth it ended on", async () => {
    const stop = trackReading(el, "p1", 4_000);
    // The window alone covers a fifth of the article before any scrolling.
    scrollTo(0);
    await tick(30_000);
    expect(samples()[0].depth).toBeCloseTo(VIEWPORT / ARTICLE, 6);

    scrollTo(ARTICLE - VIEWPORT);
    win.emit("keydown");
    await tick(30_000);
    // Past the foot of the article, so the fraction is clamped rather than
    // overrun.
    expect(samples()[1].depth).toBe(1);

    scrollTo(0);
    win.emit("keydown");
    await tick(30_000);
    expect(samples()[2].depth).toBe(1);
    stop();
  });

  it("removes every listener and reports a last sample on teardown", async () => {
    const stop = trackReading(el, "p1", 4_000);
    expect(win.bound + doc.bound).toBeGreaterThan(0);
    await tick(5_000);
    expect(samples()).toHaveLength(0);

    stop();
    expect(win.bound + doc.bound).toBe(0);
    // A route change unmounts the page, and this is the sitting's last word.
    await tick(0);
    expect(samples()).toHaveLength(1);
    expect(samples()[0].dwellMs).toBe(5_000);

    // Nothing fires after teardown: no heartbeat, no stray listener.
    await tick(120_000);
    win.emit("scroll");
    expect(samples()).toHaveLength(1);
  });

  it("is a safe no-op without an element", () => {
    expect(() => trackReading(null as unknown as HTMLElement, "p1", 100)()).not.toThrow();
    expect(samples()).toHaveLength(0);
  });
});
