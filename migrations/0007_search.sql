-- 0007_search — full-text search over titles, bodies and comments (§2.2).
--
-- A standalone FTS5 table rather than an external-content one. External content
-- is the smaller index, but it stays in step with `posts` only through triggers,
-- and lib/migrate.ts splits statements on semicolons outside strings and
-- comments — a BEGIN ... END trigger body would be torn in half. Rather than
-- teach the runner to parse SQL for one feature, the index is written from
-- application code (lib/search.ts) on the same paths that write the row, and can
-- be rebuilt from scratch by the cron. The cost is storing the text twice; the
-- gain is that the only way to desynchronise is a code path that forgets to
-- call, which is a thing a test can catch and a trigger's absence is not.
--
-- `porter unicode61` stems English, so a reader searching "walking" finds
-- "walked" — the behaviour anyone who has used a search box expects. `post_id`
-- is UNINDEXED because it is carried to join back with, never matched against.

CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(
  post_id UNINDEXED,
  title,
  body,
  tokenize='porter unicode61'
);

CREATE VIRTUAL TABLE IF NOT EXISTS comments_fts USING fts5(
  comment_id UNINDEXED,
  post_id UNINDEXED,
  body,
  tokenize='porter unicode61'
);

-- Lets the cron and the backfill find posts whose text changed since the index
-- was last rebuilt, without scanning every row.
CREATE INDEX IF NOT EXISTS posts_updated ON posts(updated_at);
