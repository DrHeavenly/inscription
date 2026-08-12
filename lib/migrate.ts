import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { Client } from "@libsql/client";

/**
 * Forward-only, numbered migrations, replacing the `CREATE TABLE IF NOT EXISTS`
 * loop that used to run on every cold start.
 *
 * The old approach could only ever add things. It cannot rename a column,
 * backfill a value, or rewrite a stored preference payload — and all three are
 * needed. A numbered ledger can, because each file runs exactly once and the
 * database records how far it has come.
 *
 * Conventions, all enforced below rather than left to discipline:
 *   · `migrations/NNNN_name.sql`, four digits, lowercase name.
 *   · Versions are unique and applied in ascending order.
 *   · A file that has landed is never edited again; you write the next one.
 *   · Every file is applied inside one transaction, so a failure half way
 *     through leaves the database at the previous version rather than between
 *     two of them.
 */

export type Migration = {
  version: number;
  name: string;
  file: string;
  sql: string;
};

export type MigrateResult = {
  /** Versions this call applied, in the order it applied them. */
  applied: number[];
  /** Versions another process had already applied while this call was running. */
  raced: number[];
  /** The highest version present after the call. */
  version: number;
};

const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export function migrationsDir(): string {
  return path.join(process.cwd(), "migrations");
}

/**
 * Reads and validates the migration set. Throws rather than silently skipping:
 * a mistyped filename that quietly never runs is the failure mode this whole
 * mechanism exists to remove.
 */
export function loadMigrations(dir: string = migrationsDir()): Migration[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (cause) {
    throw new Error(
      `Could not read the migrations directory at ${dir}. On Vercel this means the ` +
        `directory was not traced into the deployment — see outputFileTracingIncludes ` +
        `in next.config.ts.`,
      { cause },
    );
  }

  const out: Migration[] = [];
  for (const name of [...names].sort()) {
    if (name.startsWith(".")) continue;
    const m = FILE_PATTERN.exec(name);
    if (!m) {
      if (name.toLowerCase().endsWith(".sql")) {
        throw new Error(
          `Migration "${name}" is misnamed. Use NNNN_lowercase_name.sql, e.g. 0002_reading_signal.sql.`,
        );
      }
      continue;
    }
    out.push({
      version: Number(m[1]),
      name: m[2],
      file: path.join(dir, name),
      sql: readFileSync(path.join(dir, name), "utf8"),
    });
  }

  out.sort((a, b) => a.version - b.version);
  for (let i = 1; i < out.length; i++) {
    if (out[i].version === out[i - 1].version) {
      throw new Error(
        `Two migrations claim version ${out[i].version}: ` +
          `${path.basename(out[i - 1].file)} and ${path.basename(out[i].file)}.`,
      );
    }
  }
  return out;
}

/**
 * Splits a migration file into statements.
 *
 * Aware of single-quoted strings (with `''` escapes), `--` line comments and
 * block comments, so a semicolon inside a default value or a comment does not
 * split a statement in half. It is deliberately *not* a SQL parser: a `BEGIN
 * … END` trigger body would defeat it. If this repo ever needs a trigger, add
 * it as its own migration file with a single statement in it.
 */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let buf = "";
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];

    if (ch === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      buf += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }

    if (ch === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i);
      i = nl === -1 ? sql.length : nl;
      continue;
    }

    if (ch === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 2;
      continue;
    }

    if (ch === ";") {
      const stmt = buf.trim();
      if (stmt) out.push(stmt);
      buf = "";
      i++;
      continue;
    }

    buf += ch;
    i++;
  }

  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
}

const LEDGER = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL DEFAULT '',
  applied_at INTEGER NOT NULL
)`;

export async function appliedVersions(client: Client): Promise<number[]> {
  await client.execute(LEDGER);
  const res = await client.execute("SELECT version FROM schema_migrations ORDER BY version");
  return res.rows.map((r) => Number((r as unknown as { version: number }).version));
}

/** True when the error is another process having claimed the same version first. */
function isVersionRace(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /UNIQUE constraint failed: schema_migrations\.version/i.test(msg);
}

/**
 * True when another connection holds the write lock.
 *
 * SQLite does not queue writers: the second one is refused outright rather than
 * made to wait. Two Vercel cold starts against one database is precisely that
 * case, so this is a wait-and-retry condition, never a failure.
 */
function isBusy(e: unknown): boolean {
  const code = (e as { code?: string } | null)?.code;
  if (code === "SQLITE_BUSY" || code === "SQLITE_LOCKED") return true;
  const msg = e instanceof Error ? e.message : String(e);
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked/i.test(msg);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function label(m: Migration): string {
  return `${String(m.version).padStart(4, "0")}_${m.name}`;
}

async function applyOne(client: Client, m: Migration): Promise<"applied" | "raced"> {
  const statements = splitStatements(m.sql);
  if (!statements.length) {
    throw new Error(`Migration ${label(m)} contains no statements.`);
  }

  const tx = await client.transaction("write");
  try {
    // The version row is written FIRST, inside the transaction, which makes its
    // primary key the advisory lock: two cold starts racing on the same
    // migration both try to claim the row, exactly one wins, and the loser's
    // transaction rolls back whole rather than half-applying the file.
    //
    // `Date.now()` rather than lib/db's `now()`, and it is the one exception to
    // that rule in the codebase. This module is what `db()` awaits before it
    // will hand anything a client, so importing the clock seam from there would
    // close a cycle around the thing that opens the database. What it stamps is
    // `schema_migrations.applied_at`, read only by `npm run migrate:status` —
    // no page renders it, no query filters on it, and no test pins it, so the
    // seam's purpose, a fixed clock producing reproducible output, is not in
    // play here.
    await tx.execute({
      sql: "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
      args: [m.version, m.name, Date.now()],
    });
    for (const [index, stmt] of statements.entries()) {
      try {
        await tx.execute(stmt);
      } catch (cause) {
        throw new Error(
          `Migration ${label(m)} failed at statement ${index + 1} of ${statements.length}:\n` +
            `${stmt.slice(0, 300)}`,
          { cause },
        );
      }
    }
    await tx.commit();
    return "applied";
  } catch (e) {
    await tx.rollback().catch(() => {});
    if (isVersionRace(e)) return "raced";
    throw e;
  } finally {
    tx.close();
  }
}

/**
 * Applies one migration, waiting out a peer that holds the write lock.
 *
 * Two things can mean "someone else got here first", and they surface
 * differently: losing the race *inside* the transaction is a primary-key
 * conflict, while losing it *before* the transaction opens is SQLITE_BUSY.
 * Both end the same way — the migration is applied once, by somebody.
 */
async function applyWithRetry(
  client: Client,
  m: Migration,
  attempts = 8,
): Promise<"applied" | "raced"> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await applyOne(client, m);
    } catch (e) {
      if (!isBusy(e)) throw e;
      await sleep(25 * 2 ** attempt + Math.floor(Math.random() * 25));
      // The peer may have been applying this very migration.
      if ((await appliedVersions(client)).includes(m.version)) return "raced";
    }
  }
  throw new Error(
    `Migration ${label(m)} could not acquire the write lock after ${attempts} attempts. ` +
      `Another process is holding it, or a previous run left a transaction open.`,
  );
}

/**
 * Applies every migration the database has not yet seen, in order. Safe to call
 * on every cold start and safe to call concurrently.
 */
export async function migrate(
  client: Client,
  opts: { dir?: string } = {},
): Promise<MigrateResult> {
  const migrations = loadMigrations(opts.dir);
  const already = new Set(await appliedVersions(client));

  const applied: number[] = [];
  const raced: number[] = [];
  for (const m of migrations) {
    if (already.has(m.version)) continue;
    const outcome = await applyWithRetry(client, m);
    (outcome === "applied" ? applied : raced).push(m.version);
    already.add(m.version);
  }

  const version = migrations.length ? Math.max(...already, 0) : 0;
  return { applied, raced, version };
}

export type MigrationStatus = {
  version: number;
  files: { version: number; name: string; applied_at: number | null }[];
  pending: number[];
  /** Versions recorded in the database with no file behind them — real drift. */
  orphaned: number[];
};

export async function migrationStatus(
  client: Client,
  opts: { dir?: string } = {},
): Promise<MigrationStatus> {
  const migrations = loadMigrations(opts.dir);
  await client.execute(LEDGER);
  const res = await client.execute(
    "SELECT version, applied_at FROM schema_migrations ORDER BY version",
  );
  const appliedAt = new Map<number, number>();
  for (const row of res.rows) {
    const r = row as unknown as { version: number; applied_at: number };
    appliedAt.set(Number(r.version), Number(r.applied_at));
  }

  const files = migrations.map((m) => ({
    version: m.version,
    name: m.name,
    applied_at: appliedAt.get(m.version) ?? null,
  }));
  const known = new Set(migrations.map((m) => m.version));

  return {
    version: appliedAt.size ? Math.max(...appliedAt.keys()) : 0,
    files,
    pending: files.filter((f) => f.applied_at === null).map((f) => f.version),
    orphaned: [...appliedAt.keys()].filter((v) => !known.has(v)).sort((a, b) => a - b),
  };
}
