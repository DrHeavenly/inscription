import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Client } from "@libsql/client";
import { afterAll, beforeEach } from "vitest";
import { __createTestDb, __setClient } from "@/lib/db";

/**
 * Gives the calling test file its own libSQL database on disk, migrated to
 * head, installed as the process-wide client.
 *
 * On disk rather than in memory on purpose: `:memory:` gives each connection
 * its own empty database, which quietly hides anything that depends on a second
 * connection seeing the first one's writes — the migration runner's race path
 * being exactly that.
 */
export function withTestDb(): { client: () => Client } {
  const dir = mkdtempSync(path.join(tmpdir(), "inscription-test-"));
  let current: Client | null = null;
  let counter = 0;

  beforeEach(async () => {
    current?.close();
    // A new file per test, so one test's rows are never another's fixtures.
    current = await __createTestDb(`file:${path.join(dir, `t${counter++}.db`)}`);
    __setClient(current);
  });

  afterAll(() => {
    current?.close();
    current = null;
    __setClient(null);
    rmSync(dir, { recursive: true, force: true });
  });

  return {
    client: () => {
      if (!current) throw new Error("withTestDb(): no database yet — call inside a test.");
      return current;
    },
  };
}

/** A temp directory that cleans itself up when the file finishes. */
export function tempDir(prefix = "inscription-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
