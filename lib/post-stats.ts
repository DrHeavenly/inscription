import type { InStatement } from "@libsql/client";
import { all, chunks, db, one } from "./db";
import { DEFAULT_RANK_CONFIG } from "./rank";

/**
 * §3.2's `post_stats`: the denormalized quality signals the feed joins instead
 * of paying for a correlated subquery per candidate (§3.6).
 *
 * Nothing on the write path recomputes any of this. The beacon writes its two
 * statements and stops; the fifteen-minute cron does the counting. That
 * separation is the whole reason the table exists, so a surface tempted to
 * "just refresh this one post" on publish should join the table and wait.
 *
 * **What a read is here.** `reads` counts the readers who *opened* a piece —
 * one row per reader in `reading_progress` — and `finishes` counts those whose
 * stored progress says they reached the end. Both come from `reading_progress`
 * rather than from `reading_events`, for two reasons that matter: a progress
 * row is one per reader and per piece, so nobody is counted twice for coming
 * back on Tuesday; and it is not pruned, so a finish rate does not quietly
 * decline as §3.6's 180-day sweep removes the sittings behind it. `finished` on
 * that row is `classify()`'s verdict as the capture path stored it, which is
 * why no threshold from §4.5 appears in this file.
 *
 * The denominator therefore includes the readers who bounced. That is
 * deliberate: §3.4 leans on finish rate precisely because it cannot be farmed,
 * and a rate computed only over the readers who stayed would be 1.0 for
 * everything and would rank nothing. §3.5's grace below ten reads is what keeps
 * a new piece from being sentenced by its first two visitors.
 */

export type PostStatsRow = {
  post_id: string;
  reactions: number;
  comments: number;
  reads: number;
  finishes: number;
  finish_rate: number;
  computed_at: number;
};

/**
 * The posts whose numbers may have moved, between two instants.
 *
 * unscoped: this returns ids to recount, not posts to show anyone. A stats row
 * is not visible to a reader — the feed's own query decides that, with
 * `postScope()` — and a piece whose stats went stale because its author is
 * blocked by whoever ran the cron would be a strange kind of correctness.
 *
 * A newly published piece is included so that it has a row at all: the feed
 * joins this table, and a piece with no row is a piece the join has to reason
 * about.
 *
 * `reactions` cannot appear in this union. The table carries no timestamp (see
 * lib/affinity.ts), so "reacted to since the last run" is not a question this
 * schema can answer, and a piece whose only new activity is a reaction has its
 * reaction count refreshed by whatever touches it next. In practice a reader
 * taps while reading, and the sitting that produced the tap is in the first arm.
 */
export async function postsTouchedSince(since: number, until: number): Promise<string[]> {
  const rows = await all<{ post_id: string }>(
    `SELECT DISTINCT post_id FROM (
        SELECT e.post_id AS post_id FROM reading_events e
         WHERE e.created_at >= ?1 AND e.created_at < ?2
        UNION
        SELECT c.post_id FROM comments c
         WHERE c.created_at >= ?1 AND c.created_at < ?2
        UNION
        SELECT p.id FROM posts p
         WHERE p.published_at >= ?1 AND p.published_at < ?2
     )`,
    since,
    until,
  );
  return rows.map((r) => r.post_id);
}

/**
 * Recount these pieces and write their row.
 *
 * unscoped: three counts about a piece, not a listing of it. The counts are
 * everyone's — a comment does not stop existing because the reader running the
 * cron would not be shown it — and filtering them by anybody's mutes would give
 * the same piece a different quality prior for every reader, which is the exact
 * cost §3.6 built this table to avoid.
 *
 * A full recount rather than a delta, which is what makes the window above only
 * a question of *which* pieces: running it twice on the same piece is running
 * it once, so a repeated or overlapping window costs time and never accuracy.
 *
 * The counts are taken two hundred pieces at a time, and two of the three are
 * index seeks — `reactions` and `comments` are both keyed by post. The reading
 * count is not: `reading_progress` is keyed `(user_id, post_id)`, so asking it
 * about a set of pieces plans as one covering scan per chunk. An index on
 * `reading_progress(post_id)` would turn that into two hundred seeks and is the
 * one this file would ask the next migration for.
 */
export async function recomputePostStats(postIds: readonly string[], at: number): Promise<number> {
  let written = 0;
  for (const chunk of chunks(postIds, 200)) {
    const holes = chunk.map(() => "?").join(",");
    const reading = await all<{ post_id: string; reads: number; finishes: number }>(
      `SELECT post_id, COUNT(*) AS reads, COALESCE(SUM(finished), 0) AS finishes
         FROM reading_progress WHERE post_id IN (${holes}) GROUP BY post_id`,
      ...chunk,
    );
    const reacted = await all<{ post_id: string; n: number }>(
      `SELECT post_id, COUNT(*) AS n FROM reactions WHERE post_id IN (${holes}) GROUP BY post_id`,
      ...chunk,
    );
    const discussed = await all<{ post_id: string; n: number }>(
      `SELECT post_id, COUNT(*) AS n FROM comments WHERE post_id IN (${holes}) GROUP BY post_id`,
      ...chunk,
    );

    const reads = new Map(reading.map((r) => [r.post_id, r]));
    const reactions = new Map(reacted.map((r) => [r.post_id, r.n]));
    const comments = new Map(discussed.map((r) => [r.post_id, r.n]));

    const writes: InStatement[] = chunk.map((postId) => {
      const r = reads.get(postId);
      const readCount = r?.reads ?? 0;
      const finishes = r?.finishes ?? 0;
      return {
        sql: `INSERT INTO post_stats
                (post_id, reactions, comments, reads, finishes, finish_rate, computed_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(post_id) DO UPDATE SET
                reactions   = excluded.reactions,
                comments    = excluded.comments,
                reads       = excluded.reads,
                finishes    = excluded.finishes,
                finish_rate = excluded.finish_rate,
                computed_at = excluded.computed_at`,
        args: [
          postId,
          reactions.get(postId) ?? 0,
          comments.get(postId) ?? 0,
          readCount,
          finishes,
          // The measured rate, and only the measured rate. §3.5's grace is a
          // scoring decision and belongs where the platform median is in hand;
          // storing the median in this column would make the table claim
          // readers a piece has not had.
          readCount > 0 ? finishes / readCount : 0,
          at,
        ],
      };
    });
    if (!writes.length) continue;
    const client = await db();
    await client.batch(writes);
    written += writes.length;
  }
  return written;
}

export type StatsSweep = { since: number; until: number; posts: number };

/**
 * §3.6's first job, driven by the table's own watermark.
 *
 * `MAX(computed_at)` is when the last run wrote, so it is where this one starts
 * — a stored watermark that needs no column and no second table. A run that
 * finds nothing to do writes nothing and leaves the mark where it was, so the
 * next run simply covers the wider window; the recount is idempotent, so that
 * costs time and nothing else.
 *
 * There is deliberately no per-run cap. A cap would need to remember which
 * pieces it skipped, and a watermark derived from the rows it writes cannot: it
 * would advance past the ones it did not get to. The one consequence to plan
 * for is the first run against an existing corpus, which backfills every piece
 * that has ever been read or discussed in one pass and should be run once, off
 * peak, rather than met by surprise at a quarter past the hour.
 */
export async function refreshPostStats(at: number, since?: number): Promise<StatsSweep> {
  let from = since;
  if (from === undefined) {
    const mark = await one<{ mark: number | null }>(
      "SELECT MAX(computed_at) AS mark FROM post_stats",
    );
    from = mark?.mark ?? 0;
  }
  const touched = await postsTouchedSince(from, at);
  const posts = await recomputePostStats(touched, at);
  return { since: from, until: at, posts };
}

/**
 * §3.5's platform median finish rate — the number a piece is scored on until it
 * has readers of its own.
 *
 * Taken over the pieces that have real numbers, which is the only population
 * that can define it. Including the pieces still under the grace would count
 * their measured zeros, drag the median toward nothing, and hand every new
 * piece a median that means "most work here is abandoned" — the opposite of
 * what §3.5 asks the substitution to do. `DEFAULT_RANK_CONFIG.graceReads` sets
 * the boundary, imported rather than repeated so that the population the median
 * is taken over is exactly the population it is applied to.
 *
 * An empty platform has no median and falls back to the config's neutral 0.5,
 * which is deliberately not 0: a first piece on a new platform must not be
 * ranked as though nobody finished it.
 */
export async function platformFinishRate(): Promise<number> {
  const grace = DEFAULT_RANK_CONFIG.graceReads;
  const counted = await one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM post_stats WHERE reads >= ?",
    grace,
  );
  const n = counted?.n ?? 0;
  if (n <= 0) return DEFAULT_RANK_CONFIG.platformFinishRate;
  // The middle row, or the mean of the two middle rows for an even population.
  const rows = await all<{ finish_rate: number }>(
    "SELECT finish_rate FROM post_stats WHERE reads >= ? ORDER BY finish_rate LIMIT ? OFFSET ?",
    grace,
    n % 2 === 0 ? 2 : 1,
    Math.floor((n - 1) / 2),
  );
  if (!rows.length) return DEFAULT_RANK_CONFIG.platformFinishRate;
  return rows.reduce((sum, r) => sum + r.finish_rate, 0) / rows.length;
}
