import { all, one } from "./db";
import { seriesChapters, type PostRow } from "./posts";
import { notBlocked } from "./visibility";

/**
 * Series as a thing a reader can arrive at, follow and keep their place in.
 *
 * A series already existed as a column on a post; what was missing was the work
 * itself — a page of its own, a follow that is about the work rather than its
 * author (§2.2), and the reader's own progress laid against the parts. That is
 * all this module is.
 *
 * The chapter list is not re-queried here. `seriesChapters()` in lib/posts.ts is
 * the one definition of what the parts of a series are and in what order, and
 * the chapters menu on the post page reads it too; two spellings of that query
 * would eventually disagree about what "chapter 3" is.
 */

export type SeriesRow = {
  id: string;
  author_id: string;
  handle: string;
  title: string;
  description: string;
  created_at: number;
  /** Published parts only, which is what a reader can actually open. */
  part_count: number;
  last_published_at: number | null;
};

/**
 * The columns every surface needs to name a series and say how far along it is.
 *
 * unscoped: the two subqueries count and date this series' *published* parts,
 * and they are facts about the work rather than a list for a reader — a count
 * that shrank because the visitor had muted the author would report a different
 * number of chapters to every visitor, and the same reasoning `authorStats()`
 * is annotated with applies here. The lists these numbers head are scoped:
 * `seriesParts()` below, and the block that empties `seriesByAuthor()`.
 */
const SERIES_SELECT = `
  SELECT s.id, s.author_id, s.title, s.description, s.created_at, u.handle,
         (SELECT COUNT(*) FROM posts p
           WHERE p.series_id = s.id AND p.visibility = 'public'
             AND p.published_at IS NOT NULL) AS part_count,
         (SELECT MAX(p.published_at) FROM posts p
           WHERE p.series_id = s.id AND p.visibility = 'public') AS last_published_at
    FROM series s
    JOIN users u ON u.id = s.author_id
`;

/**
 * One series by id.
 *
 * unscoped: a URL is not a list, exactly as in `postById()`. The page decides:
 * `/series/[id]` calls `blockedBetween()` before it renders and 404s on a
 * blocked pair, and a mute is soft and must never break a link followed on
 * purpose — a reader who has muted a series and then opens it has changed their
 * mind, and the page they wanted is the one they should get.
 */
export async function seriesById(id: string): Promise<SeriesRow | undefined> {
  return one<SeriesRow>(`${SERIES_SELECT} WHERE s.id = ?`, id);
}

/**
 * One writer's series, for the Series tab on their profile.
 *
 * Blocks apply in both directions, so a blocked pair sees an empty tab rather
 * than a list of works they cannot open — the same emptiness `postsByAuthor()`
 * gives that page. Mutes deliberately do not: standing on a writer's profile is
 * deliberate navigation, and a muted series is still theirs and still listed.
 */
export async function seriesByAuthor(
  authorId: string,
  viewerId: string | null = null,
): Promise<SeriesRow[]> {
  const scope = notBlocked(viewerId, "s.author_id");
  return all<SeriesRow>(
    `${SERIES_SELECT} WHERE s.author_id = ? AND ${scope.sql}
      ORDER BY COALESCE((SELECT MAX(p.published_at) FROM posts p WHERE p.series_id = s.id), s.created_at) DESC`,
    authorId,
    ...scope.params,
  );
}

/**
 * What this reader follows, newest first, for a shelf or a profile tab.
 *
 * A follow survives a block — nothing is deleted from `series_follows` when a
 * block lands, because unblocking should restore what was there — so the block
 * is applied on the way out instead, and a blocked author's series simply is
 * not in the list while the block stands.
 */
export async function followedSeries(viewerId: string): Promise<SeriesRow[]> {
  const scope = notBlocked(viewerId, "s.author_id");
  return all<SeriesRow>(
    `${SERIES_SELECT}
       JOIN series_follows f ON f.series_id = s.id
      WHERE f.user_id = ? AND ${scope.sql}
      ORDER BY f.created_at DESC`,
    viewerId,
    ...scope.params,
  );
}

/** One part of a series as the landing page draws it, with whatever the reader
    left behind on it last time. `depth` and `finished` are null for a signed-out
    reader and for a part they have never opened. */
export type SeriesPart = {
  id: string;
  title: string;
  part_no: number | null;
  word_count: number;
  published_at: number | null;
  depth: number | null;
  finished: number | null;
};

/**
 * The parts of a series, in order, carrying this reader's progress.
 *
 * unscoped: the chapters come from `seriesChapters()` in lib/posts.ts, which
 * carries the annotation and the reason with it — chapter navigation inside a
 * work the reader has opened on purpose, where a mute that broke "next chapter"
 * would be the soft control acting hard. The block is decided by the page,
 * which 404s before any of this is asked for.
 *
 * The progress beside each part is one further statement against `reading_progress`,
 * which is keyed on the reader's own id and touches no post row at all. A
 * reader's progress is their own (`AGENTS.md`), so the id passed here is only
 * ever the signed-in reader's, and there is no parameter for asking about
 * anyone else's.
 */
export async function seriesParts(
  seriesId: string,
  viewerId: string | null = null,
): Promise<SeriesPart[]> {
  const chapters: PostRow[] = await seriesChapters(seriesId);
  if (!chapters.length) return [];

  const progress = new Map<string, { depth: number; finished: number }>();
  if (viewerId) {
    const rows = await all<{ post_id: string; depth: number; finished: number }>(
      `SELECT post_id, depth, finished FROM reading_progress
        WHERE user_id = ? AND post_id IN (${chapters.map(() => "?").join(",")})`,
      viewerId,
      ...chapters.map((c) => c.id),
    );
    for (const r of rows) progress.set(r.post_id, { depth: r.depth, finished: r.finished });
  }

  // Flattened here rather than at the page: a `PostRow` carries the whole body
  // of every chapter, and none of that belongs in a list of links.
  return chapters.map((c) => {
    const p = progress.get(c.id);
    return {
      id: c.id,
      title: c.title,
      part_no: c.part_no,
      word_count: c.word_count,
      published_at: c.published_at,
      depth: p ? p.depth : null,
      finished: p ? p.finished : null,
    };
  });
}

/** Whether this reader follows this series. Draws the control's state. */
export async function isFollowingSeries(userId: string, seriesId: string): Promise<boolean> {
  return !!(await one(
    "SELECT 1 FROM series_follows WHERE user_id = ? AND series_id = ?",
    userId,
    seriesId,
  ));
}
