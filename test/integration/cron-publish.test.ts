import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { all, one, run, __setNow } from "@/lib/db";
import { searchPosts } from "@/lib/search";
import { withTestDb } from "../helpers/db";

vi.mock("next/cache", () => ({
  revalidatePath: () => {},
  revalidateTag: () => {},
  unstable_cache: (fn: unknown) => fn,
}));

const { GET } = await import("@/app/api/cron/publish/route");

withTestDb();

const AT = 1_760_000_000_000;
const SECRET = "a-long-random-cron-secret";
const saved = process.env.CRON_SECRET;

const call = (auth?: string) =>
  GET(new Request("https://example.test/api/cron/publish", {
    headers: auth ? { authorization: auth } : {},
  }));

async function scheduled(id: string, publishAt: number | null, visibility = "draft") {
  await run(
    `INSERT INTO posts (id, author_id, series_id, part_no, title, body, note, genre,
       visibility, comments_enabled, word_count, published_at, publish_at, created_at, updated_at)
     VALUES (?,?,NULL,NULL,?,?,'','',?,1,3,NULL,?,?,?)`,
    id, "u_mira", `Piece ${id}`, "the caravan road", visibility, publishAt, AT, AT,
  );
}

beforeEach(async () => {
  __setNow(() => AT);
  process.env.CRON_SECRET = SECRET;
  await run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    "u_mira", "mirevale", "x", "", AT,
  );
  await run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    "u_reader", "reader", "x", "", AT,
  );
});

afterEach(() => {
  if (saved === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = saved;
});

describe("the secret", () => {
  it("refuses a missing secret", async () => {
    expect((await call()).status).toBe(401);
  });

  it("refuses a wrong secret", async () => {
    expect((await call("Bearer not-the-secret")).status).toBe(401);
  });

  it("refuses a secret of a different length without throwing", async () => {
    expect((await call("Bearer x")).status).toBe(401);
  });

  it("fails closed, and distinguishably, when the server has none configured", async () => {
    delete process.env.CRON_SECRET;
    expect((await call(`Bearer ${SECRET}`)).status).toBe(503);
  });

  it("accepts the secret and forbids caching the reply", async () => {
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("publishes nothing at all when the call is refused", async () => {
    await scheduled("p_due", AT - 1000);
    await call("Bearer wrong");
    const row = await one<{ visibility: string }>("SELECT visibility FROM posts WHERE id = 'p_due'");
    expect(row?.visibility).toBe("draft");
  });
});

describe("what is due", () => {
  it("publishes a draft whose time has passed", async () => {
    await scheduled("p_due", AT - 1000);
    const res = await call(`Bearer ${SECRET}`);
    expect(await res.json()).toMatchObject({ ok: true, published: 1 });

    const row = await one<{ visibility: string; published_at: number; publish_at: number | null }>(
      "SELECT visibility, published_at, publish_at FROM posts WHERE id = 'p_due'",
    );
    expect(row?.visibility).toBe("public");
    // Both, together: a public row with a null published_at is invisible to
    // every list in the app, which would be publishing into silence.
    expect(row?.published_at).toBe(AT);
    expect(row?.publish_at).toBeNull();
  });

  it("leaves a draft whose time has not come", async () => {
    await scheduled("p_later", AT + 60_000);
    await call(`Bearer ${SECRET}`);
    const row = await one<{ visibility: string }>("SELECT visibility FROM posts WHERE id = 'p_later'");
    expect(row?.visibility).toBe("draft");
  });

  it("ignores a draft with no scheduled time", async () => {
    await scheduled("p_plain", null);
    await call(`Bearer ${SECRET}`);
    const row = await one<{ visibility: string }>("SELECT visibility FROM posts WHERE id = 'p_plain'");
    expect(row?.visibility).toBe("draft");
  });

  it("never touches a piece that is already public", async () => {
    await scheduled("p_public", AT - 1000, "public");
    const res = await call(`Bearer ${SECRET}`);
    expect(await res.json()).toMatchObject({ published: 0 });
  });
});

describe("publishing is idempotent", () => {
  it("does not publish the same piece twice across two runs", async () => {
    await scheduled("p_due", AT - 1000);
    const first = await (await call(`Bearer ${SECRET}`)).json();
    const second = await (await call(`Bearer ${SECRET}`)).json();
    expect(first).toMatchObject({ published: 1 });
    expect(second).toMatchObject({ published: 0, due: 0 });
  });

  it("notifies the author exactly once, however many runs overlap", async () => {
    await scheduled("p_due", AT - 1000);
    await call(`Bearer ${SECRET}`);
    await call(`Bearer ${SECRET}`);
    const rows = await all<{ n: number }>(
      "SELECT COUNT(*) AS n FROM notifications WHERE user_id = 'u_mira' AND kind = 'scheduled'",
    );
    expect(Number(rows[0].n)).toBe(1);
  });

  it("tells the followers of the author, through the ordinary publish path", async () => {
    await run(
      "INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?,?,?)",
      "u_reader", "u_mira", AT,
    );
    await scheduled("p_due", AT - 1000);
    await call(`Bearer ${SECRET}`);
    const rows = await all<{ kind: string }>(
      "SELECT kind FROM notifications WHERE user_id = 'u_reader'",
    );
    expect(rows.map((r) => r.kind)).toEqual(["publish"]);
  });
});

describe("a scheduled piece joins the rest of the platform on publication", () => {
  it("becomes searchable, which a draft is not", async () => {
    await scheduled("p_due", AT - 1000);
    expect(await searchPosts("caravan", null)).toEqual([]);
    await call(`Bearer ${SECRET}`);
    expect((await searchPosts("caravan", null)).map((h) => h.id)).toEqual(["p_due"]);
  });
});
