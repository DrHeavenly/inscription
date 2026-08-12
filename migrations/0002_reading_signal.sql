-- 0002_reading_signal — the ledger the affinity feed will eventually read.
--
-- Phase 2 ships the schema long before the ranker exists, because a profile
-- built from behaviour needs weeks of accumulated behaviour to be worth
-- anything. The tables land now so the beacon can start filling them.
--
-- Only what the reading beacon and the library surfaces need is here.
-- `affinity`, `reader_profile`, `feed_seen`, `post_stats`, `mutes` and
-- `series_follows` belong to later phases and get their own migrations; a
-- migration that creates tables nothing writes to yet is a schema no one can
-- verify.

CREATE TABLE IF NOT EXISTS reading_events (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id      TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,   -- glance | partial | read | deep_read
  depth        REAL NOT NULL,
  dwell_ms     INTEGER NOT NULL,
  word_count   INTEGER NOT NULL,
  created_at   INTEGER NOT NULL
);

-- The recompute scans this ledger per active user, so the user index is the
-- one thing standing between the affinity job and a full table scan.
CREATE INDEX IF NOT EXISTS reading_events_user ON reading_events(user_id, created_at DESC);

-- Deduplication, one row per sitting.
--
-- The brief proposes UNIQUE (user_id, post_id, created_at). That index cannot
-- do the job it is named for. `created_at` is epoch milliseconds and the beacon
-- emits on a 30s heartbeat, so every emission carries a distinct timestamp and
-- the constraint never fires: an hour with a chapter open writes 120 rows, each
-- a near-duplicate of the last, and every one of them counts again when the
-- decayed weights are summed. The only collision it actually prevents is two
-- emissions inside the same millisecond — a double-fired `visibilitychange`,
-- which is worth stopping but is not the flooding problem.
--
-- So the uniqueness is over a time bucket instead: one row per reader, per
-- post, per hour. `created_at / 3600000` is integer division in SQLite over an
-- INTEGER column, which makes the bucket the hour number since the epoch. A
-- sitting that straddles the top of an hour writes two rows rather than one;
-- that is the price of an index expression with no state in it, and two rows
-- an hour is bounded where 120 is not.
--
-- An hour is the right grain because nothing downstream can see anything
-- finer. Affinity decays on a 21-day half-life (§3.3) and display recency on a
-- 3-day one (§3.4); at those scales the difference between two events 30
-- seconds apart and one event is noise, while the difference between one read
-- and 120 of them is the entire score.
--
-- This makes the beacon's insert an upsert, which is still the single statement
-- §3.6 budgets for. Its conflict target must repeat this expression exactly —
-- `ON CONFLICT (user_id, post_id, created_at / 3600000)` — and it should carry
-- depth and dwell forward with `max()`, since a sitting's signal only ever
-- grows and a heartbeat sent while the reader is scrolled back up must not
-- demote a read to a glance.
CREATE UNIQUE INDEX IF NOT EXISTS reading_events_sitting
  ON reading_events(user_id, post_id, created_at / 3600000);

-- Current progress, one row per (user, post). Upserted by the beacon.
CREATE TABLE IF NOT EXISTS reading_progress (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id     TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  depth       REAL NOT NULL DEFAULT 0,
  dwell_ms    INTEGER NOT NULL DEFAULT 0,
  finished    INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, post_id)
);

CREATE INDEX IF NOT EXISTS reading_progress_user ON reading_progress(user_id, updated_at DESC);

-- Bookmarks are a deliberate act, not a measurement: the reader's own list,
-- and one of the strongest inputs the profile will have. A composite primary
-- key makes the bookmark idempotent — tapping twice cannot produce two rows —
-- and the secondary index serves /library, which reads one user's bookmarks
-- newest first and never queries by post.
CREATE TABLE IF NOT EXISTS bookmarks (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, post_id)
);

CREATE INDEX IF NOT EXISTS bookmarks_user ON bookmarks(user_id, created_at DESC);
