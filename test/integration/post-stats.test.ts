import { beforeEach, describe, expect, it } from "vitest";
import { all, one, run } from "@/lib/db";
import {
  platformFinishRate,
  postsTouchedSince,
  recomputePostStats,
  refreshPostStats,
} from "@/lib/post-stats";
import { DEFAULT_RANK_CONFIG, qualityPrior } from "@/lib/rank";
import { withTestDb } from "../helpers/db";

/**
 * §3.2's `post_stats`, and the boundary §3.5 draws through it.
 *
 * The grace is asserted where it is implemented — in the scorer, with the
 * platform median in hand — rather than against the stored column, because the
 * column holds what was measured and the substitution is a scoring decision.
 */

withTestDb();

const HOUR = 3_600_000;
const NOW = 1_700_000_000_000;

const user = (id: string) =>
  run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    id, id, "x", "", 1,
  );

const post = (id: string, authorId: string, publishedAt = 1) =>
  run(
    `INSERT INTO posts (id, author_id, title, body, note, genre, visibility,
                        comments_enabled, word_count, published_at, created_at, updated_at)
     VALUES (?,?,?,?,'','','public',1,1000,?,1,1)`,
    id, authorId, `post ${id}`, "body", publishedAt,
  );

/** `readers` readers opened it, `finishers` of them reached the end. */
async function readBy(postId: string, readers: number, finishers: number, at = NOW) {
  for (let i = 0; i < readers; i++) {
    const reader = `${postId}_r${i}`;
    await user(reader);
    await run(
      `INSERT INTO reading_progress (user_id, post_id, depth, dwell_ms, finished, updated_at)
       VALUES (?,?,?,?,?,?)`,
      reader, postId, 1, 300_000, i < finishers ? 1 : 0, at,
    );
  }
}

const stats = (postId: string) =>
  one<{
    reactions: number;
    comments: number;
    reads: number;
    finishes: number;
    finish_rate: number;
    computed_at: number;
  }>("SELECT * FROM post_stats WHERE post_id = ?", postId);

beforeEach(async () => {
  await user("author");
});

describe("recomputing a piece's numbers", () => {
  it("counts reactions, remarks, readers and finishes", async () => {
    await post("p1", "author");
    await readBy("p1", 12, 9);
    await user("r1");
    await user("r2");
    for (const [id, kind] of [
      ["r1", "held"],
      ["r2", "beautiful"],
    ] as const) {
      await run("INSERT INTO reactions (post_id, user_id, kind) VALUES (?,?,?)", "p1", id, kind);
    }
    await run(
      "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?,?,?,?,?,?)",
      "c1", "p1", "r1", null, "a remark", NOW,
    );
    await run(
      "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?,?,?,?,?,?)",
      "c2", "p1", "r2", "c1", "an answer", NOW,
    );

    await recomputePostStats(["p1"], NOW);
    expect(await stats("p1")).toEqual({
      post_id: "p1",
      reactions: 2,
      comments: 2,
      reads: 12,
      finishes: 9,
      finish_rate: 9 / 12,
      computed_at: NOW,
    });
  });

  it("gives a piece nobody has opened a row of zeros rather than no row", async () => {
    await post("p1", "author");
    await recomputePostStats(["p1"], NOW);
    expect(await stats("p1")).toMatchObject({ reads: 0, finishes: 0, finish_rate: 0 });
  });

  it("recounts rather than accumulating, so running it twice runs it once", async () => {
    await post("p1", "author");
    await readBy("p1", 4, 2);
    await recomputePostStats(["p1"], NOW);
    await recomputePostStats(["p1"], NOW + HOUR);
    expect(await stats("p1")).toMatchObject({ reads: 4, finishes: 2, computed_at: NOW + HOUR });
  });
});

describe("§3.5's grace for a piece with no readers yet", () => {
  /** Three pieces with real numbers, so the platform has a median to lend. */
  async function corpus() {
    for (const [id, finishers] of [
      ["a", 2],
      ["b", 6],
      ["c", 8],
    ] as const) {
      await post(id, "author");
      await readBy(id, 10, finishers);
    }
    await recomputePostStats(["a", "b", "c"], NOW);
  }

  it("takes the median over the pieces that have real numbers", async () => {
    await corpus();
    // 0.2, 0.6, 0.8 → 0.6, and the brand-new piece's measured 0 is not in it.
    await post("new", "author");
    await readBy("new", 3, 0);
    await recomputePostStats(["new"], NOW);
    expect(await platformFinishRate()).toBeCloseTo(0.6, 9);
  });

  it("falls back to the neutral rate on a platform with nothing to measure", async () => {
    expect(await platformFinishRate()).toBe(DEFAULT_RANK_CONFIG.platformFinishRate);
    expect(DEFAULT_RANK_CONFIG.platformFinishRate).toBe(0.5);
  });

  it("scores the ninth read on the median and the tenth on the piece's own number", async () => {
    await corpus();
    const median = await platformFinishRate();

    await post("nine", "author");
    await readBy("nine", 9, 0);
    await post("ten", "author");
    await readBy("ten", 10, 0);
    await recomputePostStats(["nine", "ten"], NOW);

    const nine = (await stats("nine"))!;
    const ten = (await stats("ten"))!;
    // Both measured zero. §3.5's boundary is what separates them.
    expect(nine.finish_rate).toBe(0);
    expect(ten.finish_rate).toBe(0);

    const config = { platformFinishRate: median };
    const asStats = (row: typeof nine) => ({
      reactions: row.reactions,
      comments: row.comments,
      reads: row.reads,
      finishes: row.finishes,
      finishRate: row.finish_rate,
    });
    expect(qualityPrior(asStats(nine), config)).toBeCloseTo(
      DEFAULT_RANK_CONFIG.qualityFinish * median,
      9,
    );
    expect(qualityPrior(asStats(ten), config)).toBe(0);
    expect(DEFAULT_RANK_CONFIG.graceReads).toBe(10);
  });
});

describe("which pieces the sweep touches", () => {
  it("names the ones read, discussed or published inside the window, and no others", async () => {
    await user("reader");
    for (const id of ["read", "discussed", "published", "untouched"]) await post(id, "author");
    await run(
      `INSERT INTO reading_events (id, user_id, post_id, kind, depth, dwell_ms, word_count, created_at)
       VALUES ('e1','reader','read','read',1,300000,1000,?)`,
      NOW - HOUR,
    );
    await run(
      "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?,?,?,?,?,?)",
      "c1", "discussed", "reader", null, "a remark", NOW - HOUR,
    );
    await run("UPDATE posts SET published_at = ? WHERE id = 'published'", NOW - HOUR);

    const touched = await postsTouchedSince(NOW - 2 * HOUR, NOW);
    expect([...touched].sort()).toEqual(["discussed", "published", "read"]);
    expect(await postsTouchedSince(NOW, NOW + HOUR)).toEqual([]);
  });

  it("carries its own watermark in the rows it writes", async () => {
    await user("reader");
    await post("p1", "author");
    await readBy("p1", 2, 1);
    await run(
      `INSERT INTO reading_events (id, user_id, post_id, kind, depth, dwell_ms, word_count, created_at)
       VALUES ('e1','reader','p1','read',1,300000,1000,?)`,
      NOW - HOUR,
    );

    const first = await refreshPostStats(NOW);
    expect(first).toEqual({ since: 0, until: NOW, posts: 1 });

    // Nothing new: the window starts where the last run wrote, and finds nothing.
    const second = await refreshPostStats(NOW + HOUR);
    expect(second).toEqual({ since: NOW, until: NOW + HOUR, posts: 0 });
    expect((await stats("p1"))?.computed_at).toBe(NOW);
    expect(await all("SELECT post_id FROM post_stats")).toEqual([{ post_id: "p1" }]);
  });
});
