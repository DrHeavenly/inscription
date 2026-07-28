import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  handle        TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  bio           TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS follows (
  follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (follower_id, followee_id)
);

CREATE TABLE IF NOT EXISTS series (
  id          TEXT PRIMARY KEY,
  author_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);

-- visibility: public | unlisted | draft
CREATE TABLE IF NOT EXISTS posts (
  id               TEXT PRIMARY KEY,
  author_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  series_id        TEXT REFERENCES series(id) ON DELETE SET NULL,
  part_no          INTEGER,
  title            TEXT NOT NULL,
  body             TEXT NOT NULL,
  note             TEXT NOT NULL DEFAULT '',
  genre            TEXT NOT NULL DEFAULT '',
  visibility       TEXT NOT NULL DEFAULT 'public',
  comments_enabled INTEGER NOT NULL DEFAULT 1,
  word_count       INTEGER NOT NULL DEFAULT 0,
  published_at     INTEGER,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS posts_author  ON posts(author_id);
CREATE INDEX IF NOT EXISTS posts_pubdate ON posts(published_at DESC);

CREATE TABLE IF NOT EXISTS post_tags (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  tag     TEXT NOT NULL,
  PRIMARY KEY (post_id, tag)
);
CREATE INDEX IF NOT EXISTS post_tags_tag ON post_tags(tag);

CREATE TABLE IF NOT EXISTS comments (
  id         TEXT PRIMARY KEY,
  post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  author_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id  TEXT REFERENCES comments(id) ON DELETE CASCADE,
  body       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_post ON comments(post_id);

-- kind: held | beautiful | think
CREATE TABLE IF NOT EXISTS reactions (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind    TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id, kind)
);

CREATE TABLE IF NOT EXISTS projects (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- is_note 0 = in the Content tree, 1 = a Note. parent_id nests within Content.
CREATE TABLE IF NOT EXISTS docs (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id  TEXT REFERENCES docs(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL DEFAULT '',
  position   INTEGER NOT NULL DEFAULT 0,
  is_note    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS docs_project ON docs(project_id);

CREATE TABLE IF NOT EXISTS prefs (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  json    TEXT NOT NULL DEFAULT '{}'
);
`;

let _db: DatabaseSync | null = null;

export function db(): DatabaseSync {
  if (_db) return _db;
  const dir = path.join(process.cwd(), "data");
  mkdirSync(dir, { recursive: true });
  _db = new DatabaseSync(path.join(dir, "lede.db"));
  _db.exec(SCHEMA);
  return _db;
}

// node:sqlite hands back null-prototype objects, which React refuses to pass
// from a Server Component into a Client Component. Copy each row into a plain
// object once, here, so callers never have to think about it.
export function all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
  const rows = db().prepare(sql).all(...(params as never[]));
  return rows.map((r) => ({ ...r })) as T[];
}

export function one<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined {
  const row = db().prepare(sql).get(...(params as never[]));
  return row === undefined ? undefined : ({ ...row } as T);
}

export function run(sql: string, ...params: unknown[]) {
  return db().prepare(sql).run(...(params as never[]));
}

export function uid(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

export function now(): number {
  return Date.now();
}
