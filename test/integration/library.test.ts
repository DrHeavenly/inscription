import { beforeEach, describe, expect, it } from "vitest";
import { all, run } from "@/lib/db";
import {
  bookmarks,
  clearHistory,
  continueReading,
  historyCount,
  readingHistory,
} from "@/lib/library";
import { withTestDb } from "../helpers/db";

withTestDb();

const user = (id: string) =>
  run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    id, id, "x", "", 1,
  );

const post = (id: string, authorId: string, visibility = "public", words = 1000) =>
  run(
    `INSERT INTO posts (id, author_id, title, body, visibility, word_count, published_at, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    id, authorId, `title ${id}`, "body", visibility, words, 10, 10, 10,
  );

const progress = (userId: string, postId: string, depth: number, finished: number, at: number) =>
  run(
    `INSERT INTO reading_progress (user_id, post_id, depth, dwell_ms, finished, updated_at)
     VALUES (?,?,?,?,?,?)`,
    userId, postId, depth, 1000, finished, at,
  );

const event = (userId: string, postId: string, kind: string, at: number) =>
  run(
    `INSERT INTO reading_events (id, user_id, post_id, kind, depth, dwell_ms, word_count, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    `e${userId}${postId}${at}`, userId, postId, kind, 0.5, 1000, 1000, at,
  );

const bookmark = (userId: string, postId: string, at: number) =>
  run("INSERT INTO bookmarks (user_id, post_id, created_at) VALUES (?,?,?)", userId, postId, at);

beforeEach(async () => {
  await user("reader");
  await user("writer");
});

describe("continue reading", () => {
  it("lists unfinished pieces most recently read first, and drops finished ones", async () => {
    await post("p1", "writer");
    await post("p2", "writer");
    await post("p3", "writer");
    await progress("reader", "p1", 0.4, 0, 100);
    await progress("reader", "p2", 0.6, 0, 300);
    await progress("reader", "p3", 1, 1, 400);

    const rows = await continueReading("reader");
    expect(rows.map((r) => r.post_id)).toEqual(["p2", "p1"]);
    expect(rows[0]).toMatchObject({ title: "title p2", handle: "writer", depth: 0.6 });
  });

  it("holds nobody else's progress", async () => {
    await user("stranger");
    await post("p1", "writer");
    await progress("stranger", "p1", 0.4, 0, 100);
    expect(await continueReading("reader")).toEqual([]);
  });
});

describe("what the reader may no longer see", () => {
  beforeEach(async () => {
    await post("public", "writer");
    await post("unlisted", "writer", "unlisted");
    await post("draft", "writer", "draft");
    for (const id of ["public", "unlisted", "draft"]) {
      await progress("reader", id, 0.3, 0, 100);
      await event("reader", id, "partial", 100);
      await bookmark("reader", id, 100);
    }
  });

  it("keeps unlisted pieces, which the reader already has the URL for", async () => {
    const shelves = [
      (await continueReading("reader")).map((r) => r.post_id),
      (await bookmarks("reader")).map((r) => r.post_id),
      (await readingHistory("reader")).map((r) => r.post_id),
    ];
    for (const shelf of shelves) expect(shelf).toContain("unlisted");
  });

  it("hides another author's draft from every shelf", async () => {
    const shelves = [
      (await continueReading("reader")).map((r) => r.post_id),
      (await bookmarks("reader")).map((r) => r.post_id),
      (await readingHistory("reader")).map((r) => r.post_id),
    ];
    for (const shelf of shelves) expect(shelf).not.toContain("draft");
  });

  it("drops a piece the moment its author turns it back into a draft", async () => {
    expect((await readingHistory("reader")).map((r) => r.post_id)).toContain("public");
    await run("UPDATE posts SET visibility = 'draft' WHERE id = ?", "public");
    expect((await readingHistory("reader")).map((r) => r.post_id)).not.toContain("public");
    expect((await continueReading("reader")).map((r) => r.post_id)).not.toContain("public");
    expect((await bookmarks("reader")).map((r) => r.post_id)).not.toContain("public");
  });

  it("shows the author their own draft, since they can still open it", async () => {
    await progress("writer", "draft", 0.3, 0, 100);
    expect((await continueReading("writer")).map((r) => r.post_id)).toEqual(["draft"]);
  });

  it("leaves no hole where a deleted piece was", async () => {
    await run("DELETE FROM posts WHERE id = ?", "public");
    for (const row of await readingHistory("reader")) expect(row.title).toBeTruthy();
    expect((await readingHistory("reader")).map((r) => r.post_id)).not.toContain("public");
  });
});

describe("bookmarks", () => {
  it("lists newest first and carries whatever progress exists", async () => {
    await post("read", "writer");
    await post("untouched", "writer");
    await progress("reader", "read", 0.5, 0, 50);
    await bookmark("reader", "read", 100);
    await bookmark("reader", "untouched", 200);

    const rows = await bookmarks("reader");
    expect(rows.map((r) => r.post_id)).toEqual(["untouched", "read"]);
    expect(rows[0].depth).toBeNull();
    expect(rows[1].depth).toBe(0.5);
  });

  it("does not pick up another reader's progress on the same piece", async () => {
    await post("p1", "writer");
    await bookmark("reader", "p1", 100);
    await progress("writer", "p1", 0.9, 1, 50);
    const [row] = await bookmarks("reader");
    expect(row.depth).toBeNull();
    expect(row.finished).toBeNull();
  });
});

describe("reading history", () => {
  // Two sittings on one piece have to fall in different hours: the ledger is
  // unique on (user, post, hour), which is the deduplication the beacon leans on.
  const HOUR = 3_600_000;

  it("returns sittings newest first", async () => {
    await post("p1", "writer");
    await post("p2", "writer");
    await event("reader", "p1", "read", HOUR);
    await event("reader", "p2", "glance", 2 * HOUR);
    await event("reader", "p1", "deep_read", 3 * HOUR);

    const rows = await readingHistory("reader");
    expect(rows.map((r) => [r.post_id, r.kind])).toEqual([
      ["p1", "deep_read"],
      ["p2", "glance"],
      ["p1", "read"],
    ]);
  });

  it("counts every event held, including ones no longer showable", async () => {
    await post("visible", "writer");
    await post("hidden", "writer", "draft");
    await event("reader", "visible", "read", 100);
    await event("reader", "hidden", "read", 200);
    expect((await readingHistory("reader")).length).toBe(1);
    expect(await historyCount("reader")).toBe(2);
  });
});

describe("clearing the history", () => {
  it("takes this reader's events and progress and nothing else", async () => {
    await post("p1", "writer");
    await event("reader", "p1", "read", 100);
    await event("writer", "p1", "read", 100);
    await progress("reader", "p1", 0.5, 0, 100);
    await progress("writer", "p1", 0.5, 0, 100);
    await bookmark("reader", "p1", 100);

    await clearHistory("reader");

    expect(await historyCount("reader")).toBe(0);
    expect(await continueReading("reader")).toEqual([]);
    expect((await bookmarks("reader")).map((r) => r.post_id)).toEqual(["p1"]);
    expect(await historyCount("writer")).toBe(1);
    expect(await all("SELECT user_id FROM reading_progress")).toEqual([{ user_id: "writer" }]);
  });

  // §3.7 promises the reading history clears, and §3.3's rows are that history
  // added up. Leaving the profile behind would delete the evidence and keep the
  // conclusion — and its watermark would let the next recompute carry the
  // decayed copy forward from a ledger that no longer exists.
  it("takes the affinity this reader's ledger produced with it", async () => {
    await post("p1", "writer");
    await event("reader", "p1", "read", 100);
    await run(
      "INSERT INTO affinity (user_id, dimension, key, score, updated_at) VALUES (?,?,?,?,?)",
      "reader", "author", "writer", 3, 100,
    );
    await run(
      "INSERT INTO affinity (user_id, dimension, key, score, updated_at) VALUES (?,?,?,?,?)",
      "writer", "author", "reader", 3, 100,
    );
    await run(
      `INSERT INTO reader_profile (user_id, median_words, reads_30d, finish_rate, signal_mass,
                                   computed_at, last_processed_at)
       VALUES ('reader', 1000, 1, 1, 3, 100, 100)`,
    );

    await clearHistory("reader");

    expect(await all("SELECT user_id FROM affinity")).toEqual([{ user_id: "writer" }]);
    expect(await all("SELECT user_id FROM reader_profile")).toEqual([]);
  });
});
