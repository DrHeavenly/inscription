import { beforeEach, describe, expect, it } from "vitest";
import { candidatesFor, feedReader, rankedFeed } from "@/lib/candidates";
import { postById, seriesNeighbours } from "@/lib/posts";
import { withTestDb } from "../helpers/db";
import {
  DAY,
  FIXED_NOW,
  HOUR,
  ago,
  chapterId,
  hence,
  pinClock,
  readsToTheEnd,
  seedAffinity,
  seedFollow,
  seedMute,
  seedPost,
  seedProlific,
  seedReaderProfile,
  seedSerial,
  seedSeriesFollow,
  seedStats,
  seedUser,
  seedUsers,
} from "../fixtures/ledger";

/**
 * §3.8's invariants asked of the shapes §3.4's tables do not describe: one
 * author with five hundred pieces, a reader with no `affinity` rows at all, a
 * piece with no words, a piece dated ahead of the clock, a serial whose part
 * numbers have a hole in them, and a reader who has muted everything they could
 * be shown.
 *
 * These are corpus shapes rather than reader behaviours, which is what makes
 * them worth a file of their own: `serial-ledger.test.ts` and
 * `serial-pressure.test.ts` vary what the reader did, and every fixture below
 * varies what the platform contains.
 */

withTestDb();

const ids = (page: { post: { id: string } }[]) => page.map((r) => r.post.id);
const fromSeries = (page: { post: { id: string; seriesId: string | null } }[], seriesId: string) =>
  page.filter((r) => r.post.seriesId === seriesId).map((r) => r.post.id);

beforeEach(async () => {
  pinClock();
  await seedUsers("reader", "ida", "jun");
  await seedReaderProfile("reader", { signalMass: 40, reads30d: 20, finishRate: 0.8 });
});

/* ————— a serial whose part numbers have a hole in them ————— */

/**
 * A reader who has finished part 1 of a serial whose part 2 is not a publicly
 * listed post — and who follows the author, so every later chapter is sitting
 * in the candidate set waiting to be ranked.
 */
async function midSerialWithAHoleAfterPartOne(holes: Parameters<typeof seedSerial>[0]["holes"]) {
  await seedSerial({ id: "s1", author: "ida", chapters: 6, cadence: DAY, tags: ["slipstream"], holes });
  await seedFollow("reader", "ida");
  await seedSeriesFollow("reader", "s1");
  await seedAffinity("reader", "tag", "slipstream", 20);
  await seedAffinity("reader", "series", "s1", 20);
  await readsToTheEnd("reader", chapterId("s1", 1), ago(2 * HOUR));
}

describe("§3.8 invariant 6 — a serial whose part numbers have a hole in them", () => {
  /**
   * `posts.part_no` is `MAX(part_no) + 1` over the whole series at publication
   * and is never rewritten, so a number is spent the moment it is taken.
   * `deletePost()` spends one and leaves no row; saving the next chapter as a
   * draft spends one and leaves an unpublished row; `updatePostSettings()` can
   * spend one on a chapter that is published unlisted. All three are ordinary
   * things an author does, and all three leave the *published* run of a serial
   * as 1, 3, 4, 5, 6.
   *
   * `serialGate()` asks for the part numbered exactly `lastFinishedPart + 1`.
   * Across a hole there is no such published part, and the gate's `continue`
   * then withholds every later chapter as well — so the serial leaves this
   * reader's discovery permanently. No new chapter revives it, because the next
   * chapter is numbered 7 and the gate will still be asking for 2.
   *
   * The platform's other definition of "the next chapter" — `seriesNeighbours()`,
   * which draws the link at the foot of every chapter page — reads the same
   * corpus as `part_no > ? ORDER BY part_no ASC LIMIT 1` and steps over the hole
   * correctly. The two disagree, and the feed holds the losing half.
   */
  for (const [name, holes] of [
    ["deleted", { deleted: [2] }],
    ["still a draft", { drafted: [2] }],
    ["published unlisted", { unlisted: [2] }],
  ] as const) {
    it(`offers the next published chapter when part 2 is ${name}`, async () => {
      await midSerialWithAHoleAfterPartOne(holes);

      const reader = await feedReader("reader", FIXED_NOW);
      // The premise, so the failure below cannot be about the fetcher: the
      // profile agrees the reader is at chapter 1, and chapter 3 is in front of
      // the ranker.
      expect(reader.profile.series.get("s1")?.lastFinishedPart).toBe(1);
      const candidates = await candidatesFor(reader, FIXED_NOW);
      expect(candidates.map((c) => c.id)).toContain(chapterId("s1", 3));

      // And the reader standing on chapter 1 is already offered chapter 3 by
      // the chapter page, which steps over the hole.
      const one = await postById(chapterId("s1", 1));
      expect((await seriesNeighbours(one!)).next?.id).toBe(chapterId("s1", 3));

      expect(fromSeries(await rankedFeed(reader, FIXED_NOW), "s1")).toEqual([chapterId("s1", 3)]);
    });
  }

  it("never reaches past the next published chapter across the hole", async () => {
    // The half of the invariant that must keep holding whatever the fix is:
    // stepping over a hole is not licence to drop the reader at chapter 6.
    await midSerialWithAHoleAfterPartOne({ deleted: [2] });
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    for (const id of fromSeries(page, "s1")) expect(id).toBe(chapterId("s1", 3));
  });
});

/* ————— one author with five hundred pieces ————— */

describe("§3.8 invariants 1, 5 and 9 — one author with five hundred pieces", () => {
  /**
   * §3.4's quotas are filled before any of its caps are applied, so a single
   * writer publishing hourly can be the whole of all four pools. What the caps
   * then owe the reader is a page that is short rather than a page that is one
   * writer.
   */
  async function aFeedOneWriterOwns() {
    await seedProlific("ida", 500, { tags: ["slipstream"] });
    await seedFollow("reader", "ida");
    await seedAffinity("reader", "tag", "slipstream", 30);
    await seedAffinity("reader", "author", "ida", 30);
    for (let i = 0; i < 25; i++) {
      await seedUser(`other_${i}`);
      await seedPost(`o_${i}`, {
        author: `other_${i}`,
        tags: ["slipstream"],
        publishedAt: ago((i + 1) * HOUR),
      });
      await seedStats(`o_${i}`, { reads: 40, finishes: 30 });
    }
  }

  it("holds the two-per-author cap and gives every row a reason", async () => {
    await aFeedOneWriterOwns();
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    const byAuthor = new Map<string, number>();
    for (const row of page) {
      byAuthor.set(row.post.authorId, (byAuthor.get(row.post.authorId) ?? 0) + 1);
      expect(row.reason.length).toBeGreaterThan(0);
    }
    expect(byAuthor.get("ida")).toBeLessThanOrEqual(2);
    expect([...byAuthor.values()].every((n) => n <= 2)).toBe(true);
  }, 60_000);

  it("gives the same page twice from the same corpus", async () => {
    await aFeedOneWriterOwns();
    const first = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    const second = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(ids(second)).toEqual(ids(first));
  }, 60_000);
});

/* ————— a reader with no affinity rows at all ————— */

describe("§3.8 invariants 1 and 9 — a reader with no affinity rows", () => {
  /**
   * The `reader_profile` row above carries a `signal_mass` of 40, which is
   * §3.5's whole trust, and there are no `affinity` rows behind it to spend that
   * trust on. `normalizeProfile()` hands `affinityMatch()` four empty maps,
   * every personalized term is 0, and the diversity penalty is then the only
   * term left with a sign — so the scores this fixture produces are negative,
   * which is the case §3.7's reason line has to answer for without naming a
   * taste the reader does not have.
   */
  beforeEach(async () => {
    for (let i = 0; i < 8; i++) {
      await seedPost(`p_${i}`, {
        author: i % 2 ? "ida" : "jun",
        publishedAt: ago((i + 1) * DAY),
      });
      await seedStats(`p_${i}`, { reads: 20, finishes: 0 });
    }
  });

  it("gives every row a reason it can defend", async () => {
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(page.length).toBeGreaterThan(0);
    for (const row of page) {
      expect(row.reason.length).toBeGreaterThan(0);
      expect(row.terms.affinity).toBe(0);
      // Nothing about a reader whose taste is unmeasured may be reported as a
      // taste, so no row may claim a tag, an author, a series or a genre.
      expect(["fresh", "quality", "exploration", "following"]).toContain(row.reasonKind);
    }
  });

  it("is ordered the same way twice, negative scores and all", async () => {
    const reader = await feedReader("reader", FIXED_NOW);
    expect(ids(await rankedFeed(reader, FIXED_NOW))).toEqual(
      ids(await rankedFeed(reader, FIXED_NOW)),
    );
  });
});

/* ————— a piece with no words ————— */

describe("§3.8 invariants 6 and 7 — a serial whose chapters have no words", () => {
  /**
   * §4.5's arbiter calls a sitting on a wordless post a `glance`, whatever the
   * depth, because there is no expected reading time for a dwell floor to be a
   * fraction of. So a wordless chapter can never be finished, and a reader who
   * reaches the bottom of one is still a reader who has touched nothing.
   */
  it("keeps offering part 1 rather than dropping the reader into the middle", async () => {
    await seedSerial({ id: "s1", author: "ida", chapters: 5, cadence: DAY, words: 0 });
    await seedFollow("reader", "ida");
    await readsToTheEnd("reader", chapterId("s1", 1), ago(2 * HOUR));

    const reader = await feedReader("reader", FIXED_NOW);
    expect(reader.profile.series.get("s1")?.lastFinishedPart).toBeNull();
    expect(fromSeries(await rankedFeed(reader, FIXED_NOW), "s1")).toEqual([chapterId("s1", 1)]);
  });
});

/* ————— a piece dated ahead of the clock ————— */

describe("§3.8 invariants 1 and 9 — a piece dated ahead of the clock", () => {
  /**
   * Scheduled publishing does not exist, so a `published_at` in the future is
   * clock skew. §3.4 caps `recency` at 1 for exactly this reason: skew must not
   * buy a multiplier above what a piece published this instant gets.
   */
  beforeEach(async () => {
    await seedPost("skewed", { author: "ida", publishedAt: hence(400 * DAY) });
    await seedStats("skewed", { reads: 40, finishes: 36 });
    await seedPost("present", { author: "jun", publishedAt: ago(HOUR) });
    await seedStats("present", { reads: 40, finishes: 36 });
  });

  it("buys no more recency than a piece published this instant", async () => {
    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    const skewed = page.find((r) => r.post.id === "skewed");
    const present = page.find((r) => r.post.id === "present");
    expect(skewed?.terms.recency).toBe(1);
    expect(present!.terms.recency).toBeGreaterThan(0.98);
    for (const row of page) expect(row.reason.length).toBeGreaterThan(0);
  });

  it("orders the same way twice", async () => {
    const reader = await feedReader("reader", FIXED_NOW);
    expect(ids(await rankedFeed(reader, FIXED_NOW))).toEqual(
      ids(await rankedFeed(reader, FIXED_NOW)),
    );
  });
});

/* ————— a reader who has muted everything they could be shown ————— */

describe("§3.8 invariant 3 — a reader whose every candidate is muted", () => {
  it("hands back an empty page rather than one row that slipped the filter", async () => {
    for (let i = 0; i < 12; i++) {
      await seedPost(`m_${i}`, {
        author: i % 2 ? "ida" : "jun",
        tags: ["banned"],
        publishedAt: ago((i + 1) * HOUR),
      });
      await seedStats(`m_${i}`, { reads: 40, finishes: 34 });
    }
    await seedFollow("reader", "ida");
    await seedAffinity("reader", "tag", "banned", 20);
    await seedMute("reader", "tag", "banned");

    const reader = await feedReader("reader", FIXED_NOW);
    // The pools do not know about this reader's mutes — they are shared and
    // cached — so the filter under test really is the one in `rank()`.
    expect((await candidatesFor(reader, FIXED_NOW)).length).toBeGreaterThan(0);
    expect(await rankedFeed(reader, FIXED_NOW)).toEqual([]);
  });

  it("still refuses a muted author's serial the reader is mid-way through", async () => {
    await seedSerial({ id: "s1", author: "ida", chapters: 6, cadence: DAY });
    await seedFollow("reader", "ida");
    await seedSeriesFollow("reader", "s1");
    await readsToTheEnd("reader", chapterId("s1", 1), ago(2 * HOUR));
    await seedMute("reader", "author", "ida");

    const page = await rankedFeed(await feedReader("reader", FIXED_NOW), FIXED_NOW);
    expect(page).toEqual([]);
  });
});
