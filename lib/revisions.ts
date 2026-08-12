import { all, one, run, uid } from "@/lib/db";
import { countWords } from "@/lib/format";

/**
 * §4.2's revision history: the policy, in one place.
 *
 * Migration 0006 argues at length for whole bodies over a diff chain and ends
 * on the promise that the retention rules are *numbers in the writer's code*
 * rather than facts about the storage format. This module is where that promise
 * is kept. All three constants are tunable without a migration, and every query
 * that touches `doc_revisions` lives here, so a change to the policy is a change
 * to one file that a test can call directly.
 *
 * Nothing here checks authorisation. Every caller in `app/actions.ts` has
 * already resolved the doc through its project's `owner_id`; a function that
 * re-checked would be a second definition of who owns a document.
 */

/** How much a body must have moved, against the newest stored snapshot, before
    it earns a row. §4.3's number. */
export const REVISION_MIN_DIFF = 200;

/** How many snapshots a document keeps. */
export const REVISION_RETAIN = 50;

/** How long any snapshot lives, whatever else is true. */
export const REVISION_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

export type RevisionSummary = {
  id: string;
  title: string;
  word_count: number;
  created_at: number;
};

export type Revision = RevisionSummary & { body: string };

/**
 * How far apart two bodies are, in characters.
 *
 * The common prefix and the common suffix are the parts that did not move, so
 * what is left is the width of the region that did. For a straight insertion
 * that is exactly the number of characters typed; for a replacement it is the
 * larger of the two sides. It is a lower bound on the true edit distance rather
 * than the distance itself, which is the right direction to be wrong in: it
 * never claims more change than there was, so the 200-character gate never fires
 * early.
 *
 * Two scans of two strings, and no allocation — this runs on every server save
 * of every document on the platform, against bodies that may be half a million
 * characters. A real diff here would cost more than the snapshot it is deciding
 * about. The scan compares UTF-16 code units and so may land inside a surrogate
 * pair, which can move the answer by one character; against a threshold of 200
 * that does not matter.
 */
export function bodyDistance(a: string, b: string): number {
  if (a === b) return 0;
  const shorter = Math.min(a.length, b.length);
  let head = 0;
  while (head < shorter && a.charCodeAt(head) === b.charCodeAt(head)) head += 1;
  let tail = 0;
  while (
    tail < shorter - head &&
    a.charCodeAt(a.length - 1 - tail) === b.charCodeAt(b.length - 1 - tail)
  ) {
    tail += 1;
  }
  return Math.max(a.length, b.length) - head - tail;
}

/** The newest snapshot's body, or "" when a document has never been snapshotted.
    "" is the honest base: a first save of 300 characters really is 300
    characters of new text, and should earn the document its first revision. */
async function newestBody(docId: string): Promise<string> {
  const row = await one<{ body: string }>(
    "SELECT body FROM doc_revisions WHERE doc_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
    docId,
  );
  return row?.body ?? "";
}

/**
 * Writes a snapshot unconditionally, then prunes.
 *
 * Used where the caller has already decided the moment is worth keeping — a
 * restore, which is about to replace the current body and must leave a way back
 * to it whatever the gate would have said.
 */
export async function snapshotDoc(
  docId: string,
  title: string,
  body: string,
  at: number,
): Promise<string> {
  const id = uid();
  await run(
    `INSERT INTO doc_revisions (id, doc_id, title, word_count, created_at, body)
     VALUES (?, ?, ?, ?, ?, ?)`,
    id, docId, title, countWords(body), at, body,
  );
  await pruneRevisions(docId, at);
  return id;
}

/**
 * The gate on every server save: snapshot only when the body has moved more
 * than `REVISION_MIN_DIFF` characters from the newest stored *snapshot*.
 *
 * Against the newest snapshot rather than against the previous save, which is
 * the whole point of the rule. Measured save to save, a hundred consecutive
 * fifty-character edits are a hundred changes that never cross 200 and never
 * snapshot at all, and an afternoon of work leaves no history behind it.
 *
 * Returns the new revision's id, or null when the save did not earn one.
 */
export async function snapshotIfChanged(
  docId: string,
  title: string,
  body: string,
  at: number,
): Promise<string | null> {
  const base = await newestBody(docId);
  if (bodyDistance(base, body) <= REVISION_MIN_DIFF) return null;
  return snapshotDoc(docId, title, body, at);
}

/**
 * Both prune rules, composed the way they read: a document keeps its newest
 * fifty snapshots, and no snapshot outlives ninety days.
 *
 * The age sweep is global rather than scoped to this document because that is
 * the query migration 0006's `doc_revisions_created` index exists for, and
 * because a document nobody has opened in a year would otherwise keep its
 * revisions forever — the sweep has to run somewhere, and there is no cron that
 * owns it. It deletes only rows already past the horizon, so on an ordinary save
 * it touches nothing at all.
 *
 * Neither prune can lose a chapter. `docs.body` holds the current text and is
 * untouched here; what a prune costs is an *old shape* of a document.
 */
export async function pruneRevisions(docId: string, at: number): Promise<void> {
  await run(
    `DELETE FROM doc_revisions
      WHERE doc_id = ?
        AND id NOT IN (
          SELECT id FROM doc_revisions
           WHERE doc_id = ?
           ORDER BY created_at DESC, id DESC
           LIMIT ?
        )`,
    docId, docId, REVISION_RETAIN,
  );
  await run("DELETE FROM doc_revisions WHERE created_at < ?", at - REVISION_MAX_AGE_MS);
}

/**
 * A document's history, newest first, without the bodies.
 *
 * The omission is deliberate and is why `body` is the last column in migration
 * 0006: SQLite spills a large text value onto overflow pages, so a select that
 * stops short of it is served from the rows' first pages. A history list that
 * dragged fifty chapter bodies across the wire to render fifty timestamps would
 * be slowest exactly when it is needed most.
 */
export function listRevisions(docId: string): Promise<RevisionSummary[]> {
  return all<RevisionSummary>(
    `SELECT id, title, word_count, created_at FROM doc_revisions
      WHERE doc_id = ? ORDER BY created_at DESC, id DESC`,
    docId,
  );
}

/** One revision, body and all. Restore is this single SELECT and nothing else —
    §4.2's recovery path must not itself be an algorithm that can fail. */
export function readRevision(docId: string, revisionId: string): Promise<Revision | undefined> {
  return one<Revision>(
    "SELECT id, title, word_count, created_at, body FROM doc_revisions WHERE id = ? AND doc_id = ?",
    revisionId, docId,
  );
}
