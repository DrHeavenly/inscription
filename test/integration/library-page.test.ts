import { readdirSync } from "node:fs";
import path from "node:path";
import { isValidElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, one, run, __setNow } from "@/lib/db";
import { withTestDb } from "../helpers/db";

/**
 * The library from the outside: the two pages a reader actually lands on, and
 * the actions their controls call.
 *
 * test/integration/library.test.ts proves the queries in lib/library.ts scope
 * correctly when handed a user id. That leaves the question this file exists
 * for — whether the pages ever hand them anyone else's id, and whether the
 * clear control is bounded by the session rather than by its argument. The
 * guard is real code here: `currentUser()` reads the session cookie through the
 * jar below, so "signed in as this reader" is expressed only by which session
 * id the cookie carries, exactly as a browser would express it.
 */
const stub = vi.hoisted(() => ({ session: null as string | null }));

/** `redirect()` throws in Next, and the page's control flow depends on it: the
    line after it dereferences the user it has just proved absent. A mock that
    returned would test a page that cannot exist. */
const nav = vi.hoisted(() => {
  class Redirected extends Error {
    constructor(readonly to: string) {
      super(`redirect: ${to}`);
    }
  }
  return { Redirected };
});

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      stub.session && name === "inscription_session" ? { name, value: stub.session } : undefined,
    set: () => {},
    delete: () => {},
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new nav.Redirected(to);
  },
  usePathname: () => "/library",
}));

const LibraryPage = (await import("@/app/library/page")).default;
const HistoryPage = (await import("@/app/library/history/page")).default;
const { clearReadingHistory, toggleBookmark } = await import("@/app/actions");

withTestDb();

const HOUR = 3_600_000;
const NOW = 1_700_000_000_000;

/** Fixture sessions never expire during a test: the clock these files pin is
    around 2023, and `currentUser()` refuses a session whose expiry has passed. */
const FAR_FUTURE = 4_000_000_000_000;

async function user(id: string) {
  await run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    id, id, "x", "", 1,
  );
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
     VALUES (?,?,?,?,'','fiction',?,1,900,1,1,1)`,
    id, authorId, `Story ${id}`, "words", visibility,
  );
}

const progress = (userId: string, postId: string, depth: number, finished: number, at: number) =>
  run(
    `INSERT INTO reading_progress (user_id, post_id, depth, dwell_ms, finished, updated_at)
     VALUES (?,?,?,?,?,?)`,
    userId, postId, depth, 60_000, finished, at,
  );

const event = (userId: string, postId: string, kind: string, at: number) =>
  run(
    `INSERT INTO reading_events (id, user_id, post_id, kind, depth, dwell_ms, word_count, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    `e_${userId}_${postId}_${at}`, userId, postId, kind, 0.5, 60_000, 900, at,
  );

/**
 * What a page put on screen, read off the element tree rather than a renderer:
 * every shelf row carries its row in a `post` prop, so the ids are the answer
 * to "whose library is this", and the visible strings are the answer to "was
 * anything drawn where a missing piece used to be".
 */
function shown(node: ReactNode, out = { ids: [] as string[], text: [] as string[] }) {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.text.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) shown(child as ReactNode, out);
    return out;
  }
  if (isValidElement(node)) {
    const props = node.props as Record<string, unknown>;
    const row = props.post as { post_id?: unknown; title?: unknown } | undefined;
    if (row && typeof row.post_id === "string") {
      out.ids.push(row.post_id);
      out.text.push(String(row.title ?? ""));
    }
    for (const key of ["meta", "children", "action"]) {
      shown(props[key] as ReactNode, out);
    }
  }
  return out;
}

const library = async () => shown(await LibraryPage());
const history = async () => shown(await HistoryPage());

beforeEach(async () => {
  stub.session = null;
  __setNow(() => NOW);
  await user("reader");
  await user("stranger");
  await user("author");
});

describe("who the library belongs to", () => {
  it("sends a signed-out visitor to sign in, from both surfaces", async () => {
    await expect(LibraryPage()).rejects.toBeInstanceOf(nav.Redirected);
    await expect(LibraryPage()).rejects.toMatchObject({ to: "/login" });
    await expect(HistoryPage()).rejects.toMatchObject({ to: "/login" });
  });

  it("treats an expired session as signed out, not as its former owner", async () => {
    await post("p1", "author");
    await progress("reader", "p1", 0.4, 0, NOW);
    stub.session = "s_reader";
    expect((await library()).ids).toEqual(["p1"]);

    await run("DELETE FROM sessions WHERE id = ?", "s_reader");
    await expect(LibraryPage()).rejects.toMatchObject({ to: "/login" });
    await expect(HistoryPage()).rejects.toMatchObject({ to: "/login" });
  });

  it("never shows one reader another reader's shelf", async () => {
    await post("mine", "author");
    await post("theirs", "author");
    await progress("reader", "mine", 0.3, 0, NOW - HOUR);
    await progress("stranger", "theirs", 0.3, 0, NOW);
    stub.session = "s_reader";
    await toggleBookmark("mine", "/library");
    stub.session = "s_stranger";
    await toggleBookmark("theirs", "/library");

    stub.session = "s_reader";
    const mine = await library();
    expect(new Set(mine.ids)).toEqual(new Set(["mine"]));
    expect(mine.text.join(" ")).not.toContain("Story theirs");

    stub.session = "s_stranger";
    expect(new Set((await library()).ids)).toEqual(new Set(["theirs"]));
  });

  it("never shows one reader another reader's history or count", async () => {
    await post("p1", "author");
    await event("reader", "p1", "read", NOW - HOUR);
    await event("stranger", "p1", "deep_read", NOW - 2 * HOUR);
    await event("stranger", "p1", "glance", NOW - 3 * HOUR);

    stub.session = "s_reader";
    const mine = await history();
    expect(mine.ids).toEqual(["p1"]);
    expect(mine.text.join(" ")).toContain("Read ·");
    expect(mine.text.join(" ")).not.toContain("Read closely");
    expect(mine.text.join(" ")).toContain("1 reading");

    stub.session = "s_stranger";
    expect((await history()).text.join(" ")).toContain("2 readings");
  });

  // Neither surface takes a route parameter, so there is no URL that could ask
  // for a reader by name in the first place — the id always comes from the
  // cookie. This is the structural half of the assertion above.
  it("has no route that names a reader", () => {
    const root = path.join(process.cwd(), "app", "library");
    const names = readdirSync(root, { recursive: true, encoding: "utf8" });
    expect(names.filter((n) => n.includes("["))).toEqual([]);
    expect(LibraryPage.length).toBe(0);
    expect(HistoryPage.length).toBe(0);
  });
});

describe("clearing the history", () => {
  beforeEach(async () => {
    await post("p1", "author");
    await post("p2", "author");
    for (const who of ["reader", "stranger"]) {
      await event(who, "p1", "read", NOW - HOUR);
      await event(who, "p2", "glance", NOW - 2 * HOUR);
      await progress(who, "p1", 0.5, 0, NOW - HOUR);
    }
  });

  const owners = async (table: string) => {
    const rows = await all<{ user_id: string }>(
      `SELECT DISTINCT user_id FROM ${table} ORDER BY user_id`,
    );
    return rows.map((r) => r.user_id);
  };

  it("takes the calling reader's rows and leaves every other reader's", async () => {
    stub.session = "s_reader";
    await clearReadingHistory();

    expect(await owners("reading_events")).toEqual(["stranger"]);
    expect(await owners("reading_progress")).toEqual(["stranger"]);

    stub.session = "s_stranger";
    expect((await history()).ids).toEqual(["p1", "p2"]);
  });

  it("deletes nothing for a signed-out visitor", async () => {
    await clearReadingHistory();
    expect(await owners("reading_events")).toEqual(["reader", "stranger"]);
    expect(await owners("reading_progress")).toEqual(["reader", "stranger"]);
  });

  it("empties the reader's own two surfaces but not their shelf", async () => {
    stub.session = "s_reader";
    await toggleBookmark("p1", "/library");
    await clearReadingHistory();

    const shelf = await library();
    expect(shelf.ids).toEqual(["p1"]);
    expect(shelf.text.join(" ")).toContain("Nothing in progress");

    const past = await history();
    expect(past.ids).toEqual([]);
    expect(past.text.join(" ")).toContain("Nothing recorded yet");
  });
});

describe("bookmarks on the shelf", () => {
  beforeEach(async () => {
    await post("p1", "author");
  });

  it("appears when saved, goes when unsaved, and only for the reader who saved it", async () => {
    stub.session = "s_reader";
    await toggleBookmark("p1", "/library");
    expect((await library()).ids).toEqual(["p1"]);

    stub.session = "s_stranger";
    expect((await library()).ids).toEqual([]);
    expect((await library()).text.join(" ")).toContain("No bookmarks yet");

    // The stranger's own tap must not disturb the reader's shelf.
    await toggleBookmark("p1", "/library");
    stub.session = "s_reader";
    expect((await library()).ids).toEqual(["p1"]);

    await toggleBookmark("p1", "/library");
    const after = await library();
    expect(after.ids).toEqual([]);
    expect(after.text.join(" ")).toContain("No bookmarks yet");
    stub.session = "s_stranger";
    expect((await library()).ids).toEqual(["p1"]);
  });

  it("drops a saved piece that is deleted rather than drawing a row with no story in it", async () => {
    stub.session = "s_reader";
    await toggleBookmark("p1", "/library");
    await progress("reader", "p1", 0.4, 0, NOW);
    await event("reader", "p1", "partial", NOW - HOUR);

    await run("DELETE FROM posts WHERE id = ?", "p1");

    const shelf = await library();
    expect(shelf.ids).toEqual([]);
    expect(shelf.text.join(" ")).toContain("No bookmarks yet");
    expect(shelf.text.join(" ")).toContain("Nothing in progress");
    expect(shelf.text.join(" ")).not.toContain("Story p1");
    expect((await history()).ids).toEqual([]);
  });

  it("drops a saved piece its author turns back into a draft, but not for the author", async () => {
    stub.session = "s_reader";
    await toggleBookmark("p1", "/library");
    stub.session = "s_author";
    await toggleBookmark("p1", "/library");
    await run("UPDATE posts SET visibility = 'draft' WHERE id = ?", "p1");

    stub.session = "s_reader";
    const shelf = await library();
    expect(shelf.ids).toEqual([]);
    expect(shelf.text.join(" ")).not.toContain("Story p1");
    // The bookmark itself survives: the reader did not unsave it, and the piece
    // reappearing is the author's to decide.
    expect(await one("SELECT 1 FROM bookmarks WHERE user_id = 'reader'")).toBeTruthy();

    stub.session = "s_author";
    expect((await library()).ids).toEqual(["p1"]);
  });

  // An unlisted piece stays: the reader holds its URL, and the shelf is where
  // they kept it.
  it("keeps a saved unlisted piece", async () => {
    await post("u1", "author", "unlisted");
    stub.session = "s_reader";
    await toggleBookmark("u1", "/library");
    expect((await library()).ids).toEqual(["u1"]);
  });
});

describe("continue reading", () => {
  it("lists what is unfinished, newest first, and drops a piece once it is finished", async () => {
    await post("early", "author");
    await post("late", "author");
    await post("done", "author");
    await progress("reader", "early", 0.2, 0, NOW - 2 * HOUR);
    await progress("reader", "late", 0.6, 0, NOW - HOUR);
    await progress("reader", "done", 1, 1, NOW);

    stub.session = "s_reader";
    const shelf = await library();
    expect(shelf.ids).toEqual(["late", "early"]);
    expect(shelf.text.join(" ")).toContain("60% in");
    expect(shelf.text.join(" ")).not.toContain("Story done");
  });

  it("shows a finished piece on the shelf only because it was bookmarked, and says so", async () => {
    await post("done", "author");
    stub.session = "s_reader";
    await toggleBookmark("done", "/library");
    await progress("reader", "done", 1, 1, NOW);

    const shelf = await library();
    expect(shelf.ids).toEqual(["done"]);
    expect(shelf.text.join(" ")).toContain("Finished");
    expect(shelf.text.join(" ")).toContain("Nothing in progress");
  });
});
