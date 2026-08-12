import { beforeEach, describe, expect, it } from "vitest";
import { candidatesFor, feedReader, rankedFeed } from "@/lib/candidates";
import { withTestDb } from "../helpers/db";
import {
  DAY,
  FIXED_NOW,
  HOUR,
  ago,
  bingesThrough,
  chapterId,
  pinClock,
  readsPartOfAndLeaves,
  readsToTheEnd,
  seedAffinity,
  seedFollow,
  seedInterlude,
  seedMute,
  seedPost,
  seedReaderProfile,
  seedSerial,
  seedSeriesFollow,
  seedStats,
  seedUsers,
  tagPost,
} from "../fixtures/ledger";

/**
 * §3.8's invariants asked of the shapes a real serial takes: a reader who
 * abandoned one chapter and read on, a reader behind on a book that publishes
 * weekly, a serial with a part that carries no number, and a page asked for
 * twice in one sitting.
 *
 * `serial-ledger.test.ts` asks the same invariants of tidy serials — a complete
 * run of numbered chapters, all published inside the pool windows, read in
 * order. These are the same rules under the ledgers readers actually leave.
 */

withTestDb();

const ids = (page: { post: { id: string } }[]) => page.map((r) => r.post.id);
const fromSeries = (page: { post: { id: string; seriesId: string | null } }[], seriesId: string) =>
  page.filter((r) => r.post.seriesId === seriesId).map((r) => r.post.id);

/** The taste the cron would have folded out of a serial reader's sittings. */
async function knowsTheSerial(userId: string, seriesId: string, author: string, tag: string) {
  await seedAffinity(userId, "tag", tag, 20);
  await seedAffinity(userId, "author", author, 20);
  await seedAffinity(userId, "series", seriesId, 20);
}

beforeEach(async () => {
  pinClock();
  await seedUsers("reader", "ida", "jun");
  await seedReaderProfile("reader", { signalMass: 40, reads30d: 20, finishRate: 0.8 });
});

/* ————— invariant 6 ————— */

describe("§3.8 invariant 6 — the reader mid-serial", () => {
  it("still owes part n+1 to a reader who abandoned one chapter and read on", async () => {
    // Chapter 7 bored them, so they skipped it and kept going to chapter 20.
    // Their frontier is 20; what they want next is 21. The abandoned chapter is
    // *behind* the frontier and is not the part they are in the middle of.
    await seedSerial({ id: "s1", author: "ida", chapters: 40, cadence: HOUR, tags: ["slipstream"] });
    await knowsTheSerial("reader", "s1", "ida", "slipstream");
    for (let n = 1; n <= 6; n++) {
      await readsToTheEnd("reader", chapterId("s1", n), ago((30 - n) * HOUR));
    }
    await readsPartOfAndLeaves("reader", chapterId("s1", 7), ago(23 * HOUR));
    for (let n = 8; n <= 20; n++) {
      await readsToTheEnd("reader", chapterId("s1", n), ago((30 - n) * HOUR));
    }

    const reader = await feedReader("reader", FIXED_NOW);
    expect(reader.profile.series.get("s1")?.lastFinishedPart).toBe(20);
    const candidates = await candidatesFor(reader, FIXED_NOW);
    expect(candidates.map((c) => c.id)).toContain(chapterId("s1", 21));

    expect(fromSeries(await rankedFeed(reader, FIXED_NOW), "s1")).toEqual([chapterId("s1", 21)]);
  });

  it("does not lose the serial for good over a chapter abandoned twenty back", async () => {
    // The abandonment is not a state the reader can leave: `reading_progress`
    // keeps the unfinished row for chapter 7 forever, so reading on cannot undo
    // it. A reader who is now thirteen chapters past it is still owed the next
    // one.
    await seedSerial({ id: "s1", author: "ida", chapters: 40, cadence: HOUR, tags: ["slipstream"] });
    await knowsTheSerial("reader", "s1", "ida", "slipstream");
    await readsPartOfAndLeaves("reader", chapterId("s1", 7), ago(30 * HOUR));
    for (let n = 8; n <= 30; n++) {
      await readsToTheEnd("reader", chapterId("s1", n), ago((32 - n) * HOUR));
    }
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(fromSeries(page, "s1")).toEqual([chapterId("s1", 31)]);
  });

  it("can reach the next chapter of a serial that publishes weekly", async () => {
    // Twelve chapters at a chapter a week, found late and binged to chapter 5
    // this evening. Chapter 6 went up six weeks ago — older than every window in
    // §3.4's pool table — and being behind on a slow serial is the ordinary
    // condition of a serial reader, not an edge case.
    await seedSerial({
      id: "s1",
      author: "ida",
      chapters: 12,
      cadence: 7 * DAY,
      tags: ["slipstream"],
    });
    await knowsTheSerial("reader", "s1", "ida", "slipstream");
    await seedSeriesFollow("reader", "s1");
    await seedFollow("reader", "ida");
    await bingesThrough("reader", "s1", 5);

    const reader = await feedReader("reader", FIXED_NOW);
    expect(reader.profile.series.get("s1")?.lastFinishedPart).toBe(5);
    const candidates = await candidatesFor(reader, FIXED_NOW);
    expect(candidates.map((c) => c.id)).toContain(chapterId("s1", 6));

    expect(fromSeries(await rankedFeed(reader, FIXED_NOW), "s1")).toEqual([chapterId("s1", 6)]);
  });

  it("never reaches past the next chapter when the next one is out of window", async () => {
    // The complement of the test above, and the half that holds: whatever the
    // pools can and cannot reach, no chapter beyond n+1 is ever offered.
    await seedSerial({
      id: "s1",
      author: "ida",
      chapters: 12,
      cadence: 7 * DAY,
      tags: ["slipstream"],
    });
    await knowsTheSerial("reader", "s1", "ida", "slipstream");
    await bingesThrough("reader", "s1", 5);
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    for (const id of fromSeries(page, "s1")) expect(id).toBe(chapterId("s1", 6));
  });
});

/* ————— invariant 7 ————— */

describe("§3.8 invariant 7 — an untouched serial owes part 1 and nothing else", () => {
  it("does not offer an interlude on the second page of one session", async () => {
    // Page one hands the reader chapter 1, which is right. Page two asks the
    // same question with chapter 1 suppressed as already shown — and a reader
    // who has still never touched this book must not be handed a piece from the
    // middle of it instead.
    await seedSerial({ id: "s1", author: "ida", chapters: 40, cadence: HOUR, tags: ["slipstream"] });
    await seedInterlude("s1", "ida", { tags: ["slipstream"] });
    await seedAffinity("reader", "tag", "slipstream", 20);

    const reader = await feedReader("reader", FIXED_NOW);
    const first = await rankedFeed(reader, FIXED_NOW);
    expect(fromSeries(first, "s1")).toEqual([chapterId("s1", 1)]);

    const second = await rankedFeed(reader, FIXED_NOW, ids(first));
    expect(fromSeries(second, "s1")).toEqual([]);
  });

  it("does not offer an interlude when a mute takes part 1 out of the set", async () => {
    // The same hole reached a second way, so a fix cannot be a special case
    // about paging. Chapter 1 also carries `prologue`, which this reader mutes;
    // that makes chapter 1 inadmissible, and the unnumbered part takes its
    // place. A mute is supposed to remove a piece, not promote a different one
    // from the middle of the same book.
    await seedSerial({ id: "s1", author: "ida", chapters: 40, cadence: HOUR, tags: ["slipstream"] });
    await tagPost(chapterId("s1", 1), "prologue");
    await seedMute("reader", "tag", "prologue");
    await seedInterlude("s1", "ida", { tags: ["slipstream"] });
    await seedAffinity("reader", "tag", "slipstream", 20);

    const reader = await feedReader("reader", FIXED_NOW);
    const page = await rankedFeed(reader, FIXED_NOW);
    expect(ids(page)).not.toContain(chapterId("s1", 1));
    expect(fromSeries(page, "s1")).toEqual([]);
  });
});

/* ————— invariant 5 ————— */

describe("§3.8 invariant 5 — three serials pushing at one page", () => {
  it("gives each serial one row and each author two, however hard they publish", async () => {
    for (const [id, author] of [
      ["sa", "ida"],
      ["sb", "ida"],
      ["sc", "jun"],
    ] as const) {
      await seedSerial({ id, author, chapters: 40, cadence: HOUR, tags: ["slipstream"] });
      await seedSeriesFollow("reader", id);
    }
    await seedFollow("reader", "ida");
    await seedFollow("reader", "jun");
    for (let i = 0; i < 6; i++) {
      await seedPost(`solo${i}`, { author: "jun", publishedAt: ago((i + 1) * HOUR), tags: ["s"] });
      await seedStats(`solo${i}`, { reads: 40, finishes: 34 });
    }
    await seedAffinity("reader", "tag", "slipstream", 20);

    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    const bySeries = new Map<string, number>();
    const byAuthor = new Map<string, number>();
    for (const row of page) {
      if (row.post.seriesId) {
        bySeries.set(row.post.seriesId, (bySeries.get(row.post.seriesId) ?? 0) + 1);
      }
      byAuthor.set(row.post.authorId, (byAuthor.get(row.post.authorId) ?? 0) + 1);
    }
    expect([...bySeries.values()].every((n) => n <= 1)).toBe(true);
    expect([...byAuthor.values()].every((n) => n <= 2)).toBe(true);
    for (const row of page) expect(row.reason.length).toBeGreaterThan(0);
  });
});
