import { beforeEach, describe, expect, it } from "vitest";
import {
  AFFINITY_FLOOR,
  NEXT_PART_BONUS,
  SIGNAL_WEIGHTS,
  closedBucketBoundary,
  pendingReaders,
  pruneLedger,
  rebuildReader,
  recomputeReader,
  recomputeReaders,
  weightOf,
} from "@/lib/affinity";
import { all, one, run, uid, __setNow } from "@/lib/db";
import { DAY_MS, HOUR_MS, affinityDecay } from "@/lib/rank";
import { withTestDb } from "../helpers/db";

/**
 * §3.3's profile against a real ledger.
 *
 * Every instant here is derived from one hour-aligned base, because the whole
 * of §3.6's watermark rule is about hour buckets: an act inside the hour that
 * is still open is not final, and a test that placed its fixtures at "some
 * timestamp" could not tell a bucket rule from a rounding accident.
 */

withTestDb();

/** Hour-aligned, so `closedBucketBoundary(BASE) === BASE`. */
const BASE = 1_699_999_200_000;

/** Acts land an hour before the boundary the runs below process up to, since
    the range is half-open and an act at the boundary belongs to the next run. */
const ACT = BASE - HOUR_MS;

/** The decay every act at `ACT` has suffered by `BASE`, factored out of the
    expectations so they read as §3.1's weights rather than as arithmetic. */
const FRESH = affinityDecay(HOUR_MS / DAY_MS);

/** A quarter past the hour: a cron run inside the bucket that starts at BASE. */
const RUN = BASE + 15 * 60_000;

const user = (id: string) =>
  run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    id, id, "x", "", 1,
  );

const series = (id: string, authorId: string) =>
  run(
    "INSERT INTO series (id, author_id, title, description, created_at) VALUES (?,?,?,?,?)",
    id, authorId, `series ${id}`, "", 1,
  );

type PostOpts = {
  genre?: string;
  seriesId?: string | null;
  partNo?: number | null;
  words?: number;
  publishedAt?: number;
};

const post = (id: string, authorId: string, opts: PostOpts = {}) =>
  run(
    `INSERT INTO posts (id, author_id, series_id, part_no, title, body, note, genre,
                        visibility, comments_enabled, word_count, published_at, created_at, updated_at)
     VALUES (?,?,?,?,?,?,'',?, 'public',1,?,?,?,?)`,
    id,
    authorId,
    opts.seriesId ?? null,
    opts.partNo ?? null,
    `post ${id}`,
    "body",
    opts.genre ?? "",
    opts.words ?? 1_000,
    opts.publishedAt ?? 1,
    1,
    1,
  );

const tag = (postId: string, value: string) =>
  run("INSERT INTO post_tags (post_id, tag) VALUES (?,?)", postId, value);

const event = (userId: string, postId: string, kind: string, at: number, words = 1_000) =>
  run(
    `INSERT INTO reading_events (id, user_id, post_id, kind, depth, dwell_ms, word_count, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    uid(), userId, postId, kind, 1, 300_000, words, at,
  );

const finished = (userId: string, postId: string, at: number) =>
  run(
    `INSERT INTO reading_progress (user_id, post_id, depth, dwell_ms, finished, updated_at)
     VALUES (?,?,1,300000,1,?)`,
    userId, postId, at,
  );

async function scores(userId: string, dimension: string): Promise<Record<string, number>> {
  const rows = await all<{ key: string; score: number }>(
    "SELECT key, score FROM affinity WHERE user_id = ? AND dimension = ? ORDER BY key",
    userId,
    dimension,
  );
  return Object.fromEntries(rows.map((r) => [r.key, r.score]));
}

const profile = () =>
  one<{
    median_words: number;
    reads_30d: number;
    finish_rate: number;
    signal_mass: number;
    computed_at: number;
    last_processed_at: number;
  }>("SELECT * FROM reader_profile WHERE user_id = 'reader'");

beforeEach(async () => {
  __setNow(() => RUN);
  await user("reader");
});

describe("the 21-day decay", () => {
  it("halves a score every 21 days and quarters it in 42", async () => {
    for (const [author, days] of [
      ["fresh", 0],
      ["half", 21],
      ["quarter", 42],
    ] as const) {
      await user(author);
      await post(`p_${author}`, author);
      await event("reader", `p_${author}`, "deep_read", ACT - days * DAY_MS);
    }

    await recomputeReader("reader", RUN);
    const s = await scores("reader", "author");

    // The weight itself, and then the curve as a ratio — which is the half-life
    // stated in a way no implementation of the decay can quietly satisfy.
    expect(s.fresh).toBeCloseTo(SIGNAL_WEIGHTS.deep_read * FRESH, 9);
    expect(s.half / s.fresh).toBeCloseTo(0.5, 12);
    expect(s.quarter / s.fresh).toBeCloseTo(0.25, 12);
  });

  it("expresses every stored score at the same instant, which is the watermark", async () => {
    await user("a");
    await post("p1", "a");
    await event("reader", "p1", "read", ACT);
    await recomputeReader("reader", RUN);

    const rows = await all<{ updated_at: number }>("SELECT updated_at FROM affinity");
    expect(rows.every((r) => r.updated_at === BASE)).toBe(true);
    expect((await profile())?.last_processed_at).toBe(BASE);
    // `computed_at` answers a different question: when the row was written.
    expect((await profile())?.computed_at).toBe(RUN);
  });
});

describe("§3.1's weight table", () => {
  beforeEach(async () => {
    await user("author");
    await user("stranger");
    await series("s1", "author");
    await post("p_read", "author");
    await post("p_partial", "author");
    await post("p_glance", "author");
    await post("p_react", "author", { publishedAt: ACT });
    await post("p_comment", "author");
    await post("p_reply", "author");
    await post("p_bookmark", "author");
  });

  it("scores each signal at the weight §3.1 gives it", async () => {
    await event("reader", "p_read", "read", ACT);
    await event("reader", "p_partial", "partial", ACT);
    await event("reader", "p_glance", "glance", ACT);
    await run(
      "INSERT INTO reactions (post_id, user_id, kind) VALUES (?,?,?)",
      "p_react", "reader", "held",
    );
    await run(
      "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?,?,?,?,?,?)",
      "c1", "p_comment", "reader", null, "a remark", ACT,
    );
    await run(
      "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?,?,?,?,?,?)",
      "c_root", "p_reply", "stranger", null, "first", ACT,
    );
    await run(
      "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?,?,?,?,?,?)",
      "c2", "p_reply", "reader", "c_root", "an answer", ACT,
    );
    await run(
      "INSERT INTO bookmarks (user_id, post_id, created_at) VALUES (?,?,?)",
      "reader", "p_bookmark", ACT,
    );
    await run(
      "INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?,?,?)",
      "reader", "stranger", ACT,
    );
    await run(
      "INSERT INTO series_follows (user_id, series_id, created_at) VALUES (?,?,?)",
      "reader", "s1", ACT,
    );

    await recomputeReader("reader", RUN);

    const expected =
      SIGNAL_WEIGHTS.read +
      SIGNAL_WEIGHTS.partial +
      SIGNAL_WEIGHTS.reaction +
      SIGNAL_WEIGHTS.comment +
      SIGNAL_WEIGHTS.reply +
      SIGNAL_WEIGHTS.bookmark;
    const s = await scores("reader", "author");
    // Every one of those pieces is by the same writer, so the author dimension
    // is the sum — and the glance is absent from it.
    expect(s.author).toBeCloseTo(expected * FRESH, 9);
    expect(s.stranger).toBeCloseTo(SIGNAL_WEIGHTS.follow_author * FRESH, 9);

    // A series follow is the series dimension only, per §3.1, and the author of
    // that series earns nothing from it.
    expect(await scores("reader", "series")).toEqual({
      s1: expect.closeTo(SIGNAL_WEIGHTS.follow_series * FRESH, 9),
    });
  });

  it("records a glance and never scores it", async () => {
    await event("reader", "p_glance", "glance", ACT);
    await recomputeReader("reader", RUN);

    expect(await all("SELECT * FROM affinity")).toEqual([]);
    expect((await profile())?.signal_mass).toBe(0);
    expect(weightOf("glance")).toBe(0);
  });

  it("gives a kind it has never heard of no weight at all", async () => {
    await event("reader", "p_read", "telepathy", ACT);
    await recomputeReader("reader", RUN);
    expect(await all("SELECT * FROM affinity")).toEqual([]);
  });

  it("lets an explicit dismissal subtract", async () => {
    await event("reader", "p_read", "read", ACT);
    await event("reader", "p_partial", "dismiss", ACT);
    await recomputeReader("reader", RUN);

    const s = await scores("reader", "author");
    expect(s.author).toBeCloseTo((SIGNAL_WEIGHTS.read + SIGNAL_WEIGHTS.dismiss) * FRESH, 9);
    expect(s.author).toBeLessThan(0);
    // Mass is confidence, not a balance: dismissals may stop it growing and
    // must not push `trust` below where a brand-new reader already sits.
    expect((await profile())?.signal_mass).toBe(0);
  });
});

describe("the four dimensions", () => {
  it("credits every tag, the author, the series and the genre from one sitting", async () => {
    await user("author");
    await series("s1", "author");
    await post("p1", "author", { genre: "slipstream", seriesId: "s1", partNo: 1 });
    await tag("p1", "quiet");
    await tag("p1", "epistolary");
    await event("reader", "p1", "read", ACT);

    await recomputeReader("reader", RUN);

    const w = SIGNAL_WEIGHTS.read * FRESH;
    expect(await scores("reader", "tag")).toEqual({
      // Each tag earns the act's whole weight. §3.4 takes the *mean* over a
      // post's tags at read time, which is where the division belongs.
      epistolary: expect.closeTo(w, 9),
      quiet: expect.closeTo(w, 9),
    });
    expect(await scores("reader", "author")).toEqual({ author: expect.closeTo(w, 9) });
    expect(await scores("reader", "series")).toEqual({ s1: expect.closeTo(w, 9) });
    expect(await scores("reader", "genre")).toEqual({ slipstream: expect.closeTo(w, 9) });
  });

  it("never scores a writer's passes over their own work", async () => {
    await post("mine", "reader");
    await event("reader", "mine", "deep_read", ACT);
    await run(
      "INSERT INTO bookmarks (user_id, post_id, created_at) VALUES (?,?,?)",
      "reader", "mine", ACT,
    );
    await recomputeReader("reader", RUN);
    expect(await all("SELECT * FROM affinity")).toEqual([]);
  });
});

describe("§3.1's next_part_read bonus", () => {
  beforeEach(async () => {
    await user("author");
    await series("s1", "author");
    await post("part1", "author", { seriesId: "s1", partNo: 1 });
    await post("part2", "author", { seriesId: "s1", partNo: 2 });
  });

  it("pays the bonus for reading the part after one the reader finished", async () => {
    await finished("reader", "part1", ACT - DAY_MS);
    await event("reader", "part2", "read", ACT);

    await recomputeReader("reader", RUN);
    expect((await scores("reader", "author")).author).toBeCloseTo(
      (SIGNAL_WEIGHTS.read + NEXT_PART_BONUS) * FRESH,
      9,
    );
  });

  it("pays nothing extra to a reader who has finished nothing before it", async () => {
    await event("reader", "part2", "read", ACT);
    await recomputeReader("reader", RUN);
    expect((await scores("reader", "author")).author).toBeCloseTo(SIGNAL_WEIGHTS.read * FRESH, 9);
  });

  it("refuses the bonus to a scroll-past of the next part", async () => {
    await finished("reader", "part1", ACT - DAY_MS);
    await event("reader", "part2", "glance", ACT);
    await recomputeReader("reader", RUN);
    expect(await all("SELECT * FROM affinity")).toEqual([]);
  });
});

describe("signal mass", () => {
  it("is the sum of the decayed weights, and accumulates across runs", async () => {
    await user("author");
    await post("p1", "author");
    await post("p2", "author");
    await event("reader", "p1", "deep_read", ACT);
    await recomputeReader("reader", RUN);
    expect((await profile())?.signal_mass).toBeCloseTo(SIGNAL_WEIGHTS.deep_read * FRESH, 9);

    // A second sitting, an hour later, folded into the mass the first one left.
    await event("reader", "p2", "read", BASE + 10 * 60_000);
    const later = RUN + HOUR_MS;
    await recomputeReader("reader", later);

    const carried = SIGNAL_WEIGHTS.deep_read * affinityDecay((BASE + HOUR_MS - ACT) / DAY_MS);
    const added = SIGNAL_WEIGHTS.read * affinityDecay((HOUR_MS - 10 * 60_000) / DAY_MS);
    expect((await profile())?.signal_mass).toBeCloseTo(carried + added, 9);
  });

  it("decays a mass nothing is added to", async () => {
    await user("author");
    await post("p1", "author");
    await event("reader", "p1", "deep_read", ACT);
    await recomputeReader("reader", RUN);
    const first = (await profile())!.signal_mass;

    await recomputeReader("reader", RUN + 21 * DAY_MS);
    expect((await profile())!.signal_mass / first).toBeCloseTo(0.5, 9);
  });
});

describe("§3.6's watermark", () => {
  beforeEach(async () => {
    await user("author");
    await post("p1", "author");
  });

  it("leaves a sitting alone while its hour is still open, then counts it once, at its final weight", async () => {
    // The reader is ten minutes into a chapter when the cron fires. The row
    // exists, but the hour it belongs to has not closed and it will grow.
    await event("reader", "p1", "partial", BASE + 10 * 60_000);
    await recomputeReader("reader", RUN);
    expect(await all("SELECT * FROM affinity")).toEqual([]);
    expect((await profile())?.last_processed_at).toBe(BASE);

    // The beacon's upsert carries the sitting forward with max(), moving its
    // class and its timestamp inside the same bucket.
    await run(
      "UPDATE reading_events SET kind = 'deep_read', created_at = ? WHERE user_id = 'reader'",
      BASE + 40 * 60_000,
    );

    await recomputeReader("reader", RUN + HOUR_MS);
    const s = await scores("reader", "author");
    expect(s.author).toBeCloseTo(
      SIGNAL_WEIGHTS.deep_read * affinityDecay((20 * 60_000) / DAY_MS),
      9,
    );
    // Once, not twice: a `partial` was never folded in to be added to.
    expect(await all("SELECT * FROM affinity")).toHaveLength(1);
  });

  it("does no work on a second run inside the same hour", async () => {
    await event("reader", "p1", "read", ACT);
    await recomputeReader("reader", RUN);
    const before = await scores("reader", "author");

    const again = await recomputeReader("reader", RUN + 30 * 60_000);
    expect(again.skipped).toBe(true);
    expect(again.acts).toBe(0);
    expect(await scores("reader", "author")).toEqual(before);
  });

  it("reports the boundary as the start of the open hour", () => {
    expect(closedBucketBoundary(BASE)).toBe(BASE);
    expect(closedBucketBoundary(BASE + HOUR_MS - 1)).toBe(BASE);
    expect(closedBucketBoundary(BASE + HOUR_MS)).toBe(BASE + HOUR_MS);
  });
});

describe("incremental and full agree", () => {
  it("reaches the same profile as a rebuild from an empty table", async () => {
    await user("author");
    await user("other");
    await series("s1", "author");
    await post("p1", "author", { genre: "fiction", seriesId: "s1", partNo: 1 });
    await post("p2", "other", { genre: "essay" });
    await post("p3", "author", { genre: "fiction", seriesId: "s1", partNo: 2 });
    await tag("p1", "quiet");
    await tag("p3", "quiet");
    await tag("p2", "loud");

    // A fortnight of acts, scattered across hours so that every run below has a
    // different amount to do.
    await event("reader", "p1", "deep_read", ACT - 14 * DAY_MS);
    await finished("reader", "p1", ACT - 14 * DAY_MS);
    await event("reader", "p2", "partial", ACT - 9 * DAY_MS);
    await event("reader", "p3", "read", ACT - 3 * DAY_MS);
    await event("reader", "p2", "glance", ACT - 2 * DAY_MS);
    await run(
      "INSERT INTO bookmarks (user_id, post_id, created_at) VALUES (?,?,?)",
      "reader", "p1", ACT - 8 * DAY_MS,
    );
    await run(
      "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?,?,?,?,?,?)",
      "c1", "p3", "reader", null, "a remark", ACT - DAY_MS,
    );
    await run(
      "INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?,?,?)",
      "reader", "author", ACT - 6 * DAY_MS,
    );
    await run(
      "INSERT INTO series_follows (user_id, series_id, created_at) VALUES (?,?,?)",
      "reader", "s1", ACT - 6 * DAY_MS,
    );
    await run(
      "INSERT INTO reactions (post_id, user_id, kind) VALUES (?,?,?)",
      "p1", "reader", "beautiful",
    );

    // Fifteen runs, a day apart, the way the cron would have arrived at it.
    for (let day = 13; day >= 0; day--) await recomputeReader("reader", RUN - day * DAY_MS);
    const incremental = await all<{ dimension: string; key: string; score: number }>(
      "SELECT dimension, key, score FROM affinity ORDER BY dimension, key",
    );
    const incrementalProfile = await profile();

    await rebuildReader("reader", RUN);
    const full = await all<{ dimension: string; key: string; score: number }>(
      "SELECT dimension, key, score FROM affinity ORDER BY dimension, key",
    );
    const fullProfile = await profile();

    expect(incremental.length).toBeGreaterThan(4);
    expect(incremental.map((r) => `${r.dimension}/${r.key}`)).toEqual(
      full.map((r) => `${r.dimension}/${r.key}`),
    );
    for (const [i, row] of incremental.entries()) {
      expect(row.score).toBeCloseTo(full[i].score, 9);
    }
    expect(incrementalProfile?.signal_mass).toBeCloseTo(fullProfile!.signal_mass, 9);
    expect(incrementalProfile?.reads_30d).toBe(fullProfile?.reads_30d);
    expect(incrementalProfile?.median_words).toBe(fullProfile?.median_words);
  });

  it("drops a score that has decayed past the floor rather than keeping it forever", async () => {
    await user("author");
    await post("p1", "author");
    await event("reader", "p1", "partial", ACT);
    await recomputeReader("reader", RUN);
    expect(await all("SELECT * FROM affinity")).toHaveLength(1);

    // A `partial` is the smallest scored act there is, and 1.0 falls under the
    // floor after about 140 days — inside the 180 §3.2 keeps events for.
    await recomputeReader("reader", RUN + 140 * DAY_MS);
    expect(await all("SELECT * FROM affinity")).toEqual([]);
    expect(SIGNAL_WEIGHTS.partial * affinityDecay(140)).toBeLessThan(AFFINITY_FLOOR);
    expect(SIGNAL_WEIGHTS.partial * affinityDecay(139)).toBeGreaterThan(AFFINITY_FLOOR);
  });
});

describe("§3.3's scalars", () => {
  it("counts what was read, measures what it was, and divides finishes by everything opened", async () => {
    await user("author");
    for (const [id, words] of [
      ["short", 500],
      ["middling", 1_000],
      ["long", 5_000],
      ["bounced", 9_000],
    ] as const) {
      await post(id, "author", { words });
    }
    await event("reader", "short", "read", ACT, 500);
    await event("reader", "middling", "deep_read", ACT, 1_000);
    await event("reader", "long", "partial", ACT, 5_000);
    await event("reader", "bounced", "glance", ACT, 9_000);

    await recomputeReader("reader", RUN);
    const p = await profile();
    expect(p?.reads_30d).toBe(3);
    expect(p?.median_words).toBe(1_000);
    // Two finished of four opened. The glance is in the denominator because a
    // glance is exactly an abandonment.
    expect(p?.finish_rate).toBeCloseTo(0.5, 9);
  });

  it("forgets a sitting older than the window without forgetting its weight", async () => {
    await user("author");
    await post("old", "author", { words: 4_000 });
    await event("reader", "old", "deep_read", ACT - 40 * DAY_MS, 4_000);

    await recomputeReader("reader", RUN);
    const p = await profile();
    expect(p?.reads_30d).toBe(0);
    expect(p?.median_words).toBe(0);
    // The affinity it earned is still there, decayed by forty days.
    expect((await scores("reader", "author")).author).toBeGreaterThan(0);
  });
});

describe("selecting the readers with something new", () => {
  beforeEach(async () => {
    await user("author");
    await user("quiet");
    await post("p1", "author");
  });

  it("names the readers with unprocessed acts, oldest backlog first", async () => {
    await user("second");
    await event("reader", "p1", "read", ACT);
    await event("second", "p1", "read", ACT - DAY_MS);

    const pending = await pendingReaders(RUN);
    expect(pending.map((p) => p.userId)).toEqual(["second", "reader"]);

    // A reader with no acts at all is not work.
    expect(pending.some((p) => p.userId === "quiet")).toBe(false);
  });

  it("stops naming a reader once their acts are folded in", async () => {
    await event("reader", "p1", "read", ACT);
    await recomputeReaders(RUN);
    expect(await pendingReaders(RUN)).toEqual([]);

    // And names them again the moment there is something new in a closed hour.
    await event("reader", "p1", "read", BASE + 30 * 60_000);
    expect((await pendingReaders(RUN + HOUR_MS)).map((p) => p.userId)).toEqual(["reader"]);
  });

  it("selects a reader whose only act is deliberate", async () => {
    await run(
      "INSERT INTO bookmarks (user_id, post_id, created_at) VALUES (?,?,?)",
      "quiet", "p1", ACT,
    );
    expect((await pendingReaders(RUN)).map((p) => p.userId)).toEqual(["quiet"]);
  });
});

describe("§3.6's prune", () => {
  beforeEach(async () => {
    await user("author");
    await post("p1", "author");
    await post("p2", "author");
  });

  it("removes only what is past its horizon", async () => {
    await event("reader", "p1", "read", RUN - 181 * DAY_MS);
    await event("reader", "p2", "read", RUN - 179 * DAY_MS);
    await run(
      "INSERT INTO feed_seen (user_id, post_id, seen_at) VALUES (?,?,?)",
      "reader", "p1", RUN - 25 * HOUR_MS,
    );
    await run(
      "INSERT INTO feed_seen (user_id, post_id, seen_at) VALUES (?,?,?)",
      "reader", "p2", RUN - 23 * HOUR_MS,
    );

    expect(await pruneLedger(RUN)).toEqual({ events: 1, seen: 1 });
    expect((await all<{ post_id: string }>("SELECT post_id FROM reading_events")).map((r) => r.post_id)).toEqual(["p2"]);
    expect((await all<{ post_id: string }>("SELECT post_id FROM feed_seen")).map((r) => r.post_id)).toEqual(["p2"]);
  });

  it("does not take the weight the pruned events earned with them", async () => {
    for (const id of ["a", "b", "c", "d"]) {
      await post(id, "author");
      await event("reader", id, "deep_read", ACT - 181 * DAY_MS);
    }
    await recomputeReader("reader", RUN);
    const before = (await scores("reader", "author")).author;
    expect(before).toBeGreaterThan(0);

    expect((await pruneLedger(RUN)).events).toBe(4);
    await recomputeReader("reader", RUN + HOUR_MS);
    // Carried forward on the exponential rather than recomputed from rows that
    // no longer exist: still there, and decayed by exactly the hour that passed.
    expect((await scores("reader", "author")).author).toBeCloseTo(
      before * affinityDecay(HOUR_MS / DAY_MS),
      12,
    );
  });
});
