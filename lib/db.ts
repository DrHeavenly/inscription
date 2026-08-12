import { createClient, type Client, type InValue } from "@libsql/client";
import { mkdirSync } from "node:fs";
import path from "node:path";
// Explicit extension: scripts/ run under Node's type stripping, which resolves
// specifiers literally and will not find an extensionless "./migrate".
import { migrate } from "./migrate.ts";

/**
 * One client for both environments. Locally the URL is a `file:` path, which
 * libSQL serves from disk; on Vercel it is the Turso endpoint. Nothing else in
 * the app has to know which one it is talking to.
 */
export function connectionUrl(): { url: string; authToken?: string } {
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

/**
 * Brings the schema up to date once per process, and only once even under
 * concurrency. The migration runner itself is safe against two processes
 * racing — see lib/migrate.ts — so this memo is an optimisation, not the
 * correctness mechanism.
 */
export function db(): Promise<Client> {
  if (!_ready) {
    const c = rawClient();
    _ready = migrate(c).then(() => c);
  }
  return _ready;
}

/* ————— test seams ————— */

/**
 * A fresh, fully migrated client against `url`, for one test file.
 *
 * Integration tests need their own database each — the module-level `_client`
 * below would otherwise make every test file share one, and a test that deletes
 * a user would break a test running beside it. Pair with `__setClient`.
 */
export async function __createTestDb(url: string): Promise<Client> {
  const client = createClient({ url });
  await migrate(client);
  return client;
}

/** Replaces the process-wide client. Pass `null` to fall back to the real one. */
export function __setClient(client: Client | null): void {
  _client = client;
  _ready = client ? Promise.resolve(client) : null;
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

/**
 * Splits a list of ids into batches small enough to be bound as parameters.
 *
 * SQLite caps the number of host parameters in one statement, so any query that
 * builds an `IN (?, ?, …)` over a set the caller did not choose the size of has
 * to batch. It lives here, with the client, because that limit is a property of
 * the database rather than of any one query — lib/affinity.ts and
 * lib/post-stats.ts had grown their own identical copies of this, which is one
 * batch size to change in two places the next time the limit matters.
 */
export function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * The single clock seam. End-to-end runs pin it through the environment so
 * recency-sensitive output is reproducible; unit tests can swap it outright.
 * Everything that stamps a row goes through here rather than `Date.now()`.
 */
const FIXED_NOW = process.env.INSCRIPTION_FIXED_NOW
  ? Number(process.env.INSCRIPTION_FIXED_NOW)
  : null;

let _now: () => number = FIXED_NOW !== null && Number.isFinite(FIXED_NOW)
  ? () => FIXED_NOW
  : () => Date.now();

export function now(): number {
  return _now();
}

/** Overrides the clock for a test. Pass `null` to restore the default. */
export function __setNow(fn: (() => number) | null): void {
  _now = fn ?? (FIXED_NOW !== null && Number.isFinite(FIXED_NOW) ? () => FIXED_NOW : () => Date.now());
}
