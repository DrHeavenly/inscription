import { beforeEach, describe, expect, it } from "vitest";
import { all } from "@/lib/db";
import { feedReader, rankedFeed } from "@/lib/candidates";
import { withTestDb } from "../helpers/db";
import {
  DAY,
  FIXED_NOW as NOW,
  HOUR,
  ago,
  chapterId,
  glancesAt,
  pinClock,
  readsPartOfAndLeaves,
  readsToTheEnd,
  seedReaderProfile,
  seedSerial,
  seedUser,
} from "../fixtures/ledger";

/**
 * §3.8's invariants against the pathological shapes §3.4 does not describe.
 *
 * `test/unit/rank.test.ts` proves the arithmetic and `test/integration/
 * candidates.test.ts` proves the pools; this file is the adversarial half —
 * the ledger states a feed is asked to survive rather than the ones it was
 * designed against.
 */

withTestDb();

beforeEach(async () => {
  pinClock();
  await seedUser("ida");
});

/**
 * Two readers with the same history, recorded in the two orders the write path
 * can record it in.
 *
 * Each finished part 1, is part-way through part 2 and left it unfinished, and
 * a moment later glanced at part 7. §3.1's table calls the first sitting a
 * `partial` and the second a `glance`, and both `reading_progress` rows carry
 * the same `updated_at` — which is what happens when two Server Actions land in
 * the same millisecond, from two tabs or from a heartbeat racing an unmount.
 * The rows are identical in every column that means anything; the readers
 * differ only in which of the two `INSERT`s the runtime got to first.
 */
async function readerMidPartTwo(userId: string, order: "partial-first" | "glance-first") {
  await seedUser(userId);
  await seedReaderProfile(userId, { signalMass: 40 });
  await readsToTheEnd(userId, chapterId("s1", 1), ago(5 * DAY));
  const partial = () => readsPartOfAndLeaves(userId, chapterId("s1", 2), ago(HOUR));
  const glance = () => glancesAt(userId, chapterId("s1", 7), ago(HOUR));
  if (order === "partial-first") {
    await partial();
    await glance();
  } else {
    await glance();
    await partial();
  }
}

describe("§3.8 invariant 1 — a serial's ledger with two sittings in one millisecond", () => {
  it("gives two readers with identical histories the same page", async () => {
    await seedSerial({ id: "s1", author: "ida", chapters: 9, cadence: DAY });
    await readerMidPartTwo("first", "partial-first");
    await readerMidPartTwo("second", "glance-first");

    // The premise: the two ledgers are the same ledger. Nothing below is about
    // one reader having done something the other did not.
    const ledgerOf = async (userId: string) =>
      (
        await all<{ post_id: string; depth: number; dwell_ms: number; finished: number; updated_at: number }>(
          `SELECT post_id, depth, dwell_ms, finished, updated_at
             FROM reading_progress WHERE user_id = ? ORDER BY post_id`,
          userId,
        )
      ).map((r) => [r.post_id, r.depth, r.dwell_ms, r.finished, r.updated_at]);
    expect(await ledgerOf("second")).toEqual(await ledgerOf("first"));

    const page = async (userId: string) =>
      (await rankedFeed(await feedReader(userId, NOW), NOW)).map((r) => r.post.id);

    // §3.4 owes both of them the same answer, and by its own serial rule that
    // answer is nothing: a reader mid-part belongs in /library's "Continue
    // reading", not in discovery. One of them gets that. The other is offered
    // the chapter they are in the middle of, under §3.7's "Next in a series
    // you're reading" line, because `seriesProgress()` sorts the unfinished
    // rows by `updated_at` alone and takes the last — and with the two stamps
    // equal, "the last" is whichever row SQLite happens to return second.
    expect(await page("second")).toEqual(await page("first"));
  });
});
