-- 0006_editor — the schema behind §4.2's promise that a writer never loses
-- words, plus the one column §2.2's scheduled publishing needs before anything
-- can write it.
--
-- Forward-only and safe against the deploy that precedes it: two ADD COLUMNs
-- with defaults that make every existing row already correct, one new table,
-- and three indexes. Nothing running today reads or writes any of it, which is
-- §5.4's rule — add the column in the deploy before the one that writes it.
--
-- No triggers. Retention and pruning are the writer's job, in code that a test
-- can call directly; lib/migrate.ts's splitter cannot parse a BEGIN … END body
-- anyway, so a trigger here would fail at statement one.

-- §4.2's optimistic concurrency. Two tabs open on one chapter is not an edge
-- case, it is Tuesday: a writer opens /write on the desktop, opens it again to
-- check a name in another scene, types in both. Without this column the second
-- save silently overwrites the first, and the words that vanish are the ones
-- the writer was not looking at.
--
-- The column only works if the check rides the write. `saveDoc` must do the
-- compare and the swap in one statement —
--
--     UPDATE docs SET title = ?, body = ?, updated_at = ?, version = version + 1
--      WHERE id = ? AND version = ?
--
-- — and read the affected-row count: 1 is a clean save, 0 is a stale
-- `baseVersion`, on which the action returns the server's body and the editor
-- raises the conflict bar rather than clobbering. Reading the version first and
-- then updating is the same bug with more steps; between the two round trips to
-- Turso the other tab can land its save.
--
-- 0 for every existing row is the honest starting point. A document that has
-- never been saved through the versioned path is at version 0, the editor loads
-- 0 as its `baseVersion`, and the first save takes it to 1. No backfill.
ALTER TABLE docs ADD COLUMN version INTEGER NOT NULL DEFAULT 0;

-- §4.3's revision history. A snapshot on every server save whose body differs
-- from the newest stored snapshot by more than 200 characters; 50 kept per doc;
-- swept at 90 days. Restore writes a new revision rather than overwriting one,
-- so history is append-only from the writer's side as well as the schema's.
--
-- WHOLE BODIES, NOT DIFFS. The decision, and why:
--
-- A diff chain is a linked list in which every revision depends on every
-- earlier one. That is a poor shape for a table whose entire purpose is to be
-- readable on the worst day a writer has — and it interacts badly with the two
-- prune rules this feature ships with, because both delete from the *old* end,
-- which in a chain is the base everything else is expressed against. Keeping
-- the chain valid through a prune means rewriting rows to re-base them, and a
-- rewrite of the history table is exactly the operation this table exists to
-- make unnecessary. One bad link — a differ bug, a half-written row, a base
-- pruned by a sweep that ran between two saves — and every revision after it is
-- unreadable, silently, until someone reaches for it.
--
-- Whole bodies make restore a single SELECT. The moment a writer opens revision
-- history is the moment they have already lost something; the recovery path
-- must not itself be an algorithm that can fail.
--
-- The storage is affordable because of the shape of this schema and of the 200-
-- character gate. Revisions are per *doc*, and a doc here is a chapter or a
-- scene in the tree, not a novel: 50 snapshots of a 5,000-word chapter is about
-- 1.5MB. The gate means a snapshot costs 200 characters of net change, not a
-- keystroke, so 50 rows span a real revision history rather than an afternoon.
-- The pathological case is honest and worth naming — a writer who keeps a whole
-- novel in one doc, at LIMITS.body's 500,000-character ceiling, revised 50
-- times, is 25MB. If that ever hurts, the fixes are a minimum interval between
-- snapshots and a lower retention count, both of which are numbers in the
-- writer's code. That is the other half of the argument: whole bodies keep the
-- retention policy tunable without a migration, where a diff chain would bake
-- it into the storage format.
--
-- What this table is not: the only copy. `docs.body` always holds the current
-- text, and §4.2's localStorage mirror holds the uncommitted keystrokes. A
-- revision is a way back to an earlier draft, so pruning it can lose an old
-- shape of a chapter but can never lose the chapter.
--
-- `title` is stored with the body because a document is both, and restoring a
-- body under a title that was changed two days later hands the writer a scene
-- labelled as something else. It is 200 characters against a body measured in
-- tens of thousands.
--
-- `body` is deliberately the last column. SQLite stores a row's values in
-- declared order and spills a large text value onto overflow pages; every
-- column declared after it therefore sits past that spill. The history list
-- reads `id, doc_id, title, word_count, created_at` and never selects the body,
-- so with `body` last the whole list is served from the rows' first pages.
CREATE TABLE IF NOT EXISTS doc_revisions (
  id         TEXT PRIMARY KEY,
  doc_id     TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
  title      TEXT NOT NULL DEFAULT '',
  word_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  body       TEXT NOT NULL DEFAULT ''
);

-- Three questions, one index, all of them "this doc, newest first".
--
--   · The gate on every server save: fetch the newest revision for this doc and
--     compare its body against the incoming one. Note that the comparison is
--     against the last *snapshot*, not against the last save — measured against
--     the last save, a hundred consecutive 50-character edits are a hundred
--     changes that never cross 200 and never snapshot at all, and the writer's
--     afternoon of work has no history behind it.
--   · The history list itself, and the restore that reads one row from it.
--   · The retain-50 prune: delete this doc's rows outside the newest 50.
--
-- The primary key cannot serve any of them — it is ordered by a uid — and
-- `doc_id` is a foreign key that appears in every one of those WHERE clauses,
-- so it gets an index by the standing rule. It also covers the cascade when a
-- doc is deleted. Ordering by `created_at DESC` and breaking ties on `id` keeps
-- the list total, which matters for the prune: an unstable sort could keep 50
-- rows and delete a different 50 on the next pass.
CREATE INDEX IF NOT EXISTS doc_revisions_doc ON doc_revisions(doc_id, created_at DESC);

-- The 90-day sweep, which is the one query that is not about a single doc:
-- `DELETE FROM doc_revisions WHERE created_at < ?`. The composite index above
-- leads with `doc_id` and so cannot serve it — the same shape as `feed_seen` in
-- 0005, where EXPLAIN QUERY PLAN said SCAN and this index turned it into
-- SEARCH … (created_at<?), touching only the rows about to go.
--
-- Age and count are separate rules and they compose the way you would expect:
-- a doc last touched a year ago loses its revisions entirely, and afterwards
-- looks exactly like a doc that was never snapshotted. That is acceptable
-- precisely because `docs.body` is untouched by either prune.
CREATE INDEX IF NOT EXISTS doc_revisions_created ON doc_revisions(created_at);

-- §2.2's scheduled publishing, added now and written in Phase 6b, per §5.4's
-- rule about the deploy that adds a column never being the one that writes it.
-- NULL means "not scheduled", which is every post that exists today, so there
-- is nothing to backfill. The column is a wish, not a state: the post stays a
-- draft, invisible under `lib/visibility.ts`'s existing rules, until the cron
-- flips `visibility` and sets `published_at`. Nothing about who may read a post
-- changes here.
ALTER TABLE posts ADD COLUMN publish_at INTEGER;

-- The cron's only query is "which drafts are due", which is a WHERE on a column
-- that is NULL for almost every row on the platform. A plain index would carry
-- an entry for every post ever written in order to find the handful that are
-- scheduled; the partial index holds only the scheduled ones, so it stays the
-- size of the pending queue rather than the size of the corpus.
--
-- The planner will only use it if the query repeats the predicate, so the cron
-- must say `WHERE publish_at IS NOT NULL AND publish_at <= ?` even though the
-- second half implies the first. Dropping the `IS NOT NULL` is a full scan of
-- `posts` every minute, and it will not look like a bug from the outside.
CREATE INDEX IF NOT EXISTS posts_publish_at ON posts(publish_at) WHERE publish_at IS NOT NULL;
