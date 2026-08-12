import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, one, run, __setNow } from "@/lib/db";
import { withTestDb } from "../helpers/db";

/**
 * §2.5's auth hardening, end to end: session expiry, rotation on privilege
 * change, "sign out everywhere", the cookie's own flags, and the rate limiter.
 *
 * The cookie jar here is a real store rather than a stub that swallows writes,
 * because half of what is under test is what gets written to it.
 */
const jar = vi.hoisted(() => {
  const store = new Map<string, { value: string; options: Record<string, unknown> }>();
  return {
    store,
    reset() {
      store.clear();
    },
  };
});

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const hit = jar.store.get(name);
      return hit ? { name, value: hit.value } : undefined;
    },
    set: (name: string, value: string, options: Record<string, unknown> = {}) => {
      jar.store.set(name, { value, options });
    },
    delete: (name: string) => {
      jar.store.delete(name);
    },
  }),
  headers: async () => ({
    get: (name: string) => (name === "user-agent" ? "A test browser" : null),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

const { changePassword, resetPassword, signIn, signOutEverywhere } = await import("@/app/actions");
const { SESSION_TTL_MS, createSession, currentUser, hashPassword } = await import("@/lib/auth");
const { BUCKETS, check } = await import("@/lib/ratelimit");

withTestDb();

const COOKIE = "inscription_session";
const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let clock = NOW;

const sessions = () =>
  all<{ id: string; user_id: string; expires_at: number; last_seen_at: number; user_agent: string }>(
    "SELECT id, user_id, expires_at, last_seen_at, user_agent FROM sessions ORDER BY created_at",
  );

async function user(id: string, password = "correct horse") {
  await run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    id, id, hashPassword(password), "", 1,
  );
}

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

beforeEach(async () => {
  jar.reset();
  clock = NOW;
  __setNow(() => clock);
  await user("reader");
});

describe("the session cookie", () => {
  it("carries httpOnly, secure and sameSite, and nothing about the user", async () => {
    await createSession("reader");
    const cookie = jar.store.get(COOKIE)!;
    expect(cookie.options).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      path: "/",
    });
    // The value is an opaque random id, not the user it belongs to.
    expect(cookie.value).toMatch(/^[0-9a-f]{48}$/);
    expect(cookie.value).not.toContain("reader");
  });

  it("is not asked to outlive the row behind it", async () => {
    await createSession("reader");
    expect(jar.store.get(COOKIE)!.options.maxAge).toBe(SESSION_TTL_MS / 1000);
  });

  it("stamps the session with an expiry, a last-seen and the browser", async () => {
    await createSession("reader");
    const [row] = await sessions();
    expect(row).toMatchObject({
      user_id: "reader",
      expires_at: NOW + SESSION_TTL_MS,
      last_seen_at: NOW,
      user_agent: "A test browser",
    });
  });
});

describe("idle expiry", () => {
  it("signs nobody in with a session that has run out", async () => {
    await createSession("reader");
    clock = NOW + SESSION_TTL_MS + 1;
    expect(await currentUser()).toBeNull();
  });

  it("pushes the expiry out when the session is used", async () => {
    await createSession("reader");
    clock = NOW + 2 * HOUR;
    expect((await currentUser())?.id).toBe("reader");
    const [row] = await sessions();
    expect(row.last_seen_at).toBe(NOW + 2 * HOUR);
    expect(row.expires_at).toBe(NOW + 2 * HOUR + SESSION_TTL_MS);

    // 89 idle days later it is still good; the clock restarted on that visit.
    clock = NOW + 2 * HOUR + 89 * DAY;
    expect((await currentUser())?.id).toBe("reader");
  });

  it("does not write on every page view", async () => {
    await createSession("reader");
    clock = NOW + 60_000;
    await currentUser();
    const [row] = await sessions();
    expect(row.last_seen_at).toBe(NOW);
  });

  it("refuses a session row that states no expiry at all", async () => {
    await run(
      "INSERT INTO sessions (id, user_id, created_at) VALUES (?,?,?)", "handmade", "reader", NOW,
    );
    jar.store.set(COOKIE, { value: "handmade", options: {} });
    expect(await currentUser()).toBeNull();
  });
});

describe("rotation on privilege change", () => {
  it("signs every other device out when the password changes", async () => {
    await createSession("reader");
    const first = jar.store.get(COOKIE)!.value;
    // A second device, signed in elsewhere.
    await run(
      "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?)",
      "elsewhere", "reader", NOW, NOW, NOW + SESSION_TTL_MS,
    );

    const state = await changePassword({}, form({
      currentPassword: "correct horse",
      newPassword: "a longer secret",
      confirmation: "a longer secret",
    }));
    expect(state.error).toBeUndefined();

    const rows = await sessions();
    expect(rows).toHaveLength(1);
    // Neither the old cookie for this browser nor the other device survives.
    expect(rows[0].id).not.toBe(first);
    expect(rows[0].id).not.toBe("elsewhere");
    // And this browser is still signed in, under the new id.
    expect(jar.store.get(COOKIE)!.value).toBe(rows[0].id);
    expect((await currentUser())?.id).toBe("reader");
  });

  it("signs every other device out when a recovery code is used", async () => {
    await run(
      "INSERT INTO account_recovery (user_id, recovery_hash, created_at) VALUES (?,?,?)",
      "reader", hashPassword("code-1234"), NOW,
    );
    await run(
      "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?)",
      "elsewhere", "reader", NOW, NOW, NOW + SESSION_TTL_MS,
    );

    await resetPassword({}, form({
      handle: "reader",
      recoveryCode: "code-1234",
      newPassword: "a longer secret",
      confirmation: "a longer secret",
    }));

    const rows = await sessions();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).not.toBe("elsewhere");
    // The code is single use.
    expect(await all("SELECT * FROM account_recovery")).toEqual([]);
  });

  it("signs out everywhere, this browser included", async () => {
    await createSession("reader");
    await run(
      "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?)",
      "elsewhere", "reader", NOW, NOW, NOW + SESSION_TTL_MS,
    );
    await user("someone-else");
    await run(
      "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?)",
      "theirs", "someone-else", NOW, NOW, NOW + SESSION_TTL_MS,
    );

    await signOutEverywhere();

    // Only this account's sessions, and all of them.
    expect((await sessions()).map((s) => s.id)).toEqual(["theirs"]);
    expect(jar.store.get(COOKIE)).toBeUndefined();
    expect(await currentUser()).toBeNull();
  });
});

describe("rate limiting", () => {
  it("lets the budget through and then refuses, without saying whether the account exists", async () => {
    const attempts: (string | undefined)[] = [];
    for (let i = 0; i < BUCKETS.signIn.limit + 1; i++) {
      const state = await signIn({}, form({ handle: "reader", password: "wrong" }));
      attempts.push(state.error);
    }
    expect(attempts.slice(0, BUCKETS.signIn.limit)).toEqual(
      Array(BUCKETS.signIn.limit).fill("That handle and password don't match."),
    );
    expect(attempts[BUCKETS.signIn.limit]).toMatch(/^Too many attempts/);
    // Even the right password is refused while the window is closed.
    const correct = await signIn({}, form({ handle: "reader", password: "correct horse" }));
    expect(correct?.error).toMatch(/^Too many attempts/);
    expect(await sessions()).toEqual([]);
  });

  it("counts one handle's attempts against that handle alone", async () => {
    await user("writer");
    for (let i = 0; i < BUCKETS.signIn.limit + 1; i++) {
      await signIn({}, form({ handle: "reader", password: "wrong" }));
    }
    const other = await signIn({}, form({ handle: "writer", password: "wrong" }));
    expect(other?.error).toBe("That handle and password don't match.");
  });

  it("opens the door again in the next window", async () => {
    for (let i = 0; i < BUCKETS.signIn.limit + 1; i++) {
      await signIn({}, form({ handle: "reader", password: "wrong" }));
    }
    clock = NOW + BUCKETS.signIn.windowMs;
    await signIn({}, form({ handle: "reader", password: "correct horse" }));
    expect((await sessions())[0]?.user_id).toBe("reader");
  });

  it("sweeps windows that closed long ago", async () => {
    await check("signIn", "someone");
    clock = NOW + 25 * HOUR;
    await check("signIn", "someone-else");
    const rows = await all<{ key: string }>("SELECT key FROM rate_limits");
    expect(rows.map((r) => r.key)).toEqual(["someone-else"]);
  });

  it("fails open, and says so, when the counter itself is unavailable", async () => {
    await run("DROP TABLE rate_limits");
    const verdict = await check("signIn", "reader");
    // A limiter that locks everyone out on a database error has turned one
    // failure into a total outage of signing in. It is defence in depth, and
    // the password check behind it still runs.
    expect(verdict).toMatchObject({ allowed: true, degraded: true });
    const state = await signIn({}, form({ handle: "reader", password: "wrong" }));
    expect(state.error).toBe("That handle and password don't match.");
  });
});

describe("what reaches the database", () => {
  it("caps and normalises a user string before storing it", async () => {
    const { createUser } = await import("@/lib/auth");
    // A NUL, a newline and outer padding: invisible characters go, line
    // breaks become spaces so two words cannot fuse, and the case is settled.
    const created = await createUser("  MiXeD  ", "a longer secret", "bio\u0000 with\nfeeling");
    expect(created.handle).toBe("mixed");
    const row = await one<{ bio: string }>("SELECT bio FROM users WHERE id = ?", created.id);
    expect(row?.bio).toBe("bio with feeling");
  });

  it("refuses a password long enough to be a denial of service", async () => {
    const { createUser } = await import("@/lib/auth");
    await expect(createUser("giant", "x".repeat(5000))).rejects.toThrow(/at most 200/);
  });
});
