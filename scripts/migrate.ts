/**
 * Applies pending migrations, or reports where the database stands.
 *
 *   npm run migrate          apply everything pending
 *   npm run migrate:status   report only, change nothing
 *
 * Same runner the app calls on cold start (lib/migrate.ts), so what this prints
 * is what a deploy will do.
 */
import { connectionUrl, db } from "../lib/db.ts";
import { migrate, migrationStatus } from "../lib/migrate.ts";

const wantsStatus = process.argv.includes("--status");

// Always say which database is about to be touched. A migration applied to the
// wrong one is the expensive mistake here, and the target is decided by an
// environment variable that is easy to have set without noticing.
const target = connectionUrl().url.replace(/\?.*$/, "");
console.log(`target: ${target}${target.startsWith("file:") ? "" : "  ← REMOTE"}`);

const client = await db();

if (wantsStatus) {
  const status = await migrationStatus(client);
  console.log(`schema version: ${status.version}`);
  for (const f of status.files) {
    const when = f.applied_at ? new Date(f.applied_at).toISOString() : "pending";
    console.log(`  ${String(f.version).padStart(4, "0")}_${f.name.padEnd(28)} ${when}`);
  }
  if (status.orphaned.length) {
    console.error(
      `\nDRIFT: version(s) ${status.orphaned.join(", ")} are recorded in the database ` +
        `with no migration file behind them.`,
    );
    process.exit(1);
  }
  if (status.pending.length) {
    console.log(`\n${status.pending.length} pending. Run \`npm run migrate\`.`);
  }
  process.exit(0);
}

// `db()` has already migrated as part of opening; this second call reports what
// is left, which after a successful open is nothing.
const result = await migrate(client);
if (result.applied.length) {
  console.log(`applied: ${result.applied.join(", ")}`);
} else {
  console.log("nothing to apply");
}
console.log(`schema version: ${result.version}`);
process.exit(0);
