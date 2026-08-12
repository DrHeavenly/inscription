import { all, one } from "./db";

/**
 * §2.2's creator studio, "keep, restrained".
 *
 * What it shows: per piece, how many people read it, how many finished it, what
 * they said, and which of the three reactions they left.
 *
 * What it deliberately does not show, from §2.2's own list: no follower-growth
 * chart, no engagement rate, no best-time-to-post. AGENTS.md's ban on vanity
 * metrics is the rule, and the distinction it draws is between a number that
 * describes what happened and a number that tells a writer what to do next.
 * Finish rate is the former: it says whether the piece held, which is a fact
 * about the writing. A growth curve is the latter, and it changes what people
 * write.
 *
 * Everything here reads `post_stats`, which the cron maintains (§3.6), so the
 * page costs one indexed query per section rather than a correlated subquery
 * per row.
 */

export type StudioPost = {
  id: string;
  title: string;
  series_title: string | null;
  part_no: number | null;
  visibility: string;
  published_at: number | null;
  publish_at: number | null;
  word_count: number;
  reads: number;
  finishes: number;
  finish_rate: number;
  comments: number;
  reactions: number;
};

export type StudioTotals = {
  pieces: number;
  words: number;
  reads: number;
  finishes: number;
  /** Across everything published, not an average of averages. */
  finish_rate: number;
};

/**
 * unscoped: a writer's own desk. Every row is theirs by the WHERE below, so
 * there is no other reader whose blocks or mutes could apply — and drafts and
 * scheduled pieces have to appear here, which is the one place they should.
 */
export async function studioPosts(authorId: string): Promise<StudioPost[]> {
  return all<StudioPost>(
    `SELECT p.id, p.title, s.title AS series_title, p.part_no, p.visibility,
            p.published_at, p.publish_at, p.word_count,
            COALESCE(ps.reads, 0)        AS reads,
            COALESCE(ps.finishes, 0)     AS finishes,
            COALESCE(ps.finish_rate, 0)  AS finish_rate,
            COALESCE(ps.comments, 0)     AS comments,
            COALESCE(ps.reactions, 0)    AS reactions
       FROM posts p
       LEFT JOIN series s     ON s.id = p.series_id
       LEFT JOIN post_stats ps ON ps.post_id = p.id
      WHERE p.author_id = ?
      ORDER BY COALESCE(p.published_at, p.publish_at, p.created_at) DESC`,
    authorId,
  );
}

/** unscoped: the same desk, totalled. */
export async function studioTotals(authorId: string): Promise<StudioTotals> {
  const row = await one<{
    pieces: number; words: number; reads: number; finishes: number;
  }>(
    `SELECT COUNT(*) AS pieces,
            COALESCE(SUM(p.word_count), 0)     AS words,
            COALESCE(SUM(ps.reads), 0)         AS reads,
            COALESCE(SUM(ps.finishes), 0)      AS finishes
       FROM posts p
       LEFT JOIN post_stats ps ON ps.post_id = p.id
      WHERE p.author_id = ? AND p.visibility = 'public' AND p.published_at IS NOT NULL`,
    authorId,
  );
  const reads = Number(row?.reads ?? 0);
  const finishes = Number(row?.finishes ?? 0);
  return {
    pieces: Number(row?.pieces ?? 0),
    words: Number(row?.words ?? 0),
    reads,
    finishes,
    finish_rate: reads > 0 ? finishes / reads : 0,
  };
}

export type ReactionBreakdown = { post_id: string; kind: string; n: number };

/**
 * The three reactions, per piece.
 *
 * unscoped: counts of reactions on this writer's own pieces. Who left them is
 * not selected and is not shown — a reaction is a gift rather than a signal to
 * act on, and §2.4 already refuses to notify about one.
 */
export async function reactionBreakdown(authorId: string): Promise<ReactionBreakdown[]> {
  return all<ReactionBreakdown>(
    `SELECT r.post_id, r.kind, COUNT(*) AS n
       FROM reactions r
       JOIN posts p ON p.id = r.post_id
      WHERE p.author_id = ?
      GROUP BY r.post_id, r.kind`,
    authorId,
  );
}
