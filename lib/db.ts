import { createClient, type Client, type InValue } from "@libsql/client";
import { mkdirSync } from "node:fs";
import path from "node:path";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id            TEXT PRIMARY KEY,
     handle        TEXT NOT NULL UNIQUE,
     password_hash TEXT NOT NULL,
     bio           TEXT NOT NULL DEFAULT '',
     created_at    INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS sessions (
     id         TEXT PRIMARY KEY,
     user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS follows (
     follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     followee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at  INTEGER NOT NULL,
     PRIMARY KEY (follower_id, followee_id)
   )`,
  `CREATE TABLE IF NOT EXISTS series (
     id          TEXT PRIMARY KEY,
     author_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     title       TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     created_at  INTEGER NOT NULL
   )`,
  // visibility: public | unlisted | draft
  `CREATE TABLE IF NOT EXISTS posts (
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
   )`,
  `CREATE INDEX IF NOT EXISTS posts_author  ON posts(author_id)`,
  `CREATE INDEX IF NOT EXISTS posts_pubdate ON posts(published_at DESC)`,
  `CREATE TABLE IF NOT EXISTS post_tags (
     post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
     tag     TEXT NOT NULL,
     PRIMARY KEY (post_id, tag)
   )`,
  `CREATE INDEX IF NOT EXISTS post_tags_tag ON post_tags(tag)`,
  `CREATE TABLE IF NOT EXISTS comments (
     id         TEXT PRIMARY KEY,
     post_id    TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
     author_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     parent_id  TEXT REFERENCES comments(id) ON DELETE CASCADE,
     body       TEXT NOT NULL,
     created_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS comments_post ON comments(post_id)`,
  // kind: held | beautiful | think
  `CREATE TABLE IF NOT EXISTS reactions (
     post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     kind    TEXT NOT NULL,
     PRIMARY KEY (post_id, user_id, kind)
   )`,
  `CREATE TABLE IF NOT EXISTS projects (
     id         TEXT PRIMARY KEY,
     owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     title      TEXT NOT NULL,
     created_at INTEGER NOT NULL
   )`,
  // is_note 0 = in the Content tree, 1 = a Note. parent_id nests within Content.
  `CREATE TABLE IF NOT EXISTS docs (
     id         TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     parent_id  TEXT REFERENCES docs(id) ON DELETE CASCADE,
     title      TEXT NOT NULL,
     body       TEXT NOT NULL DEFAULT '',
     position   INTEGER NOT NULL DEFAULT 0,
     is_note    INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS docs_project ON docs(project_id)`,
  `CREATE TABLE IF NOT EXISTS prefs (
     user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
     json    TEXT NOT NULL DEFAULT '{}'
   )`,
  `CREATE TABLE IF NOT EXISTS account_recovery (
     user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
     recovery_hash TEXT NOT NULL,
     created_at    INTEGER NOT NULL
   )`,
];

/**
 * One client for both environments. Locally the URL is a `file:` path, which
 * libSQL serves from disk; on Vercel it is the Turso endpoint. Nothing else in
 * the app has to know which one it is talking to.
 */
function connectionUrl(): { url: string; authToken?: string } {
  const remote = process.env.TURSO_DATABASE_URL ?? process.env.TURSO_CONNECTION_URL;
  if (remote) {
    return { url: remote, authToken: process.env.TURSO_AUTH_TOKEN };
  }
  if (process.env.VERCEL) {
    throw new Error(
      "Inscription needs TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in the Vercel project. " +
        "A serverless deployment cannot use the local SQLite fallback.",
    );
  }
  const dir = path.join(process.cwd(), "data");
  mkdirSync(dir, { recursive: true });
  return { url: `file:${path.join(dir, "inscription.db")}` };
}

let _client: Client | null = null;
let _ready: Promise<Client> | null = null;

function rawClient(): Client {
  if (!_client) _client = createClient(connectionUrl());
  return _client;
}

/** Applies the schema once per process, and only once even under concurrency. */
export function db(): Promise<Client> {
  if (!_ready) {
    const c = rawClient();
    _ready = (async () => {
      for (const stmt of SCHEMA) await c.execute(stmt);
      return c;
    })();
  }
  return _ready;
}

// libSQL rows are array-like objects; copy each into a plain object so React can
// pass them from Server Components into Client Components.
function plain<T>(row: Record<string, unknown>): T {
  return { ...row } as T;
}

export async function all<T = Record<string, unknown>>(
  sql: string,
  ...params: unknown[]
): Promise<T[]> {
  const c = await db();
  const res = await c.execute({ sql, args: params as InValue[] });
  return res.rows.map((r) => plain<T>(r as unknown as Record<string, unknown>));
}

export async function one<T = Record<string, unknown>>(
  sql: string,
  ...params: unknown[]
): Promise<T | undefined> {
  const rows = await all<T>(sql, ...params);
  return rows[0];
}

export async function run(sql: string, ...params: unknown[]) {
  const c = await db();
  return c.execute({ sql, args: params as InValue[] });
}

export function uid(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

export function now(): number {
  return Date.now();
}
