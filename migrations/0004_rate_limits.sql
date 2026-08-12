-- 0004_rate_limits — the counter table §2.5 asks for, and the three columns
-- `sessions` needs before it can expire anything.
--
-- Forward-only, and safe against the deploy that precedes it: the new table is
-- new, and all three session columns are nullable or defaulted, so the code
-- running before this lands keeps working against the same rows.

-- §2.5's limiter, without Redis. One row per (bucket, key, window) with a
-- counter on it: `bucket` names the action being limited, `key` names whoever
-- is being counted (a handle, a user id, a forwarded address), and
-- `window_start` is the floor of the current period. The primary key is the
-- whole identity of a window, so the increment is a single upsert and two
-- concurrent attempts cannot each read 4 and each write 5.
--
-- The window is fixed rather than sliding. A sliding window needs one row per
-- attempt and a COUNT over a range; a fixed window needs one row per period and
-- an integer. The cost is that an attacker can spend one window's budget at its
-- end and the next at its start; at the limits these buckets use, that is a
-- doubling of a small number, and the limiter is defence in depth rather than
-- the authorisation itself.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket       TEXT NOT NULL,
  key          TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, key, window_start)
);

-- Old windows are dead weight the moment they close. The sweep is a range scan
-- over this index rather than over the table; nothing else reads by time alone.
CREATE INDEX IF NOT EXISTS rate_limits_window ON rate_limits(window_start);

-- §2.5's session hardening. Three columns, each nullable-or-defaulted so this
-- migration rewrites nothing:
--
--   · expires_at   — when this session stops being one. Idle expiry, so every
--                    touch pushes it out; `lib/auth.ts` owns the interval.
--   · last_seen_at — when the session was last used. Also what /account shows,
--                    and what a reader compares against before deciding to sign
--                    every other device out.
--   · user_agent   — the browser string, capped and stored so "sign out
--                    everywhere" can name what it is signing out.
ALTER TABLE sessions ADD COLUMN expires_at INTEGER;
ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER;
ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT '';

-- The backfill, and the reason the columns above are nullable: sessions issued
-- before this migration have no recorded expiry, and the two honest options are
-- to sign every reader out at deploy or to give the sessions the expiry they
-- would have been given at issue. This does the second. Every row therefore
-- carries an expiry from the moment this file lands, and `lib/auth.ts` treats a
-- NULL as expired — a session with no stated end is not a session, and after
-- this statement the only way to produce one is to write the row by hand.
UPDATE sessions
   SET last_seen_at = COALESCE(last_seen_at, created_at),
       expires_at   = COALESCE(expires_at, created_at + 7776000000)
 WHERE expires_at IS NULL OR last_seen_at IS NULL;

-- Every statement that reads or deletes sessions by user rather than by id:
-- rotation on password change, "sign out everywhere", and the account page's
-- list of active sessions. The primary key indexes `id` alone, so each of those
-- was a table scan.
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
