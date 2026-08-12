import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { all, one, run, __setNow } from "@/lib/db";
import { DAY_MS, HOUR_MS } from "@/lib/rank";
import { withTestDb } from "../helpers/db";

/**
 * `/api/cron/affinity` — §3.6's three jobs behind §5.4's secret.
 *
 * `next/cache` is mocked because the route tags the pools it invalidates and
 * there is no Next request context here; everything else is real, including the
 * database the three jobs actually write to.
 */
vi.mock("next/cache", () => ({ revalidateTag: () => {} }));

const { GET } = await import("@/app/api/cron/affinity/route");

withTestDb();

const SECRET = "a-long-random-string";
const BASE = 1_699_999_200_000;
const RUN = BASE + 15 * 60_000;

const previous = process.env.CRON_SECRET;
afterAll(() => {
  process.env.CRON_SECRET = previous;
});

const call = (authorization?: string) =>
  GET(
    new Request("https://inscription.test/api/cron/affinity", {
      headers: authorization ? { authorization } : {},
    }),
  );

const user = (id: string) =>
  run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    id, id, "x", "", 1,
  );

const post = (id: string, authorId: string) =>
  run(
    `INSERT INTO posts (id, author_id, title, body, note, genre, visibility,
                        comments_enabled, word_count, published_at, created_at, updated_at)
     VALUES (?,?,?,?,'','fiction','public',1,1000,1,1,1)`,
    id, authorId, `post ${id}`, "body",
  );

const event = (userId: string, postId: string, kind: string, at: number) =>
  run(
    `INSERT INTO reading_events (id, user_id, post_id, kind, depth, dwell_ms, word_count, created_at)
     VALUES (?,?,?,?,1,300000,1000,?)`,
    `e_${userId}_${postId}_${at}`, userId, postId, kind, at,
  );

beforeEach(async () => {
  process.env.CRON_SECRET = SECRET;
  __setNow(() => RUN);
  await user("reader");
  await user("author");
  await post("p1", "author");
});

describe("the secret", () => {
  it("refuses a request with no Authorization header", async () => {
    const res = await call();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: "unauthorized" });
  });

  it("refuses a wrong secret, and one that is merely a prefix of the right one", async () => {
    expect((await call(`Bearer ${SECRET}x`)).status).toBe(401);
    expect((await call(`Bearer ${SECRET.slice(0, -1)}`)).status).toBe(401);
    expect((await call("Bearer ")).status).toBe(401);
    expect((await call(SECRET)).status).toBe(401);
  });

  it("refuses everything when the deployment has no secret configured", async () => {
    delete process.env.CRON_SECRET;
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(503);
    expect((await res.json()).ok).toBe(false);
  });

  it("does no work at all when it refuses", async () => {
    await event("reader", "p1", "read", RUN - 200 * DAY_MS);
    const res = await call("Bearer nope");

    expect(res.status).toBe(401);
    // The prune would have taken that event, and the recompute would have left
    // a profile row. Neither ran.
    expect(await all("SELECT id FROM reading_events")).toHaveLength(1);
    expect(await all("SELECT user_id FROM reader_profile")).toEqual([]);
    expect(await all("SELECT post_id FROM post_stats")).toEqual([]);
  });

  it("accepts the secret Vercel Cron sends", async () => {
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ ok: true, at: RUN });
  });
});

describe("the three jobs", () => {
  it("writes post stats, builds profiles, and sweeps both tables", async () => {
    await run(
      `INSERT INTO reading_progress (user_id, post_id, depth, dwell_ms, finished, updated_at)
       VALUES ('reader','p1',1,300000,1,?)`,
      BASE - HOUR_MS,
    );
    await event("reader", "p1", "deep_read", BASE - HOUR_MS);
    await event("reader", "p1", "read", RUN - 181 * DAY_MS);
    await run(
      "INSERT INTO feed_seen (user_id, post_id, seen_at) VALUES ('reader','p1',?)",
      RUN - 25 * HOUR_MS,
    );

    const body = await (await call(`Bearer ${SECRET}`)).json();

    expect(body.postStats).toMatchObject({ posts: 1 });
    expect(body.profiles).toMatchObject({ readers: 1, failed: 0, errors: [] });
    expect(body.pruned).toEqual({ events: 1, seen: 1 });
    expect(typeof body.ms).toBe("number");

    expect(await one("SELECT * FROM post_stats WHERE post_id = 'p1'")).toMatchObject({
      reads: 1,
      finishes: 1,
      finish_rate: 1,
    });
    expect(await one("SELECT * FROM reader_profile WHERE user_id = 'reader'")).toMatchObject({
      last_processed_at: BASE,
      computed_at: RUN,
    });
    expect(
      (await all<{ key: string }>("SELECT key FROM affinity WHERE dimension = 'author'")).map(
        (r) => r.key,
      ),
    ).toEqual(["author"]);
  });

  it("is safe to run twice inside the same quarter hour", async () => {
    await event("reader", "p1", "read", BASE - HOUR_MS);
    await call(`Bearer ${SECRET}`);
    const first = await one<{ score: number }>(
      "SELECT score FROM affinity WHERE dimension = 'author'",
    );

    const body = await (await call(`Bearer ${SECRET}`)).json();
    // The reader is still selected — their watermark is the same instant the
    // range starts at — but the range is empty and the score does not move.
    expect(body.profiles.acts).toBe(0);
    expect(
      (await one<{ score: number }>("SELECT score FROM affinity WHERE dimension = 'author'"))?.score,
    ).toBe(first?.score);
  });
});
