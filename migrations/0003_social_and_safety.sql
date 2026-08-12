-- 0003_social_and_safety — everything Phases 3 and 4 write to.
--
-- One file rather than two because the two phases are internally parallel
-- (§2.6): notifications land at the same time as blocks, and an agent building
-- reading lists must not have to wait on an agent building the report queue.
-- Splitting them would only mean two files racing for the next version number.
--
-- Forward-only, and safe against the deploy that precedes it: every statement
-- either creates something new or adds a column with a default, so the code
-- running before this migration lands continues to work unchanged. Nothing is
-- written to these columns until the phase that owns them ships (§5.4).
--
-- The ranking tables — `affinity`, `reader_profile`, `feed_seen`, `post_stats`
-- — are deliberately still absent. They belong to Phase 5 and nothing writes to
-- them yet; a table no code touches is a table no test can verify.

-- §2.4. Every row here is one human addressing one person: a comment, a reply,
-- a mention, a publication by someone this user chose to follow. Reactions and
-- new followers are absent by design and there is no `kind` for a milestone, a
-- digest, or a re-engagement nudge — the vocabulary is the enforcement.
--
-- actor_id, post_id and comment_id are all nullable because not every kind has
-- all three: a scheduled publication has no actor, and a moderation notice may
-- have neither actor nor comment.
CREATE TABLE IF NOT EXISTS notifications (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,        -- comment | reply | mention | publish | series_part | scheduled | moderation
  actor_id   TEXT REFERENCES users(id) ON DELETE CASCADE,
  post_id    TEXT REFERENCES posts(id) ON DELETE CASCADE,
  comment_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
  read_at    INTEGER,
  created_at INTEGER NOT NULL
);

-- Serves both readers of this table: /notifications reads one user's rows
-- newest first, and the header's unread count filters the same leading column.
-- The count scans one user's recent rows rather than the table.
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, created_at DESC);

-- §3.2, unchanged. Muting is the soft control: it removes a tag, author or
-- series from ranking (§3.7) without hiding anything the reader navigates to
-- directly. `value` is a tag string, a user id or a series id depending on
-- `kind`, so like `reports.target_id` below it cannot be a foreign key.
-- Nothing breaks when its referent disappears: a mute on a deleted series
-- simply stops matching anything.
CREATE TABLE IF NOT EXISTS mutes (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,   -- tag | author | series
  value      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, value)
);

-- §3.2, unchanged. Serial readers follow the work, not only its author.
CREATE TABLE IF NOT EXISTS series_follows (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  series_id  TEXT NOT NULL REFERENCES series(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, series_id)
);

-- The primary key answers "what does this reader follow"; publishing a new part
-- asks the opposite question — "who follows this series" — and would otherwise
-- scan the table once per publication.
CREATE INDEX IF NOT EXISTS series_follows_series ON series_follows(series_id);

-- §2.5. Reporting.
--
-- target_type/target_id is a polymorphic reference and therefore cannot be a
-- real foreign key: SQLite's REFERENCES names exactly one table, and a report
-- may point at a post, a comment or a user. Integrity is maintained in three
-- places instead of one:
--
--   · On write. The reporting action accepts target_type only from the fixed
--     set below, and confirms the target row exists — and is visible to the
--     reporter — before inserting. A report can never be filed against an id
--     that was never there.
--   · On read. The moderation queue resolves each target with a LEFT JOIN
--     chosen by target_type, so a missing row yields NULL rather than an error.
--   · On deletion. Nothing cascades, deliberately. Deleting a user cascades to
--     their posts and comments, which leaves reports about them dangling — and
--     that is the correct outcome: the report is the record that a complaint
--     was made and how it was handled, and it must outlive the content it was
--     about, or deleting your own post would erase the evidence against it. The
--     queue renders a dangling report as "target removed" and it can still be
--     resolved; it simply has nothing left to act on.
--
-- reason is a short slug from a fixed list in the action; detail is the
-- reporter's own words. status: open | resolved | dismissed. Reports never
-- notify the reported party until a moderator acts.
CREATE TABLE IF NOT EXISTS reports (
  id          TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL,   -- post | comment | user
  target_id   TEXT NOT NULL,
  reason      TEXT NOT NULL,
  detail      TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'open',
  created_at  INTEGER NOT NULL,
  resolved_at INTEGER,
  resolver_id TEXT REFERENCES users(id) ON DELETE SET NULL
);

-- The queue's only query: open reports, oldest first, so nothing rots at the
-- bottom of the list. Ascending because that is how the page reads it; SQLite
-- can walk this index backwards if a resolved-history view ever wants DESC.
CREATE INDEX IF NOT EXISTS reports_queue ON reports(status, created_at);

-- Opening a post or a comment in moderation shows every report against it, and
-- the same lookup stops one person filing the same complaint twice.
CREATE INDEX IF NOT EXISTS reports_target ON reports(target_type, target_id);

-- reporter_id is checked before every insert — both for that duplicate check
-- and to rate-limit someone using the report queue as a weapon. resolver_id
-- gets no index: it is written once and never selected on.
CREATE INDEX IF NOT EXISTS reports_reporter ON reports(reporter_id, created_at DESC);

-- §2.5. Blocking is the hard control, and it is not symmetric with muting: a
-- block removes the blocked user's posts and comments from every one of the
-- blocker's surfaces and prevents them replying. The pair is the primary key,
-- so blocking twice cannot produce two rows.
CREATE TABLE IF NOT EXISTS blocks (
  blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);

-- The reverse direction is asked as often as the forward one, and by hotter
-- code. "Who have I blocked" runs on the account page; "who has blocked me"
-- runs on every feed, every post page and every attempt to comment, because a
-- block hides the blocker from the blocked as well. The primary key only
-- indexes the first column, so without this the common case is a table scan.
-- Both columns are in the index, which lets either question be answered from
-- the index alone.
CREATE INDEX IF NOT EXISTS blocks_blocked ON blocks(blocked_id, blocker_id);

-- §2.5. Moderator rights. A column rather than a table because the alternative
-- is a role system nothing else needs, and 0 for everyone is the honest
-- default: `/studio/moderation` is gated on this and grants itself to no one.
ALTER TABLE users ADD COLUMN is_moderator INTEGER NOT NULL DEFAULT 0;

-- §2.5. Content warnings are authorial courtesy, not moderation, which is why
-- they live on the post and are written by its author. Empty means no warning,
-- so every existing post is correct without a backfill. cw_spoiler_safe records
-- the author's judgement that the warning can be shown in full on a feed row
-- without spoiling the work; when it is 0 the reader sees only that a warning
-- exists until they open the post.
ALTER TABLE posts ADD COLUMN content_warning TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN cw_spoiler_safe INTEGER NOT NULL DEFAULT 0;

-- §2.2, "Playlists → reading lists". The reader's counterpart to a series: a
-- series is curated by the author of its parts, a list is curated by whoever
-- reads them, and it may gather work by anyone.
--
-- visibility reuses the post vocabulary as far as it carries. `public` and
-- `unlisted` mean exactly what they mean on a post — listed everywhere, or
-- reachable only by its URL — which is what makes `/list/[id]` visibility-gated
-- in the same way `/s/[id]` is. `draft` does not carry over; a list is never
-- half-written, it is simply nobody's business but its owner's, so the third
-- value is `private`. It is also the default: a list that has just been made
-- has nothing in it yet, and the safe state is the one that leaks nothing if a
-- later caller forgets to pass a visibility.
CREATE TABLE IF NOT EXISTS reading_lists (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility  TEXT NOT NULL DEFAULT 'private',   -- public | unlisted | private
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- /library and the profile's Reading lists tab both read one owner's lists,
-- most recently touched first.
CREATE INDEX IF NOT EXISTS reading_lists_owner ON reading_lists(owner_id, updated_at DESC);

-- The membership rows.
--
-- The primary key is (list_id, post_id), not (list_id, position). Both spellings
-- would be unique, but only this one states the rule that matters: a list must
-- not hold the same post twice. Keying on position would permit a duplicate at
-- two positions while making reordering a fight with the constraint — every
-- swap would have to pass through a temporary value to avoid colliding with the
-- row it is trading places with. With position an ordinary column, a reorder is
-- an UPDATE of a plain integer, and gaps or ties in it are harmless because the
-- ordering below breaks them on added_at.
CREATE TABLE IF NOT EXISTS reading_list_items (
  list_id  TEXT NOT NULL REFERENCES reading_lists(id) ON DELETE CASCADE,
  post_id  TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  note     TEXT NOT NULL DEFAULT '',
  added_at INTEGER NOT NULL,
  PRIMARY KEY (list_id, post_id)
);

-- The list page's own ORDER BY. The primary key cannot serve it: it is ordered
-- by post id, which is arbitrary.
CREATE INDEX IF NOT EXISTS reading_list_items_order
  ON reading_list_items(list_id, position, added_at);

-- "Which of my lists is this post already in", asked by the save control on
-- every post page, and the only query that reaches this table by post.
CREATE INDEX IF NOT EXISTS reading_list_items_post ON reading_list_items(post_id);
