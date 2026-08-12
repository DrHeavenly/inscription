import { one } from "@/lib/db";

/**
 * §5.4's health check: is the database answering, and what is deployed.
 *
 * Public, per §2.3, so it holds nothing an anonymous caller should not have.
 * The database is named by whether it replied and how quickly, never by its
 * URL; the build is named by the commit Vercel deployed, which is already
 * public in the repository. No table names, no counts, no environment.
 *
 * The ping is a real query rather than a connection check, so the answer covers
 * the whole path a page depends on — and on a cold start it is the first
 * database call of the process, which is what applies pending migrations
 * (`lib/migrate.ts`). A deploy whose migration cannot apply fails here rather
 * than on somebody's first page view.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  // `performance.now()` because this is a duration, not an instant: it is
  // monotonic, so a clock adjustment mid-query cannot invent latency or erase
  // it. The one clock seam, `now()`, is for stamping rows.
  const started = performance.now();
  let ok = true;
  try {
    await one("SELECT 1 AS ok");
  } catch {
    // Deliberately not reported: the error's text can name a host, a token
    // path, or a table. That it failed is the health check's whole answer.
    ok = false;
  }
  const latencyMs = Math.round((performance.now() - started) * 100) / 100;

  return Response.json(
    {
      ok,
      db: { ok, latencyMs },
      sha: process.env.VERCEL_GIT_COMMIT_SHA ?? "dev",
    },
    { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
}
