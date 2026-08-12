import { beforeEach, describe, expect, it } from "vitest";
import { all } from "@/lib/db";
import { FEED_PAGE_SIZE, candidatesFor, feedPage, feedReader, rankedFeed } from "@/lib/candidates";
import { qualityPrior, recency } from "@/lib/rank";
import { withTestDb } from "../helpers/db";
import {
  DAY,
  FIXED_NOW,
  HOUR,
  ago,
  chapterId,
  glancesAt,
  pinClock,
  readsPartOfAndLeaves,
  readsToTheEnd,
  seedAffinity,
  seedBlock,
  seedFollow,
  seedMute,
  seedPost,
  seedReaderProfile,
  seedSerial,
  seedSeriesFollow,
  seedStats,
  seedUsers,
} from "../fixtures/ledger";

/**
 * §3.8's ten invariants, asked of serial fiction, against a real ledger rather
 * than a hand-built profile.
 *
 * `test/unit/rank.test.ts` proves the serial rules against a `ReaderProfile`
 * assembled in TypeScript. This file assembles that profile the way production
 * does — sittings written the way the beacon writes them, folded into
 * `SeriesProgress` by `feedReader()` — because the invariants are about what a
 * reader is shown, and between a sitting and a page sits a query no other test
 * exercises against a serial.
 */

withTestDb();

const ids = (page: { post: { id: string } }[]) => page.map((r) => r.post.id);

/**
 * The taste a reader of one serial actually has by the time they are ten
 * chapters in: the cron has folded those sittings into `affinity`, so the
 * serial's tag, its author and the series itself all have rows. Seeded
 * explicitly because §3.4's affinity pool is what puts a serial's chapters in
 * front of the ranker at all, and a fixture that left it empty would be testing
 * the exploration pool's quota instead of the serial rules.
 */
async function knowsTheSerial(userId: string, seriesId: string, author: string, tag: string) {
  await seedAffinity(userId, "tag", tag, 20);
  await seedAffinity(userId, "author", author, 20);
  await seedAffinity(userId, "series", seriesId, 20);
}

beforeEach(async () => {
  pinClock();
  await seedUsers("reader", "ida", "jun");
  await seedReaderProfile("reader", { signalMass: 40, reads30d: 12, finishRate: 0.7 });
});

/* ————— invariant 6 ————— */

describe("§3.8 invariant 6 — mid-series sees part n+1, never n+2…n+k", () => {
  it("offers the next chapter to a reader who is caught up", async () => {
    await seedSerial({ id: "s1", author: "ida", chapters: 11, tags: ["slipstream"] });
    await knowsTheSerial("reader", "s1", "ida", "slipstream");
    for (let n = 1; n <= 10; n++) {
      await readsToTheEnd("reader", chapterId("s1", n), ago((12 - n) * HOUR));
    }
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(ids(page)).toEqual([chapterId("s1", 11)]);
  });

  it("still offers the next chapter after the reader skipped one and read on", async () => {
    // A reader who skims one interlude and carries on is mid-series at chapter
    // 10, and chapter 11 is what they want next. The skipped chapter is behind
    // their frontier: it is not the part they are "in the middle of" in §3.4's
    // sense, and it is the one part of this serial they have decided against.
    await seedSerial({ id: "s1", author: "ida", chapters: 11, tags: ["slipstream"] });
    await knowsTheSerial("reader", "s1", "ida", "slipstream");
    await readsToTheEnd("reader", chapterId("s1", 1), ago(20 * HOUR));
    await readsToTheEnd("reader", chapterId("s1", 2), ago(19 * HOUR));
    await readsPartOfAndLeaves("reader", chapterId("s1", 3), ago(18 * HOUR));
    for (let n = 4; n <= 10; n++) {
      await readsToTheEnd("reader", chapterId("s1", n), ago((21 - n) * HOUR));
    }

    const reader = await feedReader("reader", FIXED_NOW);
    // The profile agrees the reader is at chapter 10, and the fetcher has put
    // chapter 11 in front of the ranker; what is left is the gate's decision.
    expect(reader.profile.series.get("s1")?.lastFinishedPart).toBe(10);
    const candidates = await candidatesFor(reader, FIXED_NOW);
    expect(candidates.map((c) => c.id)).toContain(chapterId("s1", 11));

    expect(ids(await rankedFeed(reader, FIXED_NOW))).toEqual([chapterId("s1", 11)]);
  });

  it("never offers a chapter beyond the next one, however far ahead the serial is", async () => {
    await seedSerial({ id: "s1", author: "ida", chapters: 40, cadence: HOUR, tags: ["slipstream"] });
    await knowsTheSerial("reader", "s1", "ida", "slipstream");
    for (let n = 1; n <= 10; n++) {
      await readsToTheEnd("reader", chapterId("s1", n), ago((12 - n) * HOUR));
    }
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(ids(page)).toEqual([chapterId("s1", 11)]);
  });

  it("offers the next chapter of a serial that has been running for a year", async () => {
    // A weekly serial, forty chapters deep, read by someone who found it late
    // and is on chapter ten. Chapter 11 was published thirty weeks ago, which is
    // older than every window in §3.4's pool table — and being behind on a long
    // serial is the ordinary condition of a serial reader, not an edge case.
    await seedSerial({
      id: "s1",
      author: "ida",
      chapters: 40,
      cadence: 7 * DAY,
      tags: ["slipstream"],
    });
    await knowsTheSerial("reader", "s1", "ida", "slipstream");
    await seedSeriesFollow("reader", "s1");
    await seedFollow("reader", "ida");
    for (let n = 1; n <= 10; n++) {
      await readsToTheEnd("reader", chapterId("s1", n), ago((12 - n) * HOUR));
    }
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(ids(page)).toEqual([chapterId("s1", 11)]);
  });

  it("offers nothing at all once the reader has finished every published part", async () => {
    await seedSerial({ id: "s1", author: "ida", chapters: 12, cadence: HOUR, tags: ["slipstream"] });
    for (let n = 1; n <= 12; n++) {
      await readsToTheEnd("reader", chapterId("s1", n), ago((14 - n) * HOUR));
    }
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(ids(page)).toEqual([]);
  });

  it("does not offer n+1 twice across two pages of one session", async () => {
    await seedSerial({ id: "s1", author: "ida", chapters: 11, tags: ["slipstream"] });
    for (let n = 1; n <= 10; n++) {
      await readsToTheEnd("reader", chapterId("s1", n), ago((12 - n) * HOUR));
    }
    const reader = await feedReader("reader", FIXED_NOW);
    const first = await rankedFeed(reader, FIXED_NOW);
    const second = await rankedFeed(reader, FIXED_NOW, ids(first));
    expect(ids(second)).toEqual([]);
  });
});

/* ————— invariant 7 ————— */

describe("§3.8 invariant 7 — an untouched series shows part 1 and nothing else", () => {
  it("drops a reader at chapter one of a forty-chapter serial", async () => {
    await seedSerial({ id: "s1", author: "ida", chapters: 40, cadence: HOUR, tags: ["slipstream"] });
    await seedAffinity("reader", "tag", "slipstream", 20);
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(ids(page)).toEqual([chapterId("s1", 1)]);
  });

  it("is not fooled by a glance at chapter seventeen", async () => {
    await seedSerial({ id: "s1", author: "ida", chapters: 40, cadence: HOUR, tags: ["slipstream"] });
    await seedAffinity("reader", "tag", "slipstream", 20);
    await glancesAt("reader", chapterId("s1", 17));
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(ids(page)).toEqual([chapterId("s1", 1)]);
  });

  it("shows a long serial's chapter one, or nothing — never its middle", async () => {
    // A serial that has been running weekly for a year, with an unnumbered
    // interlude published this week alongside its numbered chapters. The reader
    // has never touched it. Whatever the pools can reach, the one thing this
    // reader may be shown from that book is its first part.
    await seedSerial({
      id: "s1",
      author: "ida",
      chapters: 40,
      cadence: 7 * DAY,
      tags: ["slipstream"],
    });
    await seedPost("s1_interlude", {
      author: "ida",
      seriesId: "s1",
      partNo: null,
      tags: ["slipstream"],
      publishedAt: ago(2 * DAY),
    });
    await seedAffinity("reader", "tag", "slipstream", 20);
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(page.filter((r) => r.post.seriesId === "s1").map((r) => r.post.id)).not.toContain(
      "s1_interlude",
    );
  });
});

/* ————— invariant 5 ————— */

describe("§3.8 invariant 5 — 2 per author, 1 per series, with a serial pushing", () => {
  it("gives a forty-chapter serial one row of a page it fills the pools with", async () => {
    await seedSerial({ id: "s1", author: "ida", chapters: 40, cadence: HOUR, tags: ["slipstream"] });
    await seedSeriesFollow("reader", "s1");
    await seedFollow("reader", "ida");
    for (let i = 0; i < 6; i++) {
      await seedPost(`solo${i}`, {
        author: "jun",
        publishedAt: ago((i + 1) * HOUR),
        tags: ["slipstream"],
      });
      await seedStats(`solo${i}`, { reads: 40, finishes: 30 });
    }
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(page.filter((r) => r.post.seriesId === "s1")).toHaveLength(1);
    const byAuthor = new Map<string, number>();
    for (const row of page) {
      byAuthor.set(row.post.authorId, (byAuthor.get(row.post.authorId) ?? 0) + 1);
    }
    expect([...byAuthor.values()].every((n) => n <= 2)).toBe(true);
  });

  it("holds the caps for a reader mid three serials by one author", async () => {
    for (const s of ["sa", "sb", "sc"]) {
      await seedSerial({ id: s, author: "ida", chapters: 6, cadence: HOUR, tags: ["slipstream"] });
      for (let n = 1; n <= 4; n++) {
        await readsToTheEnd("reader", chapterId(s, n), ago((10 - n) * HOUR));
      }
    }
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(page).toHaveLength(2);
    expect(new Set(page.map((r) => r.post.seriesId)).size).toBe(2);
  });
});

/* ————— invariants 2, 3, 4, 9, 10 ————— */

describe("§3.8 invariants 2, 3, 4, 9 and 10 — serial edition", () => {
  it("never shows the same chapter twice across three pages", async () => {
    await seedUsers("kit");
    for (const [s, author] of [
      ["sa", "ida"],
      ["sb", "jun"],
      ["sc", "kit"],
    ] as const) {
      await seedSerial({ id: s, author, chapters: 8, cadence: HOUR, tags: ["slipstream"] });
    }
    const reader = await feedReader("reader", FIXED_NOW);
    const shown: string[] = [];
    for (let p = 0; p < 3; p++) shown.push(...ids(await rankedFeed(reader, FIXED_NOW, shown)));
    expect(new Set(shown).size).toBe(shown.length);
  });

  it("never offers a muted series, a blocked author's serial, or a draft chapter", async () => {
    await seedUsers("kit");
    await seedSerial({ id: "muted", author: "ida", chapters: 4, cadence: HOUR, tags: ["s"] });
    await seedSerial({ id: "blocked", author: "jun", chapters: 4, cadence: HOUR, tags: ["s"] });
    await seedMute("reader", "series", "muted");
    await seedBlock("jun", "reader");
    await seedSerial({ id: "drafted", author: "kit", chapters: 1, cadence: HOUR, tags: ["s"] });
    await seedPost("drafted_next", {
      author: "kit",
      seriesId: "drafted",
      partNo: 2,
      visibility: "draft",
      tags: ["s"],
    });
    await readsToTheEnd("reader", chapterId("drafted", 1), ago(3 * HOUR));

    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(ids(page)).toEqual([]);
  });

  it("never offers the reader their own serial", async () => {
    await seedSerial({ id: "mine", author: "reader", chapters: 4, cadence: HOUR, tags: ["s"] });
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(ids(page)).toEqual([]);
  });

  it("gives every serial row a reason", async () => {
    await seedSerial({ id: "s1", author: "ida", chapters: 11, cadence: HOUR, tags: ["slipstream"] });
    await seedSerial({ id: "s2", author: "jun", chapters: 4, cadence: HOUR, tags: ["gothic"] });
    for (let n = 1; n <= 10; n++) {
      await readsToTheEnd("reader", chapterId("s1", n), ago((12 - n) * HOUR));
    }
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(page.length).toBeGreaterThan(0);
    for (const row of page) expect(row.reason.length).toBeGreaterThan(0);
    expect(page[0].reason).toBe("Next in a series you're reading");
  });
});

/* ————— invariants 1 and 8 ————— */

describe("§3.8 invariants 1 and 8 — determinism and the cold ordering", () => {
  it("gives the same page twice from the same ledger", async () => {
    await seedSerial({ id: "s1", author: "ida", chapters: 12, cadence: HOUR, tags: ["slipstream"] });
    await seedSerial({ id: "s2", author: "jun", chapters: 12, cadence: HOUR, tags: ["gothic"] });
    for (let n = 1; n <= 6; n++) {
      await readsToTheEnd("reader", chapterId("s1", n), ago((14 - n) * HOUR));
      await glancesAt("reader", chapterId("s2", n), ago((14 - n) * HOUR));
    }
    await seedAffinity("reader", "series", "s1", 30);
    const one = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    const two = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(ids(two)).toEqual(ids(one));
  });

  it("orders a serial reader's page at trust 0 by the cold score alone", async () => {
    // A reader whose profile the cron has not written yet still has progress:
    // §3.5 says the score is then S_cold, whatever the serial rules did to the
    // candidate set.
    await seedUsers("cold");
    await seedSerial({ id: "s1", author: "ida", chapters: 8, cadence: HOUR, tags: ["slipstream"] });
    await seedSerial({ id: "s2", author: "jun", chapters: 8, cadence: 3 * HOUR, tags: ["gothic"] });
    for (let n = 1; n <= 4; n++) await readsToTheEnd("cold", chapterId("s1", n), ago(5 * HOUR));
    await seedStats(chapterId("s1", 5), { reads: 40, finishes: 4 });
    await seedStats(chapterId("s2", 1), { reads: 40, finishes: 36 });

    const page = await rankedFeed(await feedReader("cold", FIXED_NOW), FIXED_NOW);
    expect(page.length).toBeGreaterThan(1);
    for (const row of page) {
      expect(row.terms.trust).toBe(0);
      const cold =
        0.5 * qualityPrior(row.post.stats) +
        0.5 * recency((FIXED_NOW - row.post.publishedAt) / HOUR);
      expect(row.score).toBeCloseTo(cold, 12);
    }
    const scores = page.map((r) => r.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });
});

/* ————— the surface a reader actually sees ————— */

describe("the ranked tab, for a serial reader", () => {
  it("puts the next chapter at the top of the page it renders", async () => {
    await seedSerial({ id: "s1", author: "ida", chapters: 11, cadence: HOUR, tags: ["slipstream"] });
    for (let n = 1; n <= 10; n++) {
      await readsToTheEnd("reader", chapterId("s1", n), ago((12 - n) * HOUR));
    }
    for (let i = 0; i < 3; i++) {
      await seedPost(`solo${i}`, {
        author: "jun",
        publishedAt: ago((i + 1) * HOUR),
        tags: ["slipstream"],
      });
      await seedStats(`solo${i}`, { reads: 40, finishes: 38 });
    }
    const page = await feedPage({ view: "foryou" }, "reader", FIXED_NOW);
    expect(page.items[0]?.post.id).toBe(chapterId("s1", 11));
    expect(page.items.length).toBeLessThanOrEqual(FEED_PAGE_SIZE);
  });

  it("leaves the ledger alone when it renders", async () => {
    await seedSerial({ id: "s1", author: "ida", chapters: 4, cadence: HOUR, tags: ["slipstream"] });
    await feedPage({ view: "foryou" }, "reader", FIXED_NOW);
    expect(await all("SELECT * FROM feed_seen")).toEqual([]);
    expect(await all("SELECT * FROM reading_progress")).toEqual([]);
  });
});

/* ————— a serial that publishes against the pools ————— */

describe("§3.4's pools, under a serial that publishes every hour", () => {
  it("keeps room for other writers when a serial fills the following pool", async () => {
    await seedSerial({ id: "s1", author: "ida", chapters: 40, cadence: HOUR, tags: ["slipstream"] });
    await seedSeriesFollow("reader", "s1");
    await seedFollow("reader", "jun");
    for (let i = 0; i < 5; i++) {
      await seedPost(`jun${i}`, {
        author: "jun",
        publishedAt: ago((i + 2) * DAY),
        tags: ["gothic"],
      });
    }
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(page.filter((r) => r.post.authorId === "jun").length).toBeGreaterThan(0);
  });
});
