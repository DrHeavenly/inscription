import { scryptSync, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { all, one, run, uid, now } from "./db";
import { LIMITS, normalizeLine } from "./format";

export type User = {
  id: string;
  handle: string;
  bio: string;
  created_at: number;
  /** SQLite's 0 or 1. `/studio/moderation` is the only reader. */
  is_moderator: number;
};

const COOKIE = "inscription_session";

/**
 * §2.5: sessions expire after 90 days idle, not 90 days old. Every request
 * pushes the expiry out, so a reader who visits weekly is never signed out and
 * a laptop left in a drawer stops being a credential.
 */
export const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * How stale `last_seen_at` is allowed to get before a read turns into a write.
 * Touching on every request would put an UPDATE in front of every page for a
 * value nothing reads to the minute; an hour keeps the idle clock honest at a
 * ten-thousandth of the write volume.
 */
const TOUCH_AFTER_MS = 60 * 60 * 1000;

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const key = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${key}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, key] = stored.split(":");
  if (!salt || !key) return false;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(key, "hex");
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

/** The browser string, for the account page's list of signed-in devices. It is
    a header, so it is somebody's input: capped and stripped like any other. */
async function userAgent(): Promise<string> {
  try {
    const h = await headers();
    return normalizeLine(h.get("user-agent") ?? "", LIMITS.userAgent);
  } catch {
    return "";
  }
}

export async function createSession(userId: string) {
  const id = randomBytes(24).toString("hex");
  const at = now();
  await run(
    `INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, user_agent)
     VALUES (?, ?, ?, ?, ?, ?)`,
    id, userId, at, at, at + SESSION_TTL_MS, await userAgent(),
  );
  const jar = await cookies();
  jar.set(COOKIE, id, {
    httpOnly: true,
    sameSite: "lax",
    // Everywhere but the local dev server, which is plain http and would
    // otherwise never receive the cookie back. A preview deployment is https
    // and gets the same treatment production does.
    secure: process.env.NODE_ENV !== "development",
    path: "/",
    // The cookie outlives no session: the row's `expires_at` is the authority,
    // and this only stops a browser holding a cookie the server will refuse.
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export async function destroySession() {
  const jar = await cookies();
  const id = jar.get(COOKIE)?.value;
  if (id) await run("DELETE FROM sessions WHERE id = ?", id);
  jar.delete(COOKIE);
}

/**
 * §2.5's rotation on privilege change, and the engine behind "sign out
 * everywhere": every session this user holds is destroyed, including the one
 * making the request. Callers that mean to keep the caller signed in follow it
 * with `createSession()`, which issues a new id — the point of rotation is that
 * the old cookie is worthless afterwards, whoever else was holding it.
 */
export async function destroyAllSessions(userId: string) {
  await run("DELETE FROM sessions WHERE user_id = ?", userId);
}

/** Rotate: nothing that was a credential a moment ago still is, except the new one. */
export async function rotateSession(userId: string) {
  await destroyAllSessions(userId);
  await createSession(userId);
}

export type SessionRow = {
  id: string;
  created_at: number;
  last_seen_at: number | null;
  expires_at: number | null;
  user_agent: string;
};

/** The live sessions on this account, newest activity first, for `/account`. */
export async function activeSessions(userId: string): Promise<SessionRow[]> {
  return all<SessionRow>(
    `SELECT id, created_at, last_seen_at, expires_at, user_agent
       FROM sessions
      WHERE user_id = ? AND expires_at IS NOT NULL AND expires_at > ?
      ORDER BY COALESCE(last_seen_at, created_at) DESC`,
    userId,
    now(),
  );
}

/**
 * Who is making this request, or nobody.
 *
 * `expires_at IS NOT NULL` is part of the condition rather than a nicety: a
 * session row with no stated end is not a session. Migration 0004 gave every
 * row that existed before it the expiry it would have been issued with, so the
 * only way to produce a NULL now is to write the row by hand, and a hand-written
 * session should not sign anyone in.
 */
export async function currentUser(): Promise<User | null> {
  const jar = await cookies();
  const id = jar.get(COOKIE)?.value;
  if (!id) return null;
  const at = now();
  const row = await one<User & { session_seen: number | null }>(
    `SELECT u.id, u.handle, u.bio, u.created_at, u.is_moderator,
            s.last_seen_at AS session_seen
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.expires_at IS NOT NULL AND s.expires_at > ?`,
    id,
    at,
  );
  if (!row) return null;

  // Idle expiry means the clock restarts on use. Rate-limited to one write an
  // hour so a reader clicking through twenty pages costs one UPDATE, not twenty.
  if (row.session_seen == null || at - row.session_seen > TOUCH_AFTER_MS) {
    await run(
      "UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?",
      at, at + SESSION_TTL_MS, id,
    );
  }

  return {
    id: row.id,
    handle: row.handle,
    bio: row.bio,
    created_at: row.created_at,
    is_moderator: row.is_moderator,
  };
}

export async function requireUser(): Promise<User> {
  const u = await currentUser();
  if (!u) throw new Error("Not signed in.");
  return u;
}

export async function createUser(handle: string, password: string, bio = ""): Promise<User> {
  const clean = normalizeLine(handle, LIMITS.handle).toLowerCase();
  const cleanBio = normalizeLine(bio, LIMITS.bio);
  if (!/^[a-z0-9._-]{2,24}$/.test(clean)) {
    throw new Error("Handles use 2–24 characters: letters, numbers, dot, dash, underscore.");
  }
  if (password.length < 8) throw new Error("Passwords need at least 8 characters.");
  // scrypt hashes whatever it is given, and a megabyte password is a megabyte
  // of work per attempt — a denial of service with a login form in front of it.
  if (password.length > 200) throw new Error("Passwords can be at most 200 characters.");
  if (await one("SELECT id FROM users WHERE handle = ?", clean)) {
    throw new Error("That handle is taken.");
  }
  const id = uid();
  const ts = now();
  await run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?, ?, ?, ?, ?)",
    id,
    clean,
    hashPassword(password),
    cleanBio,
    ts,
  );
  return { id, handle: clean, bio: cleanBio, created_at: ts, is_moderator: 0 };
}

export async function userByHandle(handle: string): Promise<User | undefined> {
  return one<User>(
    "SELECT id, handle, bio, created_at, is_moderator FROM users WHERE handle = ?",
    normalizeLine(handle, LIMITS.handle).toLowerCase(),
  );
}

export async function isFollowing(followerId: string, followeeId: string): Promise<boolean> {
  return !!(await one(
    "SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?",
    followerId,
    followeeId,
  ));
}

export async function followingIds(userId: string): Promise<string[]> {
  const rows = await all<{ followee_id: string }>(
    "SELECT followee_id FROM follows WHERE follower_id = ?",
    userId,
  );
  return rows.map((r) => r.followee_id);
}
