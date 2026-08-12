import { revalidateTag } from "next/cache";
import { cronAuthorized, cronJson } from "@/lib/cron-auth";
import { pruneLedger, recomputeReaders } from "@/lib/affinity";
import { POST_STATS_TAG } from "@/lib/candidates";
import { now } from "@/lib/db";
import { refreshPostStats } from "@/lib/post-stats";
import { reindexIfDrifted } from "@/lib/search";

/**
 * §3.6's refresh, every fifteen minutes.
 *
 * One of the three route handlers in the app (§2.3). Every mutation on
 * Inscription is a Server Action; this exists only because Vercel Cron speaks
 * HTTP and a scheduler has no session to act under. It does three things and
 * nothing else: recompute `post_stats` for the pieces touched since the last
 * run, bring every reader with new acts up to the last closed hour, and sweep
 * the ledger and the dedup table.
 *
 * Incremental-on-write was considered and rejected in §3.6: it puts decay
 * arithmetic on the reader's critical path for no user-visible gain. The beacon
 * writes two statements and the reader waits for nothing.
 */

// Node, not Edge: @libsql/client wants full Node, and lib/migrate.ts reads the
// migrations off disk on the first database call of a process.
export const runtime = "nodejs";

// Nothing here may be prerendered or cached — it is a scheduled mutation, and
// its answer is a report about one moment.
export const dynamic = "force-dynamic";

// §5.4 gives the platform's default 300s and asks the cron routes to finish
// inside 60. Declaring it here makes the budget the platform's rule rather than
// an intention: a sweep that grows past a minute fails visibly in the logs
// instead of quietly overlapping the next quarter hour.
export const maxDuration = 60;

export async function GET(request: Request) {
  const gate = cronAuthorized(request);
  if (gate === "unconfigured") {
    // Fail closed, and say which failure it is. That the deployment has no
    // secret configured is an operational fact about this server, not a fact
    // about the secret, and an operator reading 401 for a correct call would
    // spend the afternoon on the wrong problem.
    return cronJson({ ok: false, error: "cron secret not configured" }, 503);
  }
  if (gate === "denied") return cronJson({ ok: false, error: "unauthorized" }, 401);

  const at = now();
  const started = performance.now();

  const stats = await refreshPostStats(at);
  // The other half of §3.6's cache contract. The candidate pools are the
  // expensive, shared part of a feed render, and every one of them is stored
  // under this tag by `shared()` in lib/candidates.ts — so this is what makes a
  // recount visible in the pools at once rather than at the end of their
  // window. The tag is imported rather than spelled again: the two halves of a
  // cache contract that name their key separately are one rename from silently
  // never invalidating anything.
  revalidateTag(POST_STATS_TAG);

  const profiles = await recomputeReaders(at);
  const pruned = await pruneLedger(at);
  // The search index is written by the paths that write the row, so this only
  // ever has work to do when one of them was missed — or when search was added
  // to a site that already had writing on it, which is silent otherwise: an
  // empty index is a search box that finds nothing and reports no error.
  const search = await reindexIfDrifted();

  return cronJson({
    ok: true,
    at,
    ms: Math.round(performance.now() - started),
    postStats: stats,
    profiles,
    pruned,
    search,
  });
}

