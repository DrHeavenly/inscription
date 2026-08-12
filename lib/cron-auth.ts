import { createHash, timingSafeEqual } from "node:crypto";

/**
 * §5.4's `CRON_SECRET`, compared without leaking its length or its prefix.
 *
 * Both sides are hashed first, so `timingSafeEqual` always sees two 32-byte
 * buffers: it throws on a length mismatch, and comparing the raw strings would
 * make the *length* of a guess observable before its content. Digesting also
 * means an early-exit byte comparison inside the digest tells an attacker
 * nothing about the secret, only about its hash.
 *
 * Extracted from the affinity route once a second cron needed it. Two copies of
 * a comparison like this is one place to fix and one place to forget.
 */
export function cronAuthorized(request: Request): "ok" | "denied" | "unconfigured" {
  const expected = process.env.CRON_SECRET ?? "";
  if (!expected) return "unconfigured";
  const header = request.headers.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = createHash("sha256").update(presented).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b) ? "ok" : "denied";
}

/**
 * A cron route's reply. `no-store` is not decoration: these are scheduled
 * mutations, and a cached 200 would let a proxy answer the next run without it
 * ever reaching the server — a sweep that appears to succeed while doing
 * nothing at all.
 */
export function cronJson(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}
