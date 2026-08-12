import { afterEach, describe, expect, it } from "vitest";
import { all, connectionUrl, now, one, run, uid, __setNow } from "@/lib/db";
import { withTestDb } from "../helpers/db";

const db = withTestDb();

describe("the test seam", () => {
  it("routes lib/db queries at the injected client", async () => {
    await run("INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
      "u1", "mirevale", "x", "", 1);
    const row = await one<{ handle: string }>("SELECT handle FROM users WHERE id = ?", "u1");
    expect(row?.handle).toBe("mirevale");

    // Same rows visible through the raw client, i.e. one database, not two.
    const direct = await db.client().execute("SELECT COUNT(*) AS n FROM users");
    expect(Number((direct.rows[0] as unknown as { n: number }).n)).toBe(1);
  });

  it("gives each test a database of its own", async () => {
    // The row the previous test inserted must not be here.
    const rows = await all("SELECT id FROM users");
    expect(rows).toEqual([]);
  });

  it("arrives already migrated to head", async () => {
    const res = await db.client().execute("SELECT MAX(version) AS v FROM schema_migrations");
    expect(Number((res.rows[0] as unknown as { v: number }).v)).toBeGreaterThanOrEqual(1);
  });
});

describe("plain rows — AGENTS.md invariant: keep rows plain for Client Components", () => {
  it("returns objects with no prototype surprises and no array indices", async () => {
    await run("INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
      "u1", "mirevale", "x", "a bio", 7);
    const [row] = await all<Record<string, unknown>>("SELECT id, handle, bio FROM users");

    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
    expect(Object.keys(row)).toEqual(["id", "handle", "bio"]);
    expect(row).toEqual({ id: "u1", handle: "mirevale", bio: "a bio" });
    // Survives the boundary React would push it across.
    expect(JSON.parse(JSON.stringify(row))).toEqual(row);
  });

  it("returns undefined rather than throwing when one() finds nothing", async () => {
    expect(await one("SELECT id FROM users WHERE id = ?", "nope")).toBeUndefined();
  });

  it("parameterises arguments rather than interpolating them", async () => {
    await run("INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
      "u1", "mirevale", "x", "", 1);
    // A classic injection payload passed as a value must stay a value.
    const found = await all("SELECT id FROM users WHERE handle = ?", "' OR '1'='1");
    expect(found).toEqual([]);
    const still = await db.client().execute("SELECT COUNT(*) AS n FROM users");
    expect(Number((still.rows[0] as unknown as { n: number }).n)).toBe(1);
  });
});

describe("connectionUrl — AGENTS.md invariant: never an ephemeral FS database on Vercel", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env.VERCEL = saved.VERCEL;
    process.env.TURSO_DATABASE_URL = saved.TURSO_DATABASE_URL;
    process.env.TURSO_CONNECTION_URL = saved.TURSO_CONNECTION_URL;
    process.env.TURSO_AUTH_TOKEN = saved.TURSO_AUTH_TOKEN;
    if (saved.VERCEL === undefined) delete process.env.VERCEL;
    if (saved.TURSO_DATABASE_URL === undefined) delete process.env.TURSO_DATABASE_URL;
    if (saved.TURSO_CONNECTION_URL === undefined) delete process.env.TURSO_CONNECTION_URL;
  });

  it("throws on Vercel when no Turso URL is configured", () => {
    process.env.VERCEL = "1";
    delete process.env.TURSO_DATABASE_URL;
    delete process.env.TURSO_CONNECTION_URL;
    expect(() => connectionUrl()).toThrow(/TURSO_DATABASE_URL/);
  });

  it("uses the Turso endpoint when one is configured", () => {
    process.env.VERCEL = "1";
    process.env.TURSO_DATABASE_URL = "libsql://example.turso.io";
    process.env.TURSO_AUTH_TOKEN = "token";
    expect(connectionUrl()).toEqual({ url: "libsql://example.turso.io", authToken: "token" });
  });

  it("falls back to a local file only when not on Vercel", () => {
    delete process.env.VERCEL;
    delete process.env.TURSO_DATABASE_URL;
    delete process.env.TURSO_CONNECTION_URL;
    expect(connectionUrl().url).toMatch(/^file:.*inscription\.db$/);
  });
});

describe("uid and now", () => {
  it("mints ids that are unique and url-safe", () => {
    const ids = new Set(Array.from({ length: 2_000 }, uid));
    expect(ids.size).toBe(2_000);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{16}$/);
  });

  it("is the single clock seam every stamped row goes through", () => {
    __setNow(() => 1_234_567);
    expect(now()).toBe(1_234_567);
    __setNow(null);
    expect(now()).toBeGreaterThan(1_700_000_000_000);
  });
});
