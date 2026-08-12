import { afterAll, describe, expect, it } from "vitest";
import { __setClient } from "@/lib/db";
import { withTestDb } from "../helpers/db";

/** `/api/health` — §5.4's check: the database answered, and this is the build. */

const { GET } = await import("@/app/api/health/route");

const { client } = withTestDb();

const previous = process.env.VERCEL_GIT_COMMIT_SHA;
afterAll(() => {
  if (previous === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA;
  else process.env.VERCEL_GIT_COMMIT_SHA = previous;
});

describe("the health check", () => {
  it("answers 200 with a measured latency and the deployed commit", async () => {
    process.env.VERCEL_GIT_COMMIT_SHA = "0123456789abcdef";
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.sha).toBe("0123456789abcdef");
    expect(typeof body.db.latencyMs).toBe("number");
    expect(body.db.latencyMs).toBeGreaterThanOrEqual(0);
    // Nothing about where the database is or what is in it.
    expect(JSON.stringify(body)).not.toMatch(/libsql|file:|token/i);
  });

  it("names the build 'dev' when nothing deployed it", async () => {
    delete process.env.VERCEL_GIT_COMMIT_SHA;
    expect((await GET()).status).toBe(200);
    expect((await (await GET()).json()).sha).toBe("dev");
  });

  it("answers 503 when the database will not, and says nothing about why", async () => {
    const broken = {
      execute: () => Promise.reject(new Error("connect ECONNREFUSED 10.0.0.1:8080")),
    };
    __setClient(broken as never);
    try {
      const res = await GET();
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body).toMatchObject({ ok: false, db: { ok: false } });
      expect(JSON.stringify(body)).not.toContain("ECONNREFUSED");
    } finally {
      __setClient(client());
    }
  });
});
