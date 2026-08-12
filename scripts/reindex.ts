/**
 * Rebuilds the full-text index from the posts and comments tables.
 *
 *   npm run reindex
 *   TURSO_DATABASE_URL=… TURSO_AUTH_TOKEN=… npm run reindex
 *
 * Needed once on any database that had writing in it before search existed: the
 * index is maintained by the write paths, and those never ran for rows that were
 * already there. The cron does this too when it notices drift; this is the way
 * to do it deliberately.
 */
import { connectionUrl, db } from "../lib/db.ts";
import { rebuildIndex } from "../lib/search.ts";

const target = connectionUrl().url.replace(/\?.*$/, "");
console.log(`target: ${target}${target.startsWith("file:") ? "" : "  ← REMOTE"}`);

await db();
const counts = await rebuildIndex();
console.log(`indexed ${counts.posts} posts and ${counts.comments} comments`);
process.exit(0);
