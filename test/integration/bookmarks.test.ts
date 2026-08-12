import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, one, run, __setNow } from "@/lib/db";
import { bookmarkedIds } from "@/lib/posts";
import { withTestDb } from "../helpers/db";

// The action reaches for the session cookie through `next/headers` and for the
// router cache through `next/cache`, neither of which exists outside a request.
// The cookie jar is the only one of the two with behaviour worth faking: it is
// how a test says who is signed in.
const stub = vi.hoisted(() => ({ session: null as string | null }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      stub.session && name === "inscription_session" ? { name, value: stub.session } : undefined,
    set: () => {},
    delete: () => {},
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

const { toggleBookmark } = await import("@/app/actions");

withTestDb();

/** Fixture sessions never expire during a test: the clock these files pin is
    around 2023, and `currentUser()` refuses a session whose expiry has passed. */
const FAR_FUTURE = 4_000_000_000_000;

async function user(id: string) {
  await run("INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    id, id, "x", "", 1);
  await run(
    // A session with no expiry is not a session (migration 0004, lib/auth.ts),
    // so a fixture has to stamp one exactly as `createSession` does.
    "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?)",
    `s_${id}`, id, 1, 1, FAR_FUTURE,
  );
}

async function post(id: string, authorId: string, visibility = "public") {
  await run(
    `INSERT INTO posts (id, author_id, title, body, note, genre, visibility, comments_enabled,
                        word_count, published_at, created_at, updated_at)
     VALUES (?,?,?,?,'','fiction',?,1,100,1,1,1)`,
    id, authorId, `Post ${id}`, "words", visibility,
  );
}

async function saved(userId: string): Promise<string[]> {
  const rows = await all<{ post_id: string }>(
    "SELECT post_id FROM bookmarks WHERE user_id = ? ORDER BY created_at", userId,
  );
  return rows.map((r) => r.post_id);
}

beforeEach(async () => {
  stub.session = null;
  __setNow(() => 1_700_000_000_000);
  await user("reader");
  await user("author");
  await post("p1", "author");
});

describe("toggleBookmark", () => {
  it("saves and unsaves for the signed-in reader", async () => {
    stub.session = "s_reader";
    await toggleBookmark("p1", "/");
    expect(await saved("reader")).toEqual(["p1"]);

    await toggleBookmark("p1", "/");
    expect(await saved("reader")).toEqual([]);
  });

  it("does nothing for a signed-out visitor", async () => {
    await toggleBookmark("p1", "/");
    const rows = await all("SELECT 1 FROM bookmarks");
    expect(rows).toHaveLength(0);
  });

  it("ignores a post that does not exist", async () => {
    stub.session = "s_reader";
    await toggleBookmark("nope", "/");
    expect(await saved("reader")).toEqual([]);
  });

  it("refuses someone else's draft, and allows the author their own", async () => {
    await post("d1", "author", "draft");

    stub.session = "s_reader";
    await toggleBookmark("d1", "/");
    expect(await saved("reader")).toEqual([]);

    stub.session = "s_author";
    await toggleBookmark("d1", "/");
    expect(await saved("author")).toEqual(["d1"]);
  });

  // An unlisted piece is readable by anyone holding its URL, and a reader
  // holding it is entitled to keep it.
  it("allows an unlisted post", async () => {
    await post("u1", "author", "unlisted");
    stub.session = "s_reader";
    await toggleBookmark("u1", "/");
    expect(await saved("reader")).toEqual(["u1"]);
  });

  it("scopes the row it removes to the reader who owns it", async () => {
    stub.session = "s_reader";
    await toggleBookmark("p1", "/");
    stub.session = "s_author";
    await toggleBookmark("p1", "/");
    // The author's own tap must not clear the reader's list.
    await toggleBookmark("p1", "/");
    expect(await saved("author")).toEqual([]);
    expect(await saved("reader")).toEqual(["p1"]);
  });

  it("keeps one row per reader and post", async () => {
    stub.session = "s_reader";
    await toggleBookmark("p1", "/");
    await run("INSERT OR IGNORE INTO bookmarks (user_id, post_id, created_at) VALUES (?,?,?)",
      "reader", "p1", 2);
    const row = await one<{ n: number }>("SELECT COUNT(*) AS n FROM bookmarks");
    expect(row?.n).toBe(1);
  });
});

describe("bookmarkedIds", () => {
  it("returns only this reader's saves, out of the ids it was asked about", async () => {
    await post("p2", "author");
    await post("p3", "author");
    stub.session = "s_reader";
    await toggleBookmark("p1", "/");
    await toggleBookmark("p3", "/");
    stub.session = "s_author";
    await toggleBookmark("p2", "/");

    const mine = await bookmarkedIds("reader", ["p1", "p2"]);
    expect([...mine]).toEqual(["p1"]);
  });

  it("asks the database nothing when there is no reader or no stream", async () => {
    expect((await bookmarkedIds(null, ["p1"])).size).toBe(0);
    expect((await bookmarkedIds("reader", [])).size).toBe(0);
  });
});
