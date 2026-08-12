import { describe, expect, it } from "vitest";
import { createClient } from "@libsql/client";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { appliedVersions, migrate, migrationStatus } from "@/lib/migrate";
import { tempDir } from "../helpers/db";

const work = tempDir("inscription-migrate-int-");
let seq = 0;
const freshDb = () => createClient({ url: `file:${path.join(work, `db${seq++}.db`)}` });

async function tableNames(client: ReturnType<typeof createClient>): Promise<string[]> {
  const res = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
  );
  return res.rows.map((r) => String((r as unknown as { name: string }).name));
}

describe("the shipped migrations against a real database", () => {
  it("brings an empty database to head with every baseline table", async () => {
    const client = freshDb();
    const result = await migrate(client);

    expect(result.applied).toContain(1);
    expect(result.version).toBeGreaterThanOrEqual(1);
    expect(await tableNames(client)).toEqual(
      expect.arrayContaining([
        "account_recovery",
        "comments",
        "docs",
        "follows",
        "post_tags",
        "posts",
        "prefs",
        "projects",
        "reactions",
        "schema_migrations",
        "series",
        "sessions",
        "users",
      ]),
    );
    client.close();
  });

  it("creates the baseline indexes", async () => {
    const client = freshDb();
    await migrate(client);
    const res = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'",
    );
    const names = res.rows.map((r) => String((r as unknown as { name: string }).name));
    expect(names).toEqual(
      expect.arrayContaining([
        "comments_post",
        "docs_project",
        "post_tags_tag",
        "posts_author",
        "posts_pubdate",
      ]),
    );
    client.close();
  });

  it("is a no-op on the second call", async () => {
    const client = freshDb();
    const first = await migrate(client);
    const second = await migrate(client);

    expect(first.applied.length).toBeGreaterThan(0);
    expect(second.applied).toEqual([]);
    expect(second.version).toBe(first.version);
    client.close();
  });

  it("applies the baseline to a populated pre-migration database without moving data", async () => {
    // The production cutover, reproduced: a database that already has the
    // baseline tables and rows in them, but no schema_migrations ledger.
    const client = freshDb();
    await client.execute(`CREATE TABLE users (
      id TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
      bio TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`);
    await client.execute(
      "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES ('u1','mirevale','x','',1)",
    );

    const result = await migrate(client);

    expect(result.applied).toContain(1);
    const after = await client.execute("SELECT handle FROM users");
    expect(after.rows).toHaveLength(1);
    expect(String((after.rows[0] as unknown as { handle: string }).handle)).toBe("mirevale");
    client.close();
  });

  it("records each version exactly once, in order", async () => {
    const client = freshDb();
    await migrate(client);
    const versions = await appliedVersions(client);
    expect(new Set(versions).size).toBe(versions.length);
    expect([...versions].sort((a, b) => a - b)).toEqual(versions);
    client.close();
  });
});

describe("concurrency", () => {
  it("applies a migration exactly once when several callers race", async () => {
    // Two cold starts hitting an empty database at the same instant is the real
    // scenario; the version row's primary key is what makes exactly one win.
    const file = `file:${path.join(work, `race${seq++}.db`)}`;
    const clients = [createClient({ url: file }), createClient({ url: file }), createClient({ url: file })];

    const results = await Promise.allSettled(clients.map((c) => migrate(c)));
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    expect(fulfilled.length, JSON.stringify(results)).toBe(clients.length);

    const appliedBy = fulfilled.map((r) => (r as PromiseFulfilledResult<{ applied: number[] }>).value.applied);
    const timesVersion1Applied = appliedBy.filter((a) => a.includes(1)).length;
    expect(timesVersion1Applied).toBe(1);

    const ledger = await clients[0].execute("SELECT COUNT(*) AS n FROM schema_migrations WHERE version = 1");
    expect(Number((ledger.rows[0] as unknown as { n: number }).n)).toBe(1);
    clients.forEach((c) => c.close());
  });
});

describe("failure and drift", () => {
  it("leaves the database at the previous version when a migration throws", async () => {
    const dir = tempDir("inscription-bad-migration-");
    writeFileSync(path.join(dir, "0001_ok.sql"), "CREATE TABLE IF NOT EXISTS ok (id TEXT);");
    writeFileSync(
      path.join(dir, "0002_broken.sql"),
      "CREATE TABLE IF NOT EXISTS fine (id TEXT);\nTHIS IS NOT SQL;",
    );

    const client = freshDb();
    await expect(migrate(client, { dir })).rejects.toThrow(/0002_broken failed at statement 2/);

    // Version 1 stands; version 2 left nothing behind, not even its first
    // statement's table.
    expect(await appliedVersions(client)).toEqual([1]);
    expect(await tableNames(client)).not.toContain("fine");
    expect(await tableNames(client)).toContain("ok");
    client.close();
  });

  it("reports a version in the database with no file behind it as drift", async () => {
    const client = freshDb();
    await migrate(client);
    await client.execute("INSERT INTO schema_migrations (version, name, applied_at) VALUES (9999, 'ghost', 1)");

    const status = await migrationStatus(client);
    expect(status.orphaned).toEqual([9999]);
    client.close();
  });

  it("reports pending versions without applying them", async () => {
    const dir = tempDir("inscription-pending-");
    writeFileSync(path.join(dir, "0001_one.sql"), "CREATE TABLE IF NOT EXISTS one (id TEXT);");
    writeFileSync(path.join(dir, "0002_two.sql"), "CREATE TABLE IF NOT EXISTS two (id TEXT);");

    const client = freshDb();
    await migrate(client, { dir });
    writeFileSync(path.join(dir, "0003_three.sql"), "CREATE TABLE IF NOT EXISTS three (id TEXT);");

    const status = await migrationStatus(client, { dir });
    expect(status.version).toBe(2);
    expect(status.pending).toEqual([3]);
    expect(await tableNames(client)).not.toContain("three");
    client.close();
  });
});
