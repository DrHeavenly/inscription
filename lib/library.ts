import { all, one, run } from "./db";
import { postScope } from "./visibility";

/**
 * The reader's own shelves: what they have started, what they have saved, and
 * what they have read. Everything here is scoped to one user id and is only
 * ever rendered on a page that has already established that the user id is the
 * signed-in reader's own.
 */

/** What every library surface needs to name a piece and link to it. */
export type LibraryPost = {
  post_id: string;
  title: string;
  author_id: string;
  handle: string;
  series_title: string | null;
  part_no: number | null;
  word_count: number;
  visibility: string;
};

export type ProgressRow = LibraryPost & {
  depth: number;
  dwell_ms: number;
  finished: number;
  updated_at: number;
};

/** Progress is a left join here, so a bookmark on an unopened piece still lists. */
export type BookmarkRow = LibraryPost & {
  created_at: number;
  depth: number | null;
  finished: number | null;
};

export type HistoryRow = LibraryPost & {
  kind: string;
  depth: number;
  dwell_ms: number;
  created_at: number;
};

const COLUMNS = `p.id AS post_id, p.title, p.author_id, u.handle,
         s.title AS series_title, p.part_no, p.word_count, p.visibility`;

/** The same three joins from each of the three shelves, whose own table differs. */
const joinPost = (shelf: string) => `
       JOIN posts p ON p.id = ${shelf}.post_id
       JOIN users u ON u.id = p.author_id
       LEFT JOIN series s ON s.id = p.series_id`;

/**
 * The ledger outlives the post it points at. A piece can be deleted, or turned
 * back into a draft by its author, long after someone read it — so every
 * shelf joins to `posts` rather than trusting the stored id, and filters on
 * visibility the way every other surface does.
 *
 * An inner join is the deletion case: `ON DELETE CASCADE` already removes the
 * rows, and the join means a piece that somehow survives that still drops out
 * rather than rendering as a row with no title.
 *
 * Drafts are author-only, as everywhere. Unlisted pieces stay: this is the
 * reader's own private page, they have already been given the URL, and the
 * point of "unlisted" is that it is absent from public listings — not that it
 * is unreturnable-to by the person reading it.
 *
 * The rule itself comes from lib/visibility.ts, so a shelf and a feed cannot
 * disagree about what a draft is. Two settings differ from the feed's, and both
 * are arguments to the same helper:
 *
 *   · `listing: "readable"` — see above; an unlisted piece belongs on the shelf
 *     of the reader who was given it.
 *   · `mutes: false` — a bookmark is a deliberate act of saving. Muting a
 *     writer later is a statement about your feed, not a request to empty your
 *     own shelves of the work you chose to keep. Blocking is the control that
 *     does that, and it stays on: a block takes a person off every surface.
 */
const shelfScope = (userId: string) =>
  postScope(userId, { listing: "readable", mutes: false });

/** Started and not finished, most recently touched first. §4.4's "continue reading". */
export async function continueReading(userId: string, limit = 12): Promise<ProgressRow[]> {
  const scope = shelfScope(userId);
  return all<ProgressRow>(
    `SELECT ${COLUMNS}, rp.depth, rp.dwell_ms, rp.finished, rp.updated_at
       FROM reading_progress rp
       ${joinPost("rp")}
      WHERE rp.user_id = ? AND rp.finished = 0 AND ${scope.sql}
      ORDER BY rp.updated_at DESC
      LIMIT ?`,
    userId,
    ...scope.params,
    limit,
  );
}

/** Saved pieces, newest first, each carrying whatever progress exists on it. */
export async function bookmarks(userId: string, limit = 50): Promise<BookmarkRow[]> {
  const scope = shelfScope(userId);
  return all<BookmarkRow>(
    `SELECT ${COLUMNS}, b.created_at, rp.depth, rp.finished
       FROM bookmarks b
       ${joinPost("b")}
       LEFT JOIN reading_progress rp ON rp.post_id = b.post_id AND rp.user_id = b.user_id
      WHERE b.user_id = ? AND ${scope.sql}
      ORDER BY b.created_at DESC
      LIMIT ?`,
    userId,
    ...scope.params,
    limit,
  );
}

/**
 * Reading history, newest first. One row per sitting rather than per heartbeat
 * — the ledger's uniqueness over (user, post, hour) does that upstream — so a
 * chapter read across two evenings is two lines here, which is what a reader
 * would say happened.
 */
export async function readingHistory(userId: string, limit = 200): Promise<HistoryRow[]> {
  const scope = shelfScope(userId);
  return all<HistoryRow>(
    `SELECT ${COLUMNS}, e.kind, e.depth, e.dwell_ms, e.created_at
       FROM reading_events e
       ${joinPost("e")}
      WHERE e.user_id = ? AND ${scope.sql}
      ORDER BY e.created_at DESC
      LIMIT ?`,
    userId,
    ...scope.params,
    limit,
  );
}

/**
 * Every event held for this reader, including the ones the page cannot show
 * because the piece is gone. The clear control names this number, and naming
 * only the visible rows would understate what the button deletes.
 */
export async function historyCount(userId: string): Promise<number> {
  const row = await one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM reading_events WHERE user_id = ?",
    userId,
  );
  return row?.n ?? 0;
}

/**
 * §3.7's erasure, for one reader. Both statements are keyed on `user_id` and
 * there is no other filter to get wrong; the caller is responsible for having
 * proved that `userId` is the signed-in reader's own.
 *
 * Bookmarks survive on purpose — a bookmark is a deliberate act of saving,
 * not a measurement, and a reader clearing what was recorded about them has
 * not asked for their shelf to be emptied.
 *
 * §3.3's derived rows go with the ledger, which is what §3.7's control promises:
 * `affinity` is the reader's taste as computed from these events, and leaving
 * it behind would be deleting the evidence and keeping the conclusion. The
 * `reader_profile` row goes too, and not only for the same reason — it holds
 * the watermark the recompute carries scores forward from, so a row that
 * outlived its ledger would let the next run resurrect a decayed copy of the
 * profile this button was pressed to destroy.
 */
export async function clearHistory(userId: string): Promise<void> {
  await run("DELETE FROM reading_events WHERE user_id = ?", userId);
  await run("DELETE FROM reading_progress WHERE user_id = ?", userId);
  await run("DELETE FROM affinity WHERE user_id = ?", userId);
  await run("DELETE FROM reader_profile WHERE user_id = ?", userId);
}
