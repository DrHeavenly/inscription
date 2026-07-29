import { scryptSync, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { all, one, run, uid, now } from "./db";

export type User = { id: string; handle: string; bio: string; created_at: number };

const COOKIE = "inscription_session";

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

export async function createSession(userId: string) {
  const id = randomBytes(24).toString("hex");
  await run("INSERT INTO sessions (id, user_id, created_at) VALUES (?, ?, ?)", id, userId, now());
  const jar = await cookies();
  jar.set(COOKIE, id, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
}

export async function destroySession() {
  const jar = await cookies();
  const id = jar.get(COOKIE)?.value;
  if (id) await run("DELETE FROM sessions WHERE id = ?", id);
  jar.delete(COOKIE);
}

export async function currentUser(): Promise<User | null> {
  const jar = await cookies();
  const id = jar.get(COOKIE)?.value;
  if (!id) return null;
  const row = await one<User>(
    `SELECT u.id, u.handle, u.bio, u.created_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ?`,
    id,
  );
  return row ?? null;
}

export async function requireUser(): Promise<User> {
  const u = await currentUser();
  if (!u) throw new Error("Not signed in.");
  return u;
}

export async function createUser(handle: string, password: string, bio = ""): Promise<User> {
  const clean = handle.trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,24}$/.test(clean)) {
    throw new Error("Handles use 2–24 characters: letters, numbers, dot, dash, underscore.");
  }
  if (password.length < 8) throw new Error("Passwords need at least 8 characters.");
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
    bio,
    ts,
  );
  return { id, handle: clean, bio, created_at: ts };
}

export async function userByHandle(handle: string): Promise<User | undefined> {
  return one<User>(
    "SELECT id, handle, bio, created_at FROM users WHERE handle = ?",
    handle.toLowerCase(),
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
