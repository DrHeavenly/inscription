-- 0005_affinity — the four ranking tables §3.2 holds back, plus the two things
-- §3.6 asks the cron to do and never writes down.
--
-- 0002 and 0003 both said these tables belong to a later phase because a table
-- nothing writes to is a table no test can verify. This is that phase: the
-- ranker, the candidate pools and `/api/cron/affinity` land on top of this file,
-- so the tables arrive with the code that fills them.
--
-- Forward-only and safe against the deploy that precedes it: every statement
-- either creates something new or adds an index to an existing table. Nothing
-- running today reads or writes any of it.

-- The profile, one row per (user, dimension, key), holding decayed weight
-- rather than counts: score = Σ w(event) · 2^(−age_days / 21) over §3.1's
-- ledger. Because the decay is exponential the score is incrementally
-- maintainable — a stored score can be carried forward to a new instant by
-- multiplying it by 2^(−Δ_days / 21) and then adding the new events decayed to
-- that same instant — which is the whole reason `updated_at` is a column and
-- not a convenience. It is the timestamp the stored score is expressed
-- relative to, so a recompute that ignores it double-counts the decay.
--
-- `key` is polymorphic — a tag string, a user id, a series id, or a genre,
-- named by `dimension` — so like `mutes.value` it cannot be a foreign key.
-- Nothing breaks when its referent disappears: an affinity row for a deleted
-- author stops matching any post, and the next recompute drops it anyway,
-- because deleting the user cascaded their posts and therefore the reading
-- events those scores were derived from.
CREATE TABLE IF NOT EXISTS affinity (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dimension   TEXT NOT NULL,   -- tag | author | series | genre
  key         TEXT NOT NULL,
  score       REAL NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, dimension, key)
);

-- §3.6 budgets one affinity fetch per feed render, and §3.4 spends it on the
-- reader's top 12 tags and top 8 authors. That query is "this user, this
-- dimension, highest score first, stop early", which the primary key cannot
-- serve: it is ordered by `key`, which is a tag name. This index puts the rows
-- in score order within each dimension, so the fetch is a partial index scan
-- rather than a sort of everything the reader has ever touched. It also gives
-- the §3.3 normalization its denominator — max(score) over a (user, dimension)
-- is this index's first row — without a second aggregate query.
CREATE INDEX IF NOT EXISTS affinity_lookup ON affinity(user_id, dimension, score DESC);

-- The scalars §3.3 derives from the same ledger, and the one row §3.6 allows
-- the feed to read per render. `signal_mass` is the sum of decayed weights and
-- is what §3.5 divides by 40 to get `trust`; a reader with no row at all is
-- `trust = 0`, which is the correct cold-start answer, so the recompute may
-- insert lazily and the feed must treat a missing row as zeros rather than as
-- an error.
--
-- `last_processed_at` is §3.6's mitigation (b), the watermark that makes the
-- recompute incremental. Without it the affinity job re-reads a user's entire
-- history every fifteen minutes, which is the thing §3.6 names as what breaks
-- first at 5M events. With it, a run folds only `reading_events` with
-- `created_at >= last_processed_at` into the carried-forward score above.
--
-- It is deliberately a second timestamp rather than a reuse of `computed_at`,
-- and the two answer different questions: `computed_at` is when the row was
-- last written, for display and for staleness; `last_processed_at` is how far
-- through the ledger the arithmetic has got. Setting the watermark to the
-- instant of the run would be wrong for a reason particular to this schema.
-- 0002 made a `reading_events` row a *sitting* rather than an emission — one
-- row per reader, per post, per hour, upserted with `max()` — so a row inside
-- the hour bucket that is still open can still grow: a reader who is at 30%
-- now will be at 100% in forty minutes, and the row's `created_at` will not
-- move when they get there. A watermark placed at "now" would consume that row
-- at its `partial` weight and never look at it again.
--
-- So the cron advances this only as far as the start of the currently open
-- bucket — `(now / 3600000) * 3600000` — and processes the half-open range
-- `[last_processed_at, that boundary)`. Every row in a closed bucket is final,
-- because a later emission for the same reader and post lands in a different
-- bucket and therefore a different row, so each sitting is folded in exactly
-- once at its final weight. A run that happens twice within one hour simply
-- has an empty range to do, which is the right amount of work.
--
-- Mitigation (c) — per-day rollups of the ledger, decaying those instead of the
-- events — stays documented and unbuilt, as §3.6 instructs. It is what to reach
-- for if the incremental range itself grows too large to scan, which needs a
-- single user to be reading more than a few hundred distinct works a day.
CREATE TABLE IF NOT EXISTS reader_profile (
  user_id           TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  median_words      INTEGER NOT NULL DEFAULT 0,
  reads_30d         INTEGER NOT NULL DEFAULT 0,
  finish_rate       REAL NOT NULL DEFAULT 0,
  signal_mass       REAL NOT NULL DEFAULT 0,  -- total decayed weight; drives cold-start blending
  computed_at       INTEGER NOT NULL DEFAULT 0,
  last_processed_at INTEGER NOT NULL DEFAULT 0
);

-- Session-scoped dedup, so a post the reader has already been shown does not
-- come back on the next page. The pair is the primary key, which makes the
-- write idempotent and serves the only read there is — "what has this reader
-- already seen", filtered by `user_id`, the leading column.
--
-- `post_id` gets no index of its own, matching `bookmarks` in 0002: nothing
-- asks this table a question about a post, and the only statement that would
-- want one is the cascade from deleting a post, which is rare and bounded.
CREATE TABLE IF NOT EXISTS feed_seen (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  seen_at    INTEGER NOT NULL,
  PRIMARY KEY (user_id, post_id)
);

-- §3.6's other sweep: `feed_seen` older than 24 hours, every fifteen minutes.
-- The primary key is ordered by user, so `WHERE seen_at < ?` had no index to
-- use and EXPLAIN QUERY PLAN said `SCAN feed_seen` — over the widest table in
-- this file, since it grows as readers × posts shown. With this index the same
-- delete plans as `SEARCH feed_seen USING INDEX feed_seen_seen_at (seen_at<?)`,
-- touching only the rows it is about to remove.
CREATE INDEX IF NOT EXISTS feed_seen_seen_at ON feed_seen(seen_at);

-- The denormalized quality signals, so the feed does not pay for a correlated
-- subquery per candidate. §3.6 is explicit that this table is the reason
-- `POST_SELECT`'s two subqueries must become a join on feed paths, and that
-- nothing on the write path may recompute it: the beacon writes its two
-- statements and stops, the cron does the arithmetic.
--
-- `finish_rate` defaults to 0 here and that is not §3.5's cold-start grace. A
-- DDL default cannot know the platform median, and a first post with no reads
-- must not be ranked as if nobody finished it, so the substitution — median
-- until the post has 10 reads, real numbers after — belongs in the scorer,
-- where the median is in hand and the rule is testable. `reads` is what the
-- scorer checks to decide which of the two it is looking at.
--
-- No secondary index yet. §3.4's quality pool wants the highest `finish_rate`
-- with at least 10 reads over the last 14 days, and which side of that join
-- should drive it depends on the corpus: `posts_pubdate` already narrows to 14
-- days, and whether that is cheaper than an index on this table's
-- `(finish_rate DESC, reads)` is a question for the fixture harness rather than
-- for a guess made before the pool is written.
CREATE TABLE IF NOT EXISTS post_stats (
  post_id       TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
  reactions     INTEGER NOT NULL DEFAULT 0,
  comments      INTEGER NOT NULL DEFAULT 0,
  reads         INTEGER NOT NULL DEFAULT 0,
  finishes      INTEGER NOT NULL DEFAULT 0,
  finish_rate   REAL NOT NULL DEFAULT 0,
  computed_at   INTEGER NOT NULL DEFAULT 0
);

-- The prune index 0002 left for whoever wrote the cron, which is this file.
--
-- §3.2 makes `reading_events` append-only and pruned to 180 days, and §3.6 puts
-- that prune in the same fifteen-minute job as the recompute. `DELETE FROM
-- reading_events WHERE created_at < ?` is keyed on `created_at` alone, and
-- neither existing index starts there: `reading_events_user` leads with
-- `user_id` and `reading_events_sitting` with `user_id, post_id`. EXPLAIN QUERY
-- PLAN against the schema as it stood at 0004 confirmed the cost —
--
--     EXPLAIN QUERY PLAN DELETE FROM reading_events WHERE created_at < ?;
--     `--SCAN reading_events
--
-- — a full scan of the largest table on the platform, ninety-six times a day,
-- to delete nothing at all on almost every run. With this index the same
-- statement plans as `SEARCH reading_events USING INDEX reading_events_created
-- (created_at<?)`, which walks only the doomed rows.
--
-- The same index serves the other half of the job. Recomputing `post_stats`
-- for posts touched since the last run is `WHERE created_at >= ? GROUP BY
-- post_id`, the same range read from the other end. The grouping still costs a
-- temporary B-tree — this index orders by time, not by post — but it is built
-- over one fifteen-minute window of events rather than over the ledger.
-- Finding which users to recompute at all does not need this index; that one
-- is a covering scan of `reading_events_user`.
CREATE INDEX IF NOT EXISTS reading_events_created ON reading_events(created_at);
