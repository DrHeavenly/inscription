import { beforeEach, describe, expect, it } from "vitest";
import { feedReader, rankedFeed } from "@/lib/candidates";
import { platformFinishRate } from "@/lib/post-stats";
import { DEFAULT_RANK_CONFIG, qualityPrior, recency } from "@/lib/rank";
import {
  DAY,
  FIXED_NOW,
  HOUR,
  ago,
  brandNewReader,
  pinClock,
  seedPost,
  seedStats,
  seedUsers,
} from "../fixtures/ledger";
import { withTestDb } from "../helpers/db";

/**
 * §3.8's invariant 8, asked of the whole cold-start path rather than of
 * `rank()`'s arithmetic alone.
 *
 * `test/unit/rank.test.ts` proves that `rank()` at `trust = 0` orders by
 * `S_cold`. What it cannot prove is that the `S_cold` the reader actually gets
 * is the one §3.5 defines, because the term §3.5 makes *measured* — the platform
 * median finish rate that stands in for a piece under the ten-read grace —
 * arrives through `RankConfig`, and only the caller can supply it.
 */

withTestDb();

beforeEach(async () => {
  pinClock();
  await brandNewReader("reader");
  await seedUsers("ida", "jun", "kit", "nell");
});

/**
 * A platform whose readers finish what they start: the corpus below has a median
 * `post_stats.finish_rate` of 0.9. §3.5 is explicit that this is the number a
 * piece under the grace is scored on — "so a first post is not penalized for
 * being new" — and 0.5 is only the standing-in value for a platform that has not
 * measured itself yet.
 */
async function measuredCorpus() {
  for (const [id, author, finishes] of [
    ["bg_a", "ida", 18],
    ["bg_b", "jun", 18],
    ["bg_c", "kit", 19],
  ] as const) {
    await seedPost(id, { author, publishedAt: ago(10 * DAY) });
    await seedStats(id, { reads: 20, finishes });
  }
}

describe("§3.5 cold start — the grace a new piece is scored on", () => {
  it("invariant 8: trust 0 orders by the median §3.5 measures, not by 0.5", async () => {
    await measuredCorpus();
    // Two pieces published within the hour, so recency is identical and the cold
    // ordering is decided by `qualityPrior` alone.
    await seedPost("fresh_work", { author: "nell", publishedAt: ago(DAY) });
    await seedStats("fresh_work", { reads: 3, finishes: 3 });
    await seedPost("measured_work", { author: "ida", publishedAt: ago(DAY) });
    await seedStats("measured_work", { reads: 20, finishes: 14 });

    const median = await platformFinishRate();
    expect(median).toBeCloseTo(0.9, 12);

    const reader = await feedReader("reader", FIXED_NOW);
    const page = await rankedFeed(reader, FIXED_NOW);
    // §3.5's cold start, reached the way a reader with no history reaches it.
    expect(page[0].terms.trust).toBe(0);

    const ids = page.map((r) => r.post.id);
    // Both are a day old, so recency is common to them and S_cold turns on
    // `qualityPrior` alone: 0.6·0.90 for the piece under the grace against
    // 0.6·0.70 for the piece that has been measured. The grace exists so that a
    // first piece is not ranked below a measured one it would have beaten, and
    // the cold ordering §3.5 defines puts it first.
    expect(ids.indexOf("fresh_work")).toBeLessThan(ids.indexOf("measured_work"));

    const cfg = { ...DEFAULT_RANK_CONFIG, platformFinishRate: median };
    expect(page.find((r) => r.post.id === "fresh_work")?.score).toBeCloseTo(
      cfg.coldQuality *
        qualityPrior(
          { reactions: 0, comments: 0, reads: 3, finishes: 3, finishRate: 1 },
          cfg,
        ) +
        cfg.coldRecency * recency(DAY / HOUR, cfg),
      12,
    );
  });
});
