import { headers } from "next/headers";
import { now, one, run } from "./db";

/**
 * §2.5's rate limiter: a table, a counter, and no Redis.
 *
 * One row per (bucket, key, window). The increment is a single upsert with
 * `RETURNING`, so the read and the write are one statement and two attempts
 * arriving together cannot both read 4 and both write 5.
 *
 * ─── It fails OPEN, deliberately ───────────────────────────────────────────
 *
 * If the counter's own statement throws, `check()` returns `allowed`. The
 * alternative — fail closed — turns a transient database error into a total
 * outage of signing in, signing up, recovering an account and replying, for
 * everybody, at once. That is a worse day than the one where a limiter is
 * briefly not limiting.
 *
 * This is only defensible because the limiter is never the authorisation. Every
 * action behind it still verifies the password, the session and the ownership
 * itself; the limiter makes guessing expensive, it does not decide who may act.
 * If the database is down, the actions it guards are down too — a limiter that
 * refused traffic in that state would be adding a second failure to the first.
 *
 * The one thing it must not do is fail *silently*: a limiter that has stopped
 * working looks exactly like a limiter with nothing to do. `check()` returns
 * `degraded: true` on that path so a caller can log it, and the tests assert
 * both branches.
 */

export type RateLimit = { limit: number; windowMs: number };

export type RateVerdict = {
  allowed: boolean;
  /** Attempts left in this window. 0 when the limiter is degraded and unknown. */
  remaining: number;
  /** Milliseconds until the window rolls over, for the message shown to a human. */
  retryAfterMs: number;
  /** True when the counter could not be read or written and the call was let
      through on the fail-open rule above. */
  degraded: boolean;
};

const MIN = 60_000;

/**
 * The four buckets §2.5 names, plus the numbers.
 *
 * Credential buckets are keyed on the handle being attempted rather than on the
 * caller, because the attack they exist against is one machine walking a
 * password list against one account. `signUp` is keyed on the caller's address
 * instead: there is no account yet to key on, and the abuse is one machine
 * making a hundred accounts.
 *
 * The cost of keying on the handle is that someone can spend an account's
 * budget on purpose and lock its owner out of signing in for the rest of the
 * window. That is why the window is fifteen minutes rather than a day, and why
 * `resetPassword` is a separate bucket: an attacker burning sign-in attempts
 * cannot also close the door the owner recovers through.
 */
export const BUCKETS = {
  signIn: { limit: 10, windowMs: 15 * MIN },
  signUp: { limit: 5, windowMs: 60 * MIN },
  resetPassword: { limit: 5, windowMs: 60 * MIN },
  addComment: { limit: 20, windowMs: 10 * MIN },
  report: { limit: 10, windowMs: 60 * MIN },
} as const satisfies Record<string, RateLimit>;

export type Bucket = keyof typeof BUCKETS;

/** Windows this old are of no interest to anyone; swept on the first hit of a
    new window so the sweep runs rarely and never on the hot path twice. */
const SWEEP_HORIZON_MS = 24 * 60 * MIN;

/**
 * Counts one attempt against `bucket:key` and says whether it may proceed.
 *
 * Call it before doing the work, not after: the count is of attempts, and an
 * attacker's attempts are the ones that fail.
 */
export async function check(bucket: Bucket, key: string): Promise<RateVerdict> {
  const { limit, windowMs } = BUCKETS[bucket];
  const at = now();
  const windowStart = Math.floor(at / windowMs) * windowMs;
  const retryAfterMs = windowStart + windowMs - at;

  try {
    const row = await one<{ count: number }>(
      `INSERT INTO rate_limits (bucket, key, window_start, count) VALUES (?, ?, ?, 1)
       ON CONFLICT (bucket, key, window_start) DO UPDATE SET count = count + 1
       RETURNING count`,
      bucket,
      key.slice(0, 200),
      windowStart,
    );
    const count = Number(row?.count ?? 1);
    if (count === 1) {
      await run("DELETE FROM rate_limits WHERE window_start < ?", at - SWEEP_HORIZON_MS);
    }
    return {
      allowed: count <= limit,
      remaining: Math.max(0, limit - count),
      retryAfterMs,
      degraded: false,
    };
  } catch {
    return { allowed: true, remaining: 0, retryAfterMs, degraded: true };
  }
}

/** What a human is told when they run into one. Deliberately says nothing
    about which account exists or how many attempts remain. */
export function tooManyMessage(verdict: RateVerdict): string {
  const minutes = Math.max(1, Math.ceil(verdict.retryAfterMs / MIN));
  return `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

/**
 * The caller's address, for the buckets that have nothing better to key on.
 *
 * Behind Vercel the first entry of `x-forwarded-for` is the client; locally
 * there is no such header at all. It is wrapped because `headers()` throws
 * outside a request scope, and a limiter is not worth crashing an action over —
 * an unknown address is keyed as `anon`, which is one shared bucket and
 * therefore stricter, not looser.
 */
export async function callerKey(): Promise<string> {
  try {
    const h = await headers();
    const forwarded = h.get("x-forwarded-for") ?? "";
    const ip = forwarded.split(",")[0]?.trim() || h.get("x-real-ip") || "";
    return ip ? ip.slice(0, 64) : "anon";
  } catch {
    return "anon";
  }
}
