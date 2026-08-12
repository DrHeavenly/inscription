import { beforeEach, describe, expect, it } from "vitest";
import { run } from "@/lib/db";
import { bookmarks, continueReading, readingHistory } from "@/lib/library";
import {
  commentTree,
  discover,
  feed,
  postsByAuthor,
  recentActivity,
  trendingTags,
} from "@/lib/posts";
import { blockedBetween, isBlocking, mutedByReader } from "@/lib/visibility";
import { withTestDb } from "../helpers/db";

/**
 * The shared seam, from the outside: what a reader who has blocked someone, or
 * muted something, actually gets back from every list query on the site.
 *
 * These run against a real database rather than against the SQL fragments,
 * because the fragment being right and the parameters being spread at the wrong
 * position look identical until a query runs.
 */

withTestDb();

const user = (id: string) =>
  run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    id, id, "x", "", 1,
  );

const series = (id: string, authorId: string) =>
  run("INSERT INTO series (id, author_id, title, created_at) VALUES (?,?,?,?)", id, authorId, id, 1);

async function post(
  id: string,
  authorId: string,
  opts: { visibility?: string; seriesId?: string | null; at?: number } = {},
) {
  const { visibility = "public", seriesId = null, at = 100 } = opts;
  await run(
    `INSERT INTO posts (id, author_id, series_id, part_no, title, body, note, genre, visibility,
                        comments_enabled, word_count, published_at, created_at, updated_at)
     VALUES (?,?,?,1,?,?,'','fiction',?,1,900,?,?,?)`,
    id, authorId, seriesId, `Story ${id}`, "words", visibility,
    visibility === "draft" ? null : at, at, at,
  );
}

const tag = (postId: string, value: string) =>
  run("INSERT INTO post_tags (post_id, tag) VALUES (?,?)", postId, value);

const block = (blockerId: string, blockedId: string) =>
  run("INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)", blockerId, blockedId, 1);

const mute = (userId: string, kind: string, value: string) =>
  run("INSERT INTO mutes (user_id, kind, value, created_at) VALUES (?,?,?,?)", userId, kind, value, 1);

const comment = (id: string, postId: string, authorId: string, parentId: string | null = null) =>
  run(
    "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?,?,?,?,?,?)",
    id, postId, authorId, parentId, `remark ${id}`, 10,
  );

const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort();

beforeEach(async () => {
  await user("reader");
  await user("writer");
  await user("stranger");
});

describe("blocking removes a person from every list, in both directions", () => {
  beforeEach(async () => {
    await post("mine", "stranger");
    await post("theirs", "writer");
  });

  it("hides the blocked writer's work from the blocker's feed and search", async () => {
    await block("reader", "writer");
    expect(ids(await feed({ viewerId: "reader" }))).toEqual(["mine"]);
    expect(ids(await discover("Story", "reader"))).toEqual(["mine"]);
  });

  it("hides the blocker's work from the blocked writer, who filed nothing", async () => {
    await block("reader", "writer");
    await post("readers-own", "reader");
    expect(ids(await feed({ viewerId: "writer" }))).toEqual(["mine", "theirs"]);
    expect(ids(await discover("Story", "writer"))).toEqual(["mine", "theirs"]);
  });

  it("leaves everyone else's feed exactly as it was", async () => {
    await block("reader", "writer");
    expect(ids(await feed({ viewerId: "stranger" }))).toEqual(["mine", "theirs"]);
    expect(ids(await feed())).toEqual(["mine", "theirs"]);
  });

  it("empties the blocked writer's profile for the blocker", async () => {
    await block("reader", "writer");
    expect(await postsByAuthor("writer", false, "reader")).toEqual([]);
    expect(ids(await postsByAuthor("writer", false, "stranger"))).toEqual(["theirs"]);
  });

  it("takes the blocked writer out of the tag rail", async () => {
    await tag("theirs", "slipstream");
    await tag("mine", "essay");
    await block("reader", "writer");
    expect((await trendingTags("reader")).map((t) => t.tag)).toEqual(["essay"]);
    expect((await trendingTags(null)).map((t) => t.tag)).toEqual(["essay", "slipstream"]);
  });

  it("keeps a blocked pair out of each other's shelves", async () => {
    await run(
      "INSERT INTO bookmarks (user_id, post_id, created_at) VALUES (?,?,?)", "reader", "theirs", 5,
    );
    await run(
      `INSERT INTO reading_progress (user_id, post_id, depth, dwell_ms, finished, updated_at)
       VALUES (?,?,?,?,?,?)`, "reader", "theirs", 0.4, 1000, 0, 5,
    );
    await run(
      `INSERT INTO reading_events (id, user_id, post_id, kind, depth, dwell_ms, word_count, created_at)
       VALUES (?,?,?,?,?,?,?,?)`, "e1", "reader", "theirs", "partial", 0.4, 1000, 900, 5,
    );

    expect((await bookmarks("reader")).map((r) => r.post_id)).toEqual(["theirs"]);
    await block("reader", "writer");
    expect(await bookmarks("reader")).toEqual([]);
    expect(await continueReading("reader")).toEqual([]);
    expect(await readingHistory("reader")).toEqual([]);
  });

  it("removes the blocked person's remarks, and anything hanging off them", async () => {
    await comment("c1", "theirs", "stranger");
    await comment("c2", "theirs", "writer");
    await comment("c3", "theirs", "reader", "c2");

    const before = await commentTree("theirs", "reader");
    expect(before.map((c) => c.id)).toEqual(["c1", "c2"]);

    await block("reader", "writer");
    const after = await commentTree("theirs", "reader");
    // c2 is the blocked writer's; c3 answered it and is not stood up alone.
    expect(after.map((c) => c.id)).toEqual(["c1"]);
    // Everyone else still sees the whole thread.
    expect((await commentTree("theirs", "stranger")).map((c) => c.id)).toEqual(["c1", "c2"]);
  });

  it("keeps a blocked person out of the activity rail", async () => {
    await post("readers-own", "reader");
    await comment("c1", "readers-own", "writer");
    const before = await recentActivity("reader");
    expect(before.some((i) => i.text.startsWith("writer replied"))).toBe(true);

    await block("reader", "writer");
    const after = await recentActivity("reader");
    expect(after.some((i) => i.text.startsWith("writer replied"))).toBe(false);
    expect(after.some((i) => i.text.includes("published Story theirs"))).toBe(false);
  });

  /**
   * The third arm of the activity rail, which the two assertions above do not
   * reach. `toggleBlock` deletes the follow rows in both directions when a
   * block is filed, so in the ordinary flow this row would already be gone —
   * which is precisely why the query needs its own clause rather than a
   * dependency on another action's cleanup. The follow is written directly
   * here, as a seed script or a write racing the block would write it.
   */
  it("keeps a blocked person out of the rail even when their follow row survived", async () => {
    await run(
      "INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?,?,?)",
      "writer", "reader", 50,
    );
    const before = await recentActivity("reader");
    expect(before.some((i) => i.text === "writer followed you")).toBe(true);

    await block("reader", "writer");
    const after = await recentActivity("reader");
    expect(after.some((i) => i.text === "writer followed you")).toBe(false);
  });

  it("answers `blockedBetween` from either side, and never about yourself", async () => {
    await block("reader", "writer");
    expect(await blockedBetween("reader", "writer")).toBe(true);
    expect(await blockedBetween("writer", "reader")).toBe(true);
    expect(await blockedBetween("stranger", "writer")).toBe(false);
    expect(await blockedBetween("reader", "reader")).toBe(false);
    expect(await blockedBetween(null, "writer")).toBe(false);
    // The one-way question is only ever used to draw the control.
    expect(await isBlocking("reader", "writer")).toBe(true);
    expect(await isBlocking("writer", "reader")).toBe(false);
  });
});

describe("muting is soft: out of the lists, never out of reach", () => {
  beforeEach(async () => {
    await series("s1", "writer");
    await post("tagged", "stranger");
    await post("byWriter", "writer");
    await post("inSeries", "stranger", { seriesId: "s1" });
    await tag("tagged", "grimdark");
  });

  it("drops a muted tag, author or series from the feed and from search", async () => {
    await mute("reader", "tag", "grimdark");
    await mute("reader", "author", "writer");
    await mute("reader", "series", "s1");
    expect(await feed({ viewerId: "reader" })).toEqual([]);
    expect(await discover("Story", "reader")).toEqual([]);
    // And for nobody else.
    expect(ids(await feed({ viewerId: "stranger" }))).toEqual(["byWriter", "inSeries", "tagged"]);
  });

  it("mutes only the kind it names", async () => {
    // The value of an author mute is a user id; the same string as a tag mute
    // must not match the author.
    await mute("reader", "tag", "writer");
    expect(ids(await feed({ viewerId: "reader" }))).toEqual(["byWriter", "inSeries", "tagged"]);
  });

  it("leaves a muted author's profile and the reader's own shelves alone", async () => {
    await run(
      "INSERT INTO bookmarks (user_id, post_id, created_at) VALUES (?,?,?)", "reader", "byWriter", 5,
    );
    await mute("reader", "author", "writer");

    // §2.5: the piece is still there when the reader goes looking for it.
    expect(ids(await postsByAuthor("writer", false, "reader"))).toEqual(["byWriter"]);
    // A bookmark was a deliberate act of saving; a mute is not an unsaving.
    expect((await bookmarks("reader")).map((r) => r.post_id)).toEqual(["byWriter"]);
  });

  it("leaves a muted person's remarks in the thread they were made in", async () => {
    await comment("c1", "tagged", "writer");
    await mute("reader", "author", "writer");
    expect((await commentTree("tagged", "reader")).map((c) => c.id)).toEqual(["c1"]);
  });

  it("lists what a reader has muted, with something readable beside it", async () => {
    await mute("reader", "author", "writer");
    await mute("reader", "series", "s1");
    await mute("reader", "tag", "grimdark");
    const rows = await mutedByReader("reader");
    expect(rows.map((r) => [r.kind, r.label])).toEqual([
      ["author", "writer"],
      ["series", "s1"],
      ["tag", "grimdark"],
    ]);
  });
});

describe("the rules that were there before still are", () => {
  it("keeps drafts author-only and unlisted pieces out of every listing", async () => {
    await post("draft", "writer", { visibility: "draft" });
    await post("unlisted", "writer", { visibility: "unlisted" });
    await post("open", "writer");

    expect(ids(await feed({ viewerId: "reader" }))).toEqual(["open"]);
    expect(ids(await feed({ viewerId: "writer" }))).toEqual(["open"]);
    expect(ids(await discover("Story", "writer"))).toEqual(["open"]);
    expect(ids(await postsByAuthor("writer", false, "reader"))).toEqual(["open"]);
    // The author's own profile keeps both, which is what `includePrivate` is.
    expect(ids(await postsByAuthor("writer", true, "writer"))).toEqual([
      "draft", "open", "unlisted",
    ]);
  });

  it("never hands someone else's draft to a shelf, however it got there", async () => {
    await post("draft", "writer", { visibility: "draft" });
    await run(
      "INSERT INTO bookmarks (user_id, post_id, created_at) VALUES (?,?,?)", "reader", "draft", 5,
    );
    expect(await bookmarks("reader")).toEqual([]);
    // The author's own shelf still holds it.
    await run(
      "INSERT INTO bookmarks (user_id, post_id, created_at) VALUES (?,?,?)", "writer", "draft", 5,
    );
    expect((await bookmarks("writer")).map((r) => r.post_id)).toEqual(["draft"]);
  });
});
