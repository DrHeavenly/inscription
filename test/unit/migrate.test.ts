import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { loadMigrations, splitStatements } from "@/lib/migrate";
import { tempDir } from "../helpers/db";

const dir = tempDir("inscription-migrations-");

function write(name: string, sql = "CREATE TABLE IF NOT EXISTS a (id TEXT);") {
  writeFileSync(path.join(dir, name), sql);
}

describe("splitStatements", () => {
  it("splits on semicolons between statements", () => {
    expect(splitStatements("CREATE TABLE a (id TEXT); CREATE TABLE b (id TEXT);")).toEqual([
      "CREATE TABLE a (id TEXT)",
      "CREATE TABLE b (id TEXT)",
    ]);
  });

  it("accepts a final statement with no trailing semicolon", () => {
    expect(splitStatements("SELECT 1")).toEqual(["SELECT 1"]);
  });

  it("drops line comments without eating the statement after them", () => {
    const sql = `-- a note; with a semicolon in it
      CREATE TABLE a (id TEXT);
      -- another
      CREATE TABLE b (id TEXT);`;
    expect(splitStatements(sql)).toEqual(["CREATE TABLE a (id TEXT)", "CREATE TABLE b (id TEXT)"]);
  });

  it("drops block comments", () => {
    expect(splitStatements("/* hi; there */ SELECT 1;")).toEqual(["SELECT 1"]);
  });

  it("does not split on a semicolon inside a string literal", () => {
    const sql = "INSERT INTO a VALUES ('one; two'); SELECT 2;";
    expect(splitStatements(sql)).toEqual(["INSERT INTO a VALUES ('one; two')", "SELECT 2"]);
  });

  it("handles a doubled quote escape inside a string literal", () => {
    const sql = "INSERT INTO a VALUES ('it''s; fine'); SELECT 3;";
    expect(splitStatements(sql)).toEqual(["INSERT INTO a VALUES ('it''s; fine')", "SELECT 3"]);
  });

  it("ignores empty statements from stray semicolons", () => {
    expect(splitStatements(";;\n SELECT 1; ;")).toEqual(["SELECT 1"]);
  });

  it("returns nothing for a file that is only comments", () => {
    expect(splitStatements("-- nothing here\n/* nor here */\n")).toEqual([]);
  });
});

describe("loadMigrations", () => {
  it("reads numbered files in ascending version order regardless of read order", () => {
    write("0010_later.sql");
    write("0002_second.sql");
    write("0001_first.sql");
    const loaded = loadMigrations(dir);
    expect(loaded.map((m) => m.version)).toEqual([1, 2, 10]);
    expect(loaded.map((m) => m.name)).toEqual(["first", "second", "later"]);
  });

  it("does not require versions to be contiguous", () => {
    write("0001_first.sql");
    write("0007_gap.sql");
    expect(loadMigrations(dir).map((m) => m.version)).toEqual([1, 2, 7, 10]);
  });

  it("ignores non-sql files and dotfiles", () => {
    write("README.md", "not sql");
    write(".DS_Store", "");
    expect(loadMigrations(dir).every((m) => m.file.endsWith(".sql"))).toBe(true);
  });

  it("throws on a misnamed .sql file rather than skipping it silently", () => {
    write("2_missing_padding.sql");
    expect(() => loadMigrations(dir)).toThrow(/misnamed/i);
  });

  it("throws when a migrations directory does not exist", () => {
    expect(() => loadMigrations(path.join(dir, "does-not-exist"))).toThrow(
      /Could not read the migrations directory/,
    );
  });
});

describe("the shipped migration set", () => {
  it("is well formed and starts at the baseline", () => {
    const shipped = loadMigrations();
    expect(shipped.length).toBeGreaterThan(0);
    expect(shipped[0].version).toBe(1);
    expect(shipped[0].name).toBe("baseline");
  });

  it("has unique, ascending versions", () => {
    const versions = loadMigrations().map((m) => m.version);
    expect([...versions].sort((a, b) => a - b)).toEqual(versions);
    expect(new Set(versions).size).toBe(versions.length);
  });

  it("contains only statements the runner can execute", () => {
    for (const m of loadMigrations()) {
      expect(splitStatements(m.sql).length, `${m.name} has no statements`).toBeGreaterThan(0);
    }
  });

  it("keeps the baseline free of anything that is not idempotent", () => {
    // The baseline's whole contract is that an existing database reaches
    // version 1 without data moving. A statement that is not IF NOT EXISTS
    // would break that on the very first deploy.
    const baseline = loadMigrations().find((m) => m.version === 1)!;
    for (const stmt of splitStatements(baseline.sql)) {
      expect(stmt, `not idempotent: ${stmt.slice(0, 60)}`).toMatch(/IF NOT EXISTS/i);
    }
  });
});
