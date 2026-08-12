/**
 * Dumps a libSQL database to a plain .sql file, and restores one from it.
 *
 *   npm run backup                          dump the configured database
 *   npm run backup -- --out path.sql        dump somewhere specific
 *   npm run backup -- --restore path.sql --into file:data/scratch.db
 *
 * The dump is ordinary SQL — schema then rows — so it can be replayed into any
 * SQLite or libSQL database, inspected in a text editor, and diffed. That
 * matters more than compactness: a backup you cannot read is a backup you do
 * not trust.
 *
 * Reading production requires its credentials, which .env.local deliberately no
 * longer exports. Pass them for the one command:
 *
 *   TURSO_DATABASE_URL=… TURSO_AUTH_TOKEN=… npm run backup
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createClient, type Client } from "@libsql/client";
import { connectionUrl } from "../lib/db.ts";
import { splitStatements } from "../lib/migrate.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

/** SQLite literal for any value libSQL can hand back. */
function literal(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "bigint") return String(v);
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
    const bytes = new Uint8Array(v instanceof ArrayBuffer ? v : (v as ArrayBufferView).buffer);
    return `X'${Buffer.from(bytes).toString("hex")}'`;
  }
  return `'${String(v).replace(/'/g, "''")}'`;
}

async function objects(client: Client, type: "table" | "index") {
  const res = await client.execute(
    `SELECT name, sql FROM sqlite_master
      WHERE type = ? AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL
      ORDER BY name`,
    [type],
  );
  return res.rows.map((r) => r as unknown as { name: string; sql: string });
}

async function dump(client: Client, target: string, out: string) {
  const tables = await objects(client, "table");
  const indexes = await objects(client, "index");

  // Schema first, then every row, then the indexes.
  //
  // Not merely tidy: tables come back from sqlite_master alphabetically, so
  // interleaving each table's rows after its own CREATE would insert `comments`
  // before `users` and `posts` exist and every foreign key would reject it.
  // Restoring also disables foreign keys for the duration, because no ordering
  // of the data survives a genuine cycle.
  const lines: string[] = [
    `-- Inscription backup`,
    `-- source: ${target.replace(/\?.*$/, "")}`,
    `-- taken:  ${new Date().toISOString()}`,
    `-- tables: ${tables.length}`,
    `--`,
    `-- Restore with:  npm run backup -- --restore <this file> --into file:data/name.db`,
    ``,
    `PRAGMA foreign_keys = OFF;`,
    ``,
  ];

  for (const t of tables) lines.push(`${t.sql};`);
  lines.push(``);

  let total = 0;
  for (const t of tables) {
    const rows = await client.execute(`SELECT * FROM "${t.name}"`);
    const cols = rows.columns.map((c) => `"${c}"`).join(", ");
    for (const row of rows.rows) {
      const values = rows.columns
        .map((c) => literal((row as unknown as Record<string, unknown>)[c]))
        .join(", ");
      lines.push(`INSERT INTO "${t.name}" (${cols}) VALUES (${values});`);
    }
    total += rows.rows.length;
    console.log(`  ${t.name.padEnd(20)} ${String(rows.rows.length).padStart(6)} rows`);
  }

  lines.push(``);
  for (const i of indexes) lines.push(`${i.sql};`);
  lines.push(``, `PRAGMA foreign_keys = ON;`, ``);

  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, lines.join("\n"));
  console.log(`\n${tables.length} tables, ${total} rows -> ${out}`);
  return { tables: tables.length, rows: total };
}

async function restore(file: string, into: string) {
  const sql = readFileSync(file, "utf8");
  const client = createClient({ url: into });

  // Foreign keys stay off for the whole replay. SQLite reports a reference to a
  // not-yet-created table as "no such table", so a single out-of-order INSERT
  // aborts the restore — and a backup that cannot be restored is not a backup.
  await client.execute("PRAGMA foreign_keys = OFF");
  try {
    for (const stmt of splitStatements(sql)) {
      if (/^PRAGMA\b/i.test(stmt)) continue;
      if (/^(BEGIN|COMMIT)\b/i.test(stmt)) continue;
      await client.execute(stmt);
    }
  } finally {
    await client.execute("PRAGMA foreign_keys = ON");
  }

  // Prove the result is referentially sound rather than merely populated.
  const violations = await client.execute("PRAGMA foreign_key_check");
  if (violations.rows.length) {
    console.error(`\n${violations.rows.length} foreign key violations after restore.`);
    process.exitCode = 1;
  }
  const tables = await objects(client, "table");
  let total = 0;
  for (const t of tables) {
    const n = await client.execute(`SELECT COUNT(*) AS n FROM "${t.name}"`);
    const count = Number((n.rows[0] as unknown as { n: number }).n);
    total += count;
    console.log(`  ${t.name.padEnd(20)} ${String(count).padStart(6)} rows`);
  }
  console.log(`\nrestored ${tables.length} tables, ${total} rows -> ${into}`);
  client.close();
  return { tables: tables.length, rows: total };
}

const restoreFrom = arg("restore");
if (restoreFrom) {
  const into = arg("into");
  if (!into) {
    console.error("--restore needs --into <url>, e.g. --into file:data/scratch.db");
    process.exit(1);
  }
  await restore(restoreFrom, into);
  process.exit(0);
}

const conn = connectionUrl();
const client = createClient(conn);
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const remote = !conn.url.startsWith("file:");
const out = arg("out") ?? `data/backups/${remote ? "remote" : "local"}-${stamp}.sql`;
console.log(`source: ${conn.url.replace(/\?.*$/, "")}${remote ? "  ← REMOTE" : ""}\n`);
await dump(client, conn.url, out);
client.close();
process.exit(0);
