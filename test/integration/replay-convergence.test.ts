import { beforeEach, describe, expect, it } from "vitest";
import { AFFINITY_HALF_LIFE_DAYS, DAY_MS, affinityDecay } from "@/lib/rank";
import { SIGNAL_WEIGHTS, closedBucketBoundary, rebuildReader, recomputeReaders } from "@/lib/affinity";
import { readerTaste } from "@/lib/candidates";
import { all, now } from "@/lib/db";
import {
  DAY,
  FIXED_NOW,
  HOUR,
  pinClock,
  readsToTheEnd,
  seedPost,
  seedUser,
  seedUsers,
} from "../fixtures/ledger";
import { withTestDb } from "../helpers/db";

/**
 * §3.8's replay harness: a month of synthetic events, replayed a day at a time
 * against an advancing clock, asserting that the profile *converges* — the top
 * tag after the replay is the tag the synthetic reader was generated to prefer.
 *
 * **Why a replay and not a seeded profile.** Every other feed test states an
 * `affinity` row and asks what the ranker does with it. That proves §3.4 and
 * proves nothing about §3.3, whose whole claim is that a month of ordinary
 * reading *produces* a profile that looks like the reader. The only way to check
 * that claim is to generate a reader with a known preference, let them read, and
 * ask the profile who they are.
 *
 * **Why three readers.** One reader converging is a coincidence. Three readers
 * over the *same* corpus, differing only in what they chose to read, converging
 * to three different answers, is a property. The corpus is deliberately shared
 * and its authors are rotated across the tags, so nothing about a tag's
 * popularity or its writer can produce the answer — only the reading can.
 *
 * **Why the decay genuinely participates.** Each reader begins the month by
 * bingeing a *decoy* tag — three pieces a day for eleven days — and then reads
 * their preferred tag once a day for all thirty. Count the sittings and the
 * decoy wins: thirty-three against thirty, which is 148.5 of §3.1's weight
 * against 135. **A profile that merely counted would name the wrong tag.** The
 * preferred tag wins only because the binge is old and the reading is recent,
 * which is the whole of what §3.3's 21-day half-life claims to do. So the clock
 * is advanced with `__setNow()` across the month and the sweep is run against
 * it, and convergence here is a result the curve produces rather than one the
 * fixture arranged.
 *
 * The sweep under test is the real one — `recomputeReaders()`, the cron's own
 * entry point — driven at the clock rather than at a passed-in instant, so the
 * incremental watermark, the closed-hour boundary and the carry-forward are all
 * exercised exactly as `/api/cron/affinity` exercises them.
 */

withTestDb();

const TAGS = ["slipstream", "westerns", "hauntings"] as const;
type Tag = (typeof TAGS)[number];

const AUTHORS = ["nell", "ida", "jun"] as const;

const REPLAY_DAYS = 30;

/**
 * How long the decoy binge lasts, and how many pieces a day it eats.
 *
 * Chosen so that `DECOY_DAYS · DECOY_PER_DAY > REPLAY_DAYS` — the reader really
 * does read more of the decoy than of the thing they prefer, in sittings and in
 * §3.1's weight. That inequality is what makes the convergence below a claim
 * about the half-life instead of a claim about arithmetic mean.
 */
const DECOY_DAYS = 11;
const DECOY_PER_DAY = 3;

/** The slot letters a day of publishing needs: one ordinarily, one per piece of
    the binge on the days the binge runs. */
const SLOTS = Array.from({ length: DECOY_PER_DAY }, (_, i) => String.fromCharCode(97 + i));

/**
 * Three readers over one corpus. Each prefers one tag and binges the next one
 * cyclically, so every tag is somebody's answer and somebody else's decoy — a
 * tag that always won or always lost could not tell the two apart.
 */
const READERS = [
  { userId: "reader_slip", prefers: "slipstream", decoy: "westerns" },
  { userId: "reader_west", prefers: "westerns", decoy: "hauntings" },
  { userId: "reader_haunt", prefers: "hauntings", decoy: "slipstream" },
] as const;

/** Day `d` of the replay, ending the month just before the fixed clock. */
function dayAt(d: number): number {
  return FIXED_NOW - (REPLAY_DAYS + 1 - d) * DAY;
}

/** The instant the sweep runs on day `d`: late enough that the sittings' hour
    buckets have closed, which is the only thing `recomputeReader()` waits for. */
function sweepAt(d: number): number {
  return dayAt(d) + (DECOY_PER_DAY + 2) * HOUR;
}

function postId(tag: Tag, day: number, slot: string): string {
  return `${tag}_${String(day).padStart(2, "0")}${slot}`;
}

/**
 * A month of publishing: one piece per tag per day, and as many more as the
 * binge needs on the days it runs.
 *
 * The author rotates with the day and the slot, so no tag is any author's beat.
 * That matters because `recomputeReader()` folds one sitting into four
 * dimensions at once — a tag written only by one person would make the tag
 * dimension a restatement of the author dimension, and convergence "on tags"
 * would be unfalsifiable.
 */
async function publishMonth(): Promise<void> {
  await seedUsers(...AUTHORS);
  for (let d = 1; d <= REPLAY_DAYS; d++) {
    for (const [ti, tag] of TAGS.entries()) {
      const slots = d <= DECOY_DAYS ? SLOTS : SLOTS.slice(0, 1);
      for (const [si, slot] of slots.entries()) {
        await seedPost(postId(tag, d, slot), {
          author: AUTHORS[(d + ti + si) % AUTHORS.length],
          tags: [tag],
          publishedAt: dayAt(d) - HOUR,
        });
      }
    }
  }
}

type Snapshot = { userId: string; topTag: string | null; byTag: Map<string, number> };

async function snapshot(userId: string): Promise<Snapshot> {
  const taste = await readerTaste(userId);
  const rows = await all<{ key: string; score: number }>(
    "SELECT key, score FROM affinity WHERE user_id = ? AND dimension = 'tag'",
    userId,
  );
  return {
    userId,
    topTag: taste.tags[0]?.key ?? null,
    byTag: new Map(rows.map((r) => [r.key, r.score])),
  };
}

/** The first day with no binge on it, which is where the profile is at its most
    wrong about the reader: every decoy sitting is in and none of it is old yet. */
const PEAK_DAY = DECOY_DAYS + 1;

/** Exactly how far the clock moves between the two snapshots. The sweep
    boundaries are hour-floored and the days are whole, so this is exact rather
    than approximate — which is what lets the decay be asserted as a number. */
const SNAPSHOT_GAP_DAYS = REPLAY_DAYS - PEAK_DAY;

type Replay = {
  /** After the sweep on `PEAK_DAY`, while the binge is still winning. */
  peak: Snapshot[];
  /** After the sweep on the last day of the month. */
  endOfMonth: Snapshot[];
  /** Every sitting written, so the closed form can be recomputed from the same
      facts the sweep folded in. */
  sittings: { userId: string; tag: string; at: number }[];
  finalBoundary: number;
};

/**
 * The month, replayed. The clock moves with `__setNow()` — through `pinClock()`
 * — and the sweep reads it with `now()`, so nothing here passes an instant the
 * production path would not have had.
 */
async function replayMonth(): Promise<Replay> {
  await publishMonth();
  for (const reader of READERS) await seedUser(reader.userId);

  const sittings: Replay["sittings"] = [];
  let peak: Snapshot[] = [];

  for (let d = 1; d <= REPLAY_DAYS; d++) {
    for (const reader of READERS) {
      // One piece of what they love, every day of the month.
      pinClock(dayAt(d));
      const kind = await readsToTheEnd(reader.userId, postId(reader.prefers, d, SLOTS[0]), dayAt(d));
      // §4.5 is the arbiter, so the weight this replay is folding in is asserted
      // rather than assumed: `closedForm()` below reads one entry of §3.1's
      // table, and a sitting that classified as something else would make it a
      // sum of the wrong number that still agreed with itself.
      expect(kind).toBe("deep_read");
      sittings.push({ userId: reader.userId, tag: reader.prefers, at: dayAt(d) });

      // And, for the first eleven days, three times as much of something else.
      // Each sitting is an hour on from the last: 0002's unique index buckets
      // `reading_events` by the hour, so a binge written inside one instant
      // would collapse into rows no reader could have produced.
      if (d <= DECOY_DAYS) {
        for (let k = 0; k < DECOY_PER_DAY; k++) {
          const at = dayAt(d) + (k + 1) * HOUR;
          pinClock(at);
          await readsToTheEnd(reader.userId, postId(reader.decoy, d, SLOTS[k]), at);
          sittings.push({ userId: reader.userId, tag: reader.decoy, at });
        }
      }
    }

    // The cron, at the clock the day has reached.
    pinClock(sweepAt(d));
    const sweep = await recomputeReaders(now());
    expect(sweep.failed).toBe(0);
    expect(sweep.readers).toBe(READERS.length);

    if (d === PEAK_DAY) peak = await Promise.all(READERS.map((r) => snapshot(r.userId)));
  }

  return {
    peak,
    endOfMonth: await Promise.all(READERS.map((r) => snapshot(r.userId))),
    sittings,
    finalBoundary: closedBucketBoundary(sweepAt(REPLAY_DAYS)),
  };
}

/** §3.3's sum, written out once so the harness can check the incremental
    arithmetic against the formula rather than against itself. */
function closedForm(sittings: Replay["sittings"], userId: string, tag: string, boundary: number) {
  return sittings
    .filter((s) => s.userId === userId && s.tag === tag)
    .reduce(
      (sum, s) => sum + SIGNAL_WEIGHTS.deep_read * affinityDecay((boundary - s.at) / DAY_MS),
      0,
    );
}

beforeEach(() => {
  pinClock();
});

describe("§3.3's profile, replayed over a month of synthetic events", () => {
  it("converges: each reader's top tag is the tag they were generated to prefer", async () => {
    const replay = await replayMonth();

    for (const snap of replay.endOfMonth) {
      const reader = READERS.find((r) => r.userId === snap.userId)!;
      expect(snap.topTag).toBe(reader.prefers);

      // The reader read *more* of the decoy than of the thing they prefer, and
      // the profile still names the preference. Asserted from the ledger this
      // replay actually wrote rather than from the constants above, so a fixture
      // edited into a shape where counting would have worked fails here rather
      // than passing quietly.
      const count = (tag: string) =>
        replay.sittings.filter((s) => s.userId === snap.userId && s.tag === tag).length;
      expect(count(reader.decoy)).toBeGreaterThan(count(reader.prefers));

      // Clear of it, not merely ahead: a margin the next sitting cannot undo.
      const preferred = snap.byTag.get(reader.prefers) ?? 0;
      const decoy = snap.byTag.get(reader.decoy) ?? 0;
      expect(preferred).toBeGreaterThan(1.2 * decoy);

      // Every tag the reader touched has a row, so the answer is a comparison
      // rather than an absence: the third tag was never read and never gets one.
      expect(snap.byTag.has(reader.decoy)).toBe(true);
      const untouched = TAGS.find((t) => t !== reader.prefers && t !== reader.decoy)!;
      expect(snap.byTag.has(untouched)).toBe(false);
    }

    // Three readers, three different answers, one corpus.
    expect(replay.endOfMonth.map((s) => s.topTag)).toEqual(READERS.map((r) => r.prefers));
  });

  it("gets there by decaying, not by counting: the decoy leads at its peak and loses by day 30", async () => {
    const replay = await replayMonth();

    for (const peak of replay.peak) {
      const reader = READERS.find((r) => r.userId === peak.userId)!;
      // Day twelve: thirty-three decoy sittings against twelve, none of them
      // more than eleven days old. The profile is honestly wrong about this
      // reader here, and the half-life is the only thing that puts it right.
      expect(peak.topTag).toBe(reader.decoy);
    }

    for (const [i, end] of replay.endOfMonth.entries()) {
      const reader = READERS.find((r) => r.userId === end.userId)!;
      expect(end.topTag).toBe(reader.prefers);

      // The decoy earned nothing after day eleven, so the whole difference
      // between the two snapshots of its score is the curve — and because both
      // sweeps land on an hour boundary a whole number of days apart, it is the
      // curve evaluated at exactly `SNAPSHOT_GAP_DAYS`. This is §3.3's
      // half-life read straight off the stored profile: at `H = ∞` the ratio
      // would be 1, and at 24 hours it would be 2⁻¹⁸.
      const before = replay.peak[i].byTag.get(reader.decoy) ?? 0;
      const after = end.byTag.get(reader.decoy) ?? 0;
      expect(after / before).toBeCloseTo(affinityDecay(SNAPSHOT_GAP_DAYS), 12);
    }
  });

  it("folds the month in at exactly §3.3's decayed sum, one incremental day at a time", async () => {
    const replay = await replayMonth();

    for (const snap of replay.endOfMonth) {
      const reader = READERS.find((r) => r.userId === snap.userId)!;
      for (const tag of [reader.prefers, reader.decoy]) {
        const expected = closedForm(replay.sittings, snap.userId, tag, replay.finalBoundary);
        const actual = snap.byTag.get(tag) ?? 0;
        // Thirty incremental carry-forwards against one closed-form sum. They
        // agree because the decay is exponential and therefore multiplicative,
        // which is the property §3.6's incremental recompute is built on; the
        // tolerance is float accumulation over thirty steps and nothing else.
        expect(Math.abs(actual - expected) / expected).toBeLessThan(1e-9);
      }
    }

    // A half-life that had drifted would still satisfy the comparison above,
    // because both sides read the same constant. This is the constant itself.
    expect(AFFINITY_HALF_LIFE_DAYS).toBe(21);
  });

  it("agrees with a profile rebuilt from the whole ledger at once", async () => {
    const replay = await replayMonth();

    for (const reader of READERS) {
      const incremental = replay.endOfMonth.find((s) => s.userId === reader.userId)!;
      // §3.6's mitigation (b) is only sound if the incremental path is the same
      // arithmetic as the full one. `rebuildReader()` throws the stored profile
      // away and folds the whole ledger in one window, at the same instant.
      await rebuildReader(reader.userId, sweepAt(REPLAY_DAYS));
      const rebuilt = await snapshot(reader.userId);
      expect(rebuilt.topTag).toBe(reader.prefers);
      for (const [tag, score] of incremental.byTag) {
        expect(Math.abs((rebuilt.byTag.get(tag) ?? 0) - score) / score).toBeLessThan(1e-9);
      }
    }
  });
});
