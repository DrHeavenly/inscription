import { all } from "./db";
import { postScope } from "./visibility";

/**
 * §2.2's discovery surface: the tag directory, writers who are new here, and
 * series that have recently finished.
 *
 * "Recently finished" is the one that needed defining, because nothing in the
 * schema says a series is over — an author does not press a button. What can be
 * observed is a series whose newest part is old enough that it has stopped
 * arriving, which is a guess and is labelled as one on the page. The alternative
 * was an `is_complete` column nobody would remember to set.
 */

export type TagCount = { tag: string; n: number; writers: number };

/** The directory. Ordered by use, then alphabetically so it is stable. */
export async function tagDirectory(viewerId: string | null, limit = 60): Promise<TagCount[]> {
  const scope = postScope(viewerId);
  return all<TagCount>(
    `SELECT t.tag, COUNT(*) AS n, COUNT(DISTINCT p.author_id) AS writers
       FROM post_tags t
       JOIN posts p ON p.id = t.post_id
       JOIN users u ON u.id = p.author_id
      WHERE ${scope.sql}
      GROUP BY t.tag
      ORDER BY n DESC, t.tag ASC
      LIMIT ?`,
    ...scope.params, limit,
  );
}

export type NewWriter = {
  id: string;
  handle: string;
  bio: string;
  created_at: number;
  pieces: number;
};

/**
 * Writers whose first pieces are recent.
 *
 * Ordered by when they joined rather than by how much they have been read,
 * which is the whole point: a ranking here would surface the same people the
 * feed already does.
 */
export async function newWriters(viewerId: string | null, limit = 12): Promise<NewWriter[]> {
  const scope = postScope(viewerId);
  return all<NewWriter>(
    `SELECT u.id, u.handle, u.bio, u.created_at, COUNT(p.id) AS pieces
       FROM users u
       JOIN posts p ON p.author_id = u.id
      WHERE ${scope.sql}
      GROUP BY u.id
     HAVING COUNT(p.id) BETWEEN 1 AND 5
      ORDER BY u.created_at DESC
      LIMIT ?`,
    ...scope.params, limit,
  );
}

export type FinishedSeries = {
  id: string;
  title: string;
  description: string;
  handle: string;
  author_id: string;
  parts: number;
  last_part_at: number;
};

/** Series with several parts whose newest is at least `quietDays` old. */
export async function recentlyFinishedSeries(
  viewerId: string | null,
  now: number,
  quietDays = 30,
  limit = 8,
): Promise<FinishedSeries[]> {
  const scope = postScope(viewerId);
  const cutoff = now - quietDays * 86_400_000;
  return all<FinishedSeries>(
    `SELECT s.id, s.title, s.description, u.handle, s.author_id,
            COUNT(p.id) AS parts, MAX(p.published_at) AS last_part_at
       FROM series s
       JOIN posts p ON p.series_id = s.id
       JOIN users u ON u.id = s.author_id
      WHERE ${scope.sql}
      GROUP BY s.id
     HAVING COUNT(p.id) >= 3 AND MAX(p.published_at) <= ?
      ORDER BY last_part_at DESC
      LIMIT ?`,
    ...scope.params, cutoff, limit,
  );
}
