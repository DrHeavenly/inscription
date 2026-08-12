import { beforeEach, describe, expect, it } from "vitest";
import { run, __setNow } from "@/lib/db";
import {
  MARK_CLOSE,
  MARK_OPEN,
  deleteCommentFromIndex,
  deletePostFromIndex,
  indexComment,
  indexPost,
  rebuildIndex,
  searchComments,
  searchPosts,
  toMatchQuery,
} from "@/lib/search";
import { withTestDb } from "../helpers/db";

withTestDb();

const AT = 1_760_000_000_000;

async function user(id: string, handle: string) {
  await run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    id, handle, "x", "", AT,
  );
}

async function post(
  id: string,
  authorId: string,
  title: string,
  body: string,
  visibility = "public",
) {
  await run(
    `INSERT INTO posts (id, author_id, series_id, part_no, title, body, note, genre,
       visibility, comments_enabled, word_count, published_at, created_at, updated_at)
     VALUES (?,?,NULL,NULL,?,?,'','',?,1,?,?,?,?)`,
    id, authorId, title, body, visibility,
    body.split(/\s+/).length, visibility === "draft" ? null : AT, AT, AT,
  );
  await indexPost({ id, title, body });
}

beforeEach(async () => {
  __setNow(() => AT);
  await user("u_mira", "mirevale");
  await user("u_reader", "reader");
});

describe("toMatchQuery — what a reader types is not FTS5 syntax", () => {
  it("quotes each token so punctuation cannot be a syntax error", () => {
    expect(toMatchQuery("don't stop")).toBe('"don" AND "t" AND "stop"*');
    expect(toMatchQuery("salt-road")).toBe('"salt" AND "road"*');
  });

  it("neutralises the operators a reader may type as ordinary words", () => {
    // Unquoted, FTS5 would read these as boolean operators and either change the
    // meaning of the search or fail outright.
    expect(toMatchQuery("cats AND dogs")).toBe('"cats" AND "and" AND "dogs"*');
    expect(toMatchQuery("NEAR")).toBe('"near"*');
  });

  it("prefix-matches the final token so results arrive while typing", () => {
    expect(toMatchQuery("carav")).toBe('"carav"*');
  });

  it("is empty for input with nothing searchable in it", () => {
    expect(toMatchQuery("   ")).toBe("");
    expect(toMatchQuery("!!! ???")).toBe("");
  });

  it("caps the number of tokens rather than building an unbounded query", () => {
    const many = Array.from({ length: 40 }, (_, i) => `w${i}`).join(" ");
    expect(toMatchQuery(many).split(" AND ")).toHaveLength(12);
  });
});

describe("searchPosts", () => {
  it("finds a phrase in the body, which discover() deliberately never reads", async () => {
    await post("p1", "u_mira", "Low Water", "She walked the caravan road at dusk.");
    const hits = await searchPosts("caravan road", null);
    expect(hits.map((h) => h.id)).toEqual(["p1"]);
  });

  it("stems, so a reader searching one form finds another", async () => {
    await post("p1", "u_mira", "Low Water", "She walked the caravan road at dusk.");
    const hits = await searchPosts("walking", null);
    expect(hits.map((h) => h.id)).toEqual(["p1"]);
  });

  it("marks the match in context rather than returning markup", async () => {
    await post("p1", "u_mira", "Low Water", "She walked the caravan road at dusk.");
    const [hit] = await searchPosts("caravan", null);
    expect(hit.excerpt).toContain(`${MARK_OPEN}caravan${MARK_CLOSE}`);
    expect(hit.excerpt).not.toContain("<");
  });

  it("ranks a title match above a body match", async () => {
    await post("p1", "u_mira", "The Caravan", "Nothing about roads here at all.");
    await post("p2", "u_mira", "Low Water", "She walked the caravan road at dusk.");
    const hits = await searchPosts("caravan", null);
    expect(hits[0].id).toBe("p1");
  });

  it("returns nothing for an empty or unsearchable query", async () => {
    await post("p1", "u_mira", "Low Water", "She walked the caravan road at dusk.");
    expect(await searchPosts("", null)).toEqual([]);
    expect(await searchPosts("!!!", null)).toEqual([]);
  });
});

describe("search answers to lib/visibility.ts, not to the index", () => {
  it("never surfaces a draft to another reader, though the index holds it", async () => {
    await post("p_draft", "u_mira", "Unfinished", "the caravan road", "draft");
    expect(await searchPosts("caravan", "u_reader")).toEqual([]);
    expect(await searchPosts("caravan", null)).toEqual([]);
  });

  it("does not surface a draft even to its own author", async () => {
    // Search uses the ordinary listing scope, so it reaches public, published
    // writing and nothing else. A writer therefore cannot search their own desk.
    // Stated here as a decision rather than left as a surprise: admitting the
    // viewer's own drafts needs a scope that does not also admit unlisted work,
    // which §5.2 forbids search from ever returning.
    await post("p_draft", "u_mira", "Unfinished", "the caravan road", "draft");
    expect(await searchPosts("caravan", "u_mira")).toEqual([]);
  });

  it("never surfaces an unlisted piece — its URL is the permission", async () => {
    await post("p_unlisted", "u_mira", "Aside", "the caravan road", "unlisted");
    expect(await searchPosts("caravan", "u_reader")).toEqual([]);
  });

  it("hides a blocked person's writing, in both directions", async () => {
    await post("p1", "u_mira", "Low Water", "the caravan road");
    await run(
      "INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)",
      "u_reader", "u_mira", AT,
    );
    expect(await searchPosts("caravan", "u_reader")).toEqual([]);

    await run("DELETE FROM blocks");
    await run(
      "INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)",
      "u_mira", "u_reader", AT,
    );
    expect(await searchPosts("caravan", "u_reader")).toEqual([]);
  });
});

describe("the index tracks the rows it mirrors", () => {
  it("drops a deleted post, and its comments with it", async () => {
    await post("p1", "u_mira", "Low Water", "the caravan road");
    await run(
      "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?,?,?,NULL,?,?)",
      "c1", "p1", "u_reader", "a remark about caravans", AT,
    );
    await indexComment({ id: "c1", postId: "p1", body: "a remark about caravans" });

    expect(await searchPosts("caravan", null)).toHaveLength(1);
    expect(await searchComments("caravans", null)).toHaveLength(1);

    await run("DELETE FROM posts WHERE id = 'p1'");
    await deletePostFromIndex("p1");

    expect(await searchPosts("caravan", null)).toEqual([]);
    expect(await searchComments("caravans", null)).toEqual([]);
  });

  it("drops a deleted comment", async () => {
    await post("p1", "u_mira", "Low Water", "the road");
    await run(
      "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?,?,?,NULL,?,?)",
      "c1", "p1", "u_reader", "a remark about caravans", AT,
    );
    await indexComment({ id: "c1", postId: "p1", body: "a remark about caravans" });
    await run("DELETE FROM comments WHERE id = 'c1'");
    await deleteCommentFromIndex("c1");
    expect(await searchComments("caravans", null)).toEqual([]);
  });

  it("re-indexing a post replaces its entry rather than duplicating it", async () => {
    await post("p1", "u_mira", "Low Water", "the caravan road");
    await indexPost({ id: "p1", title: "Low Water", body: "the caravan road" });
    expect(await searchPosts("caravan", null)).toHaveLength(1);
  });

  it("rebuilds from the tables, which is the answer to a forgotten call path", async () => {
    await post("p1", "u_mira", "Low Water", "the caravan road");
    // Simulate drift: a path that changed the row without touching the index.
    await run("UPDATE posts SET body = 'a completely different scene' WHERE id = 'p1'");
    expect(await searchPosts("caravan", null)).toHaveLength(1);

    const counts = await rebuildIndex();
    expect(counts.posts).toBe(1);
    expect(await searchPosts("caravan", null)).toEqual([]);
    expect(await searchPosts("scene", null)).toHaveLength(1);
  });
});
