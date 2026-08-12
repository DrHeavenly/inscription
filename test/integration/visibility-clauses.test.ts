import { beforeEach, describe, expect, it } from "vitest";
import { all, run } from "@/lib/db";
import {
  ALWAYS,
  and,
  blockedUsers,
  commentScope,
  isBlocking,
  isMuted,
  mutedByReader,
  notBlocked,
  notMuted,
  notSomeoneElsesDraft,
  postScope,
  publiclyListed,
} from "@/lib/visibility";
import { withTestDb } from "../helpers/db";

/**
 * `lib/visibility.ts` on its own, run as SQL.
 *
 * test/unit/visibility-seam.test.ts reads the fragments as strings and
 * test/integration/visibility.test.ts asks the site's own queries what they
 * return; between them sits the thing that breaks silently — a fragment that is
 * correct English SQL, spread at a position where its `?`s bind to somebody
 * else's parameters. So every clause here is interpolated into a query that
 * carries parameters *before and after* it, and the answer is checked against
 * rows. A clause that binds one place to the left still parses, still runs, and
 * quietly answers a different question.
 *
 * This is the seam every surface composes. A hole here is a hole everywhere.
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
  { visibility = "public", seriesId = null as string | null, genre = "fiction", published = true } = {},
) {
  await run(
    `INSERT INTO posts (id, author_id, series_id, part_no, title, body, note, genre, visibility,
                        comments_enabled, word_count, published_at, created_at, updated_at)
     VALUES (?,?,?,1,?,?,'',?,?,1,900,?,1,1)`,
    id, authorId, seriesId, `Story ${id}`, "words", genre, visibility,
    visibility !== "draft" && published ? 100 : null,
  );
}

const tag = (postId: string, value: string) =>
  run("INSERT INTO post_tags (post_id, tag) VALUES (?,?)", postId, value);

const block = (blockerId: string, blockedId: string) =>
  run(
    "INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)",
    blockerId, blockedId, 1,
  );

const mute = (userId: string, kind: string, value: string) =>
  run("INSERT INTO mutes (user_id, kind, value, created_at) VALUES (?,?,?,?)", userId, kind, value, 1);

const comment = (id: string, postId: string, authorId: string) =>
  run(
    "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?,?,?,NULL,?,?)",
    id, postId, authorId, `remark ${id}`, 10,
  );

/**
 * Runs a clause the way a real surface does: with one parameter bound ahead of
 * the fragment and one behind it. Both are true of every row, so anything they
 * change about the result is a binding error and nothing else.
 */
async function scoped(
  sql: string,
  params: unknown[],
  { alias = "p", table = "posts" } = {},
): Promise<string[]> {
  const rows = await all<{ id: string }>(
    `SELECT ${alias}.id FROM ${table} ${alias}
      WHERE ${alias}.id != ? AND (${sql}) AND ${alias}.created_at >= ?
      ORDER BY ${alias}.id`,
    "no-such-row",
    ...params,
    0,
  );
  return rows.map((r) => r.id);
}

beforeEach(async () => {
  await user("reader");
  await user("writer");
  await user("stranger");
});

describe("a clause binds where it is interpolated, not where it was written", () => {
  beforeEach(async () => {
    await post("a", "writer");
    await post("b", "stranger");
  });

  it("survives parameters on both sides of it", async () => {
    await block("reader", "writer");
    const scope = postScope("reader");
    expect(await scoped(scope.sql, scope.params)).toEqual(["b"]);
  });

  it("puts its parameters in the order of its own question marks", async () => {
    await mute("reader", "author", "stranger");
    await block("reader", "writer");
    const scope = postScope("reader");
    expect(scope.sql.split("?").length - 1).toBe(scope.params.length);
    expect(await scoped(scope.sql, scope.params)).toEqual([]);

    // Spread one position late, the fragment still parses and still runs: the
    // leading `id != ?` eats the first of the scope's parameters and the mute
    // subquery is asked about a reader who does not exist, so the muted
    // writer's piece comes back. That is the failure mode this file is for.
    const misbound = await all<{ id: string }>(
      `SELECT p.id FROM posts p
        WHERE p.id != ? AND (${scope.sql}) AND p.created_at >= ?
        ORDER BY p.id`,
      ...scope.params,
      "no-such-row",
      0,
    );
    expect(misbound.map((r) => r.id)).toEqual(["b"]);
  });

  it("asks the database for nothing at all on behalf of a signed-out reader", async () => {
    const scope = postScope(null);
    expect(scope.params).toEqual([]);
    expect(await scoped(scope.sql, [])).toEqual(["a", "b"]);
  });

  it("works under whatever alias the query gave the table", async () => {
    await block("reader", "writer");
    const scope = postScope("reader", { alias: "px" });
    expect(await scoped(scope.sql, scope.params, { alias: "px" })).toEqual(["b"]);
  });
});

describe("what a listing is allowed to contain", () => {
  beforeEach(async () => {
    await post("open", "writer");
    await post("quiet", "writer", { visibility: "unlisted" });
    await post("mine", "reader", { visibility: "draft" });
    await post("theirs", "writer", { visibility: "draft" });
    await post("unpublished", "writer", { published: false });
  });

  it("keeps a public listing to what was published in public", async () => {
    const clause = publiclyListed();
    expect(await scoped(clause.sql, clause.params)).toEqual(["open"]);
    // A public row with no publication date is a piece mid-flight, not a piece.
    const scope = postScope("reader");
    expect(await scoped(scope.sql, scope.params)).toEqual(["open"]);
  });

  it("lets a shelf hold the reader's own draft and an unlisted piece they were given", async () => {
    const scope = postScope("reader", { listing: "readable" });
    expect(await scoped(scope.sql, scope.params)).toEqual(["mine", "open", "quiet", "unpublished"]);
  });

  it("never lets a shelf hold somebody else's draft", async () => {
    const clause = notSomeoneElsesDraft("reader");
    expect(await scoped(clause.sql, clause.params)).not.toContain("theirs");
    // And a signed-out reader has no draft of their own to be excepted.
    const anon = notSomeoneElsesDraft(null);
    expect(anon.params).toEqual([]);
    expect(await scoped(anon.sql, anon.params)).toEqual(["open", "quiet", "unpublished"]);
  });
});

describe("blocking, in either direction and against any column", () => {
  beforeEach(async () => {
    await post("theirs", "writer");
    await post("mine", "reader");
    await post("neutral", "stranger");
  });

  it("hides the pair from each other whichever of them filed it", async () => {
    await block("reader", "writer");
    const readers = postScope("reader");
    expect(await scoped(readers.sql, readers.params)).toEqual(["mine", "neutral"]);
    const writers = postScope("writer");
    expect(await scoped(writers.sql, writers.params)).toEqual(["neutral", "theirs"]);
    // The row was written one way round; the clause reads it both ways.
    expect(await isBlocking("reader", "writer")).toBe(true);
    expect(await isBlocking("writer", "reader")).toBe(false);
  });

  it("filters any column that names a person, not only a post's author", async () => {
    await comment("c1", "neutral", "writer");
    await comment("c2", "neutral", "stranger");
    await block("writer", "reader");
    const clause = notBlocked("reader", "c.author_id");
    const rows = await all<{ id: string }>(
      `SELECT c.id FROM comments c WHERE c.post_id = ? AND (${clause.sql}) ORDER BY c.id`,
      "neutral",
      ...clause.params,
    );
    expect(rows.map((r) => r.id)).toEqual(["c2"]);
  });

  it("says nothing about a reader who has blocked nobody", async () => {
    expect(notBlocked(null, "p.author_id")).toEqual(ALWAYS);
    const scope = postScope("stranger");
    expect(await scoped(scope.sql, scope.params)).toEqual(["mine", "neutral", "theirs"]);
  });

  it("lists the blocker's own blocks, newest first", async () => {
    await block("reader", "writer");
    await run(
      "INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)",
      "reader", "stranger", 9,
    );
    expect((await blockedUsers("reader")).map((b) => b.handle)).toEqual(["stranger", "writer"]);
    // Not a list of who has blocked you: that is nobody's business but theirs.
    expect(await blockedUsers("writer")).toEqual([]);
  });
});

describe("muting, all three kinds in one pass", () => {
  beforeEach(async () => {
    await series("s1", "writer");
    await post("byAuthor", "writer");
    await post("inSeries", "stranger", { seriesId: "s1" });
    await post("tagged", "stranger");
    await tag("tagged", "grimdark");
    await tag("tagged", "novella");
  });

  it("removes an author, a series and a tag together", async () => {
    await mute("reader", "author", "writer");
    await mute("reader", "series", "s1");
    await mute("reader", "tag", "grimdark");
    const scope = postScope("reader");
    expect(await scoped(scope.sql, scope.params)).toEqual([]);
  });

  it("matches a tag through the join table, and only the tag named", async () => {
    await mute("reader", "tag", "novella");
    const clause = notMuted("reader");
    expect(await scoped(clause.sql, clause.params)).toEqual(["byAuthor", "inSeries"]);
    await run("DELETE FROM mutes");
    await mute("reader", "tag", "novell");
    expect(await scoped(clause.sql, clause.params)).toEqual(["byAuthor", "inSeries", "tagged"]);
  });

  it("never lets one kind's value match another kind's column", async () => {
    // `writer` is an author id; as a tag it must match nothing at all.
    await mute("reader", "tag", "writer");
    await mute("reader", "author", "s1");
    const clause = notMuted("reader");
    expect(await scoped(clause.sql, clause.params)).toEqual(["byAuthor", "inSeries", "tagged"]);
  });

  it("goes stale rather than broken when what it named is deleted", async () => {
    await mute("reader", "series", "s1");
    await run("UPDATE posts SET series_id = NULL WHERE series_id = ?", "s1");
    await run("DELETE FROM series WHERE id = ?", "s1");
    const clause = notMuted("reader");
    expect(await scoped(clause.sql, clause.params)).toEqual(["byAuthor", "inSeries", "tagged"]);
    // The row survives, labelled with the only thing left of what it named.
    expect((await mutedByReader("reader")).map((m) => [m.kind, m.label])).toEqual([
      ["series", "s1"],
    ]);
  });

  it("is one reader's, and answers about one exact thing", async () => {
    await mute("reader", "author", "writer");
    const strangers = postScope("stranger");
    expect(await scoped(strangers.sql, strangers.params)).toEqual([
      "byAuthor", "inSeries", "tagged",
    ]);
    expect(await isMuted("reader", "author", "writer")).toBe(true);
    expect(await isMuted("reader", "author", "stranger")).toBe(false);
    expect(await isMuted("reader", "tag", "writer")).toBe(false);
    expect(await isMuted("stranger", "author", "writer")).toBe(false);
  });

  it("is off where a shelf asked for it to be off, and blocks stay on", async () => {
    await mute("reader", "author", "writer");
    await block("reader", "stranger");
    const shelf = postScope("reader", { listing: "readable", mutes: false });
    expect(await scoped(shelf.sql, shelf.params)).toEqual(["byAuthor"]);
  });
});

describe("comments are scoped by blocks alone", () => {
  beforeEach(async () => {
    await post("p1", "writer");
    await comment("c_writer", "p1", "writer");
    await comment("c_stranger", "p1", "stranger");
  });

  const thread = async (viewerId: string | null) => {
    const scope = commentScope(viewerId);
    const rows = await all<{ id: string }>(
      `SELECT c.id FROM comments c WHERE c.post_id = ? AND (${scope.sql}) ORDER BY c.id`,
      "p1",
      ...scope.params,
    );
    return rows.map((r) => r.id);
  };

  it("empties a blocked person's remarks out of the room", async () => {
    await block("reader", "writer");
    expect(await thread("reader")).toEqual(["c_stranger"]);
    expect(await thread("stranger")).toEqual(["c_stranger", "c_writer"]);
    expect(await thread(null)).toEqual(["c_stranger", "c_writer"]);
  });

  it("leaves a muted person's remarks where they were", async () => {
    // Deliberate: muting is about a feed, and a thread with holes in it reads
    // as a broken thread rather than as a filtered one.
    await mute("reader", "author", "writer");
    expect(await thread("reader")).toEqual(["c_stranger", "c_writer"]);
  });
});

describe("the composer itself", () => {
  it("is the identity clause when every part of it says nothing", () => {
    expect(and()).toEqual(ALWAYS);
    expect(and(ALWAYS, ALWAYS, ALWAYS)).toEqual(ALWAYS);
  });

  it("parenthesises each part, so an OR inside one cannot escape it", async () => {
    await post("open", "writer");
    await post("mine", "reader", { visibility: "draft" });
    // `notSomeoneElsesDraft` is the fragment with the OR in it. ANDed with a
    // false clause, an unparenthesised version would still return the draft.
    const clause = and(notSomeoneElsesDraft("reader"), { sql: "p.genre = ?", params: ["poetry"] });
    expect(await scoped(clause.sql, clause.params)).toEqual([]);
    expect(clause.params).toEqual(["reader", "poetry"]);
  });
});
