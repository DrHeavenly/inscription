import { isValidElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, run, __setNow } from "@/lib/db";
import { withTestDb } from "../helpers/db";

/**
 * §2.4 from both ends: what writes a notification, what refuses to, and what
 * one reader's inbox contains afterwards.
 *
 * `next/headers` is the only mock with behaviour in it — the cookie jar is how
 * a test says who is signed in — so every authorisation check runs for real:
 * `currentUser()` resolves the session out of this database, and the block
 * guards inside the actions are the shipped ones.
 *
 * The negative half of this file matters as much as the positive half. A
 * reaction, a follow and a bookmark are each exercised here for the express
 * purpose of asserting that the table is still empty afterwards.
 */
const stub = vi.hoisted(() => ({ session: null as string | null }));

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
  headers: async () => ({ get: () => null }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new nav.Redirected(to);
  },
  notFound: () => {},
}));

const {
  addComment,
  publishPost,
  toggleBookmark,
  toggleBlock,
  toggleFollow,
  toggleMute,
  toggleReaction,
  toggleSeriesFollow,
  updatePostSettings,
} = await import("@/app/actions");
const { notificationsFor, unreadCount } = await import("@/lib/notifications");
const { commentTree } = await import("@/lib/posts");
const NotificationsPage = (await import("@/app/notifications/page")).default;

withTestDb();

const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
/** Fixture sessions never expire during a test: `currentUser()` refuses a
    session whose expiry has passed, and this file's clock is around 2023. */
const FAR_FUTURE = 4_000_000_000_000;

async function user(id: string) {
  await run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    id, id, "x", "", 1,
  );
  await run(
    "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?)",
    `s_${id}`, id, 1, 1, FAR_FUTURE,
  );
}

const post = (id: string, authorId: string, visibility = "public", seriesId: string | null = null) =>
  run(
    `INSERT INTO posts (id, author_id, series_id, title, body, note, genre, visibility,
                        comments_enabled, word_count, published_at, created_at, updated_at)
     VALUES (?,?,?,?,?,'','fiction',?,1,900,1,1,1)`,
    id, authorId, seriesId, `Story ${id}`, "words", visibility,
  );

type Note = {
  user_id: string;
  kind: string;
  actor_id: string | null;
  post_id: string | null;
  comment_id: string | null;
  read_at: number | null;
};

const notes = () =>
  all<Note>(
    "SELECT user_id, kind, actor_id, post_id, comment_id, read_at FROM notifications ORDER BY user_id, kind",
  );

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

const say = (session: string, postId: string, body: string, parentId?: string) => {
  stub.session = session;
  return addComment({}, form({ postId, body, ...(parentId ? { parentId } : {}) }));
};

/** Every string and href a rendered tree puts on screen. Function components
    are called rather than mocked, so the page's own phrasing is what is read. */
function text(node: ReactNode, out: string[] = []): string[] {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) text(child as ReactNode, out);
    return out;
  }
  if (isValidElement(node)) {
    const props = node.props as Record<string, unknown>;
    if (typeof node.type === "function") {
      return text((node.type as (p: unknown) => ReactNode)(props), out);
    }
    if (typeof props.href === "string") out.push(props.href);
    text(props.children as ReactNode, out);
  }
  return out;
}

const page = async () => (await text(await NotificationsPage())).join(" | ");

beforeEach(async () => {
  stub.session = null;
  __setNow(() => NOW);
  await user("reader");
  await user("writer");
  await user("stranger");
  await post("p1", "writer");
});

describe("a remark", () => {
  it("tells the author of the piece, and never the person who wrote it", async () => {
    await say("s_reader", "p1", "This held me.");
    expect(await notes()).toEqual([
      { user_id: "writer", kind: "comment", actor_id: "reader", post_id: "p1", comment_id: expect.any(String), read_at: null },
    ]);
  });

  it("tells the author of the remark being answered, and the author of the piece", async () => {
    await say("s_reader", "p1", "First.");
    const [first] = await all<{ id: string }>("SELECT id FROM comments");
    await run("DELETE FROM notifications");

    await say("s_stranger", "p1", "Answering you.", first.id);
    expect(await notes()).toEqual([
      { user_id: "reader", kind: "reply", actor_id: "stranger", post_id: "p1", comment_id: expect.any(String), read_at: null },
      { user_id: "writer", kind: "comment", actor_id: "stranger", post_id: "p1", comment_id: expect.any(String), read_at: null },
    ]);
  });

  it("tells one person once, in the most specific voice that applies", async () => {
    // The writer answering a remark on their own piece: the reader is both the
    // person answered and — were they the author — the person commented on.
    await say("s_writer", "p1", "Thank you for reading.");
    expect(await notes()).toEqual([]);

    await say("s_reader", "p1", "A remark on the writer's piece.");
    const [remark] = await all<{ id: string }>("SELECT id FROM comments WHERE author_id = 'reader'");
    await run("DELETE FROM notifications");
    await say("s_writer", "p1", "Answering on my own piece.", remark.id);
    expect(await notes()).toEqual([
      { user_id: "reader", kind: "reply", actor_id: "writer", post_id: "p1", comment_id: expect.any(String), read_at: null },
    ]);
  });

  it("says nothing at all when the remark was refused", async () => {
    stub.session = "s_reader";
    const refused = await addComment({}, form({ postId: "p1", body: "   " }));
    expect(refused.error).toBeTruthy();
    expect(await notes()).toEqual([]);
  });
});

describe("mentions", () => {
  it("notifies a handle that exists, resolved by the server", async () => {
    await say("s_reader", "p1", "@stranger you should read this.");
    const mention = (await notes()).find((n) => n.kind === "mention");
    expect(mention).toMatchObject({ user_id: "stranger", actor_id: "reader", post_id: "p1" });
  });

  it("writes one row for the person named and one for the author, and no others", async () => {
    await say("s_reader", "p1", "@stranger you should read this.");
    expect(await notes()).toEqual([
      { user_id: "stranger", kind: "mention", actor_id: "reader", post_id: "p1", comment_id: expect.any(String), read_at: null },
      { user_id: "writer", kind: "comment", actor_id: "reader", post_id: "p1", comment_id: expect.any(String), read_at: null },
    ]);
  });

  it("names the same person twice in one remark and tells them once", async () => {
    await say("s_reader", "p1", "@stranger — and again, @stranger.");
    expect((await notes()).filter((n) => n.kind === "mention")).toHaveLength(1);
  });

  it("leaves a handle that does not exist as plain text", async () => {
    await say("s_reader", "p1", "@nobody_at_all and @stranger.");
    expect((await notes()).filter((n) => n.kind === "mention").map((n) => n.user_id)).toEqual([
      "stranger",
    ]);
    const [root] = await commentTree("p1", "reader");
    expect(root.mentions).toEqual(["stranger"]);
  });

  it("does not read an email address as a mention", async () => {
    await say("s_reader", "p1", "Write to writer@stranger.com about it.");
    expect((await notes()).filter((n) => n.kind === "mention")).toEqual([]);
  });

  it("does not tell someone twice about the same remark", async () => {
    // The piece's author, named in a remark on their own piece: one row, and it
    // is the comment rather than the mention.
    await say("s_reader", "p1", "@writer this is yours.");
    expect(await notes()).toEqual([
      { user_id: "writer", kind: "comment", actor_id: "reader", post_id: "p1", comment_id: expect.any(String), read_at: null },
    ]);
  });

  it("does not notify the person doing the mentioning", async () => {
    await say("s_writer", "p1", "@writer talking to myself.");
    expect(await notes()).toEqual([]);
  });

  it("cannot reach past a block", async () => {
    stub.session = "s_stranger";
    await toggleBlock("reader", "/u/reader");
    await say("s_reader", "p1", "@stranger hello again.");
    expect((await notes()).filter((n) => n.kind === "mention")).toEqual([]);
  });
});

describe("a publication", () => {
  beforeEach(async () => {
    stub.session = "s_reader";
    await toggleFollow("writer", "/u/writer");
    await run("DELETE FROM notifications");
  });

  const publish = (fields: Record<string, string> = {}) => {
    stub.session = "s_writer";
    return expect(
      publishPost({}, form({ title: "A new piece", body: "Some words.", ...fields })),
    ).rejects.toBeInstanceOf(nav.Redirected);
  };

  it("tells the people who follow the writer, and not the writer", async () => {
    await publish();
    expect(await notes()).toEqual([
      { user_id: "reader", kind: "publish", actor_id: "writer", post_id: expect.any(String), comment_id: null, read_at: null },
    ]);
  });

  it("tells nobody about a draft, or about an unlisted piece", async () => {
    await publish({ visibility: "draft" });
    await publish({ visibility: "unlisted" });
    expect(await notes()).toEqual([]);
  });

  it("announces a piece made public later, and announces it only once", async () => {
    await publish({ visibility: "draft" });
    const [draft] = await all<{ id: string }>("SELECT id FROM posts WHERE visibility = 'draft'");
    stub.session = "s_writer";
    await updatePostSettings({}, form({ postId: draft.id, visibility: "public" }));
    expect(await notes()).toHaveLength(1);

    await updatePostSettings({}, form({ postId: draft.id, visibility: "draft" }));
    await updatePostSettings({}, form({ postId: draft.id, visibility: "public" }));
    expect(await notes()).toHaveLength(1);
  });

  it("calls a new part of a followed series by its name", async () => {
    await run("INSERT INTO series (id, author_id, title, created_at) VALUES (?,?,?,?)",
      "se1", "writer", "The Salt Road", 1);
    await run("INSERT INTO series_follows (user_id, series_id, created_at) VALUES (?,?,?)",
      "reader", "se1", 1);
    await publish({ seriesId: "se1" });
    expect((await notes()).map((n) => n.kind)).toEqual(["series_part"]);
  });

  it("respects a mute on the writer, and a mute on one of the piece's tags", async () => {
    stub.session = "s_reader";
    await toggleMute("author", "writer", "/");
    await publish();
    expect(await notes()).toEqual([]);

    stub.session = "s_reader";
    await toggleMute("author", "writer", "/");
    await toggleMute("tag", "ghosts", "/");
    await publish({ tags: "ghosts, salt" });
    expect(await notes()).toEqual([]);
  });

  it("respects a block in either direction", async () => {
    stub.session = "s_writer";
    await toggleBlock("reader", "/u/reader");
    await publish();
    expect(await notes()).toEqual([]);
  });
});

describe("a series follow", () => {
  /**
   * The two follows pulled apart, which is the whole reason a series follow
   * exists (§2.2): the reader has committed to the work and not to its writer,
   * the stranger to the writer and not to this work. One publication, and each
   * of them hears about it in their own voice — or, for the third person here,
   * not at all.
   */
  beforeEach(async () => {
    await user("passerby");
    await run("INSERT INTO series (id, author_id, title, created_at) VALUES (?,?,?,?)",
      "se1", "writer", "The Salt Road", 1);
    stub.session = "s_reader";
    await toggleSeriesFollow("se1", "/series/se1");
    stub.session = "s_stranger";
    await toggleFollow("writer", "/u/writer");
    await run("DELETE FROM notifications");
  });

  const publishPart = () => {
    stub.session = "s_writer";
    return expect(
      publishPost({}, form({ title: "Part two", body: "Some words.", seriesId: "se1" })),
    ).rejects.toBeInstanceOf(nav.Redirected);
  };

  it("is what brings the next part, with no follow on the writer behind it", async () => {
    await publishPart();
    expect(await notes()).toEqual([
      { user_id: "reader", kind: "series_part", actor_id: "writer", post_id: expect.any(String), comment_id: null, read_at: null },
      { user_id: "stranger", kind: "publish", actor_id: "writer", post_id: expect.any(String), comment_id: null, read_at: null },
    ]);
  });

  it("stops bringing it the moment it is dropped", async () => {
    stub.session = "s_reader";
    await toggleSeriesFollow("se1", "/series/se1");
    await publishPart();
    expect((await notes()).map((n) => n.user_id)).toEqual(["stranger"]);
  });

  it("says nothing about a piece the writer published outside the series", async () => {
    stub.session = "s_writer";
    await expect(
      publishPost({}, form({ title: "A standalone", body: "Some words." })),
    ).rejects.toBeInstanceOf(nav.Redirected);
    // The stranger follows the writer and hears about anything; the reader
    // asked for one work and is told about that work only.
    expect((await notes()).map((n) => [n.user_id, n.kind])).toEqual([["stranger", "publish"]]);
  });
});

describe("what is never a notification", () => {
  it("is a reaction", async () => {
    stub.session = "s_reader";
    await toggleReaction("p1", "held", "/s/p1");
    expect(await notes()).toEqual([]);
  });

  it("is a new follower", async () => {
    stub.session = "s_reader";
    await toggleFollow("writer", "/u/writer");
    expect(await notes()).toEqual([]);
  });

  it("is a bookmark", async () => {
    stub.session = "s_reader";
    await toggleBookmark("p1", "/s/p1");
    expect(await notes()).toEqual([]);
  });

  it("has no kind that could carry a milestone or a nudge", async () => {
    const { NOTIFICATION_KINDS } = await import("@/lib/notifications");
    expect([...NOTIFICATION_KINDS]).toEqual([
      "comment", "reply", "mention", "publish", "series_part", "scheduled", "moderation",
    ]);
  });
});

describe("an inbox", () => {
  it("agrees with the count in the header, before and after a block", async () => {
    await say("s_reader", "p1", "One.");
    await say("s_stranger", "p1", "Two.");
    expect(await unreadCount("writer")).toBe(2);
    expect(await notificationsFor("writer")).toHaveLength(2);

    stub.session = "s_writer";
    await toggleBlock("stranger", "/u/stranger");
    expect(await unreadCount("writer")).toBe(1);
    expect((await notificationsFor("writer")).map((n) => n.actor_id)).toEqual(["reader"]);
  });

  it("drops a notification whose piece has gone, and keeps one that never named a piece", async () => {
    await say("s_reader", "p1", "About the piece.");
    await run(
      `INSERT INTO notifications (id, user_id, kind, actor_id, post_id, comment_id, created_at)
       VALUES ('n_mod', 'writer', 'moderation', NULL, NULL, NULL, ?)`,
      NOW,
    );
    expect(await unreadCount("writer")).toBe(2);

    await run("DELETE FROM posts WHERE id = 'p1'");
    expect((await notificationsFor("writer")).map((n) => n.kind)).toEqual(["moderation"]);
  });

  it("never names somebody else's draft, however the notification got there", async () => {
    // A writer mentioning a stranger in a remark on their own unpublished
    // piece. The row is written; the inbox refuses to show it, because the
    // title of a draft is the draft's author's business (AGENTS.md).
    await post("d1", "writer", "draft");
    await say("s_writer", "d1", "@stranger look at this before I publish.");
    expect(await all("SELECT 1 FROM notifications")).toHaveLength(1);
    expect(await notificationsFor("stranger")).toEqual([]);
    expect(await unreadCount("stranger")).toBe(0);

    // Published, and the same row is now something the reader may see.
    await run("UPDATE posts SET visibility = 'public' WHERE id = 'd1'");
    expect((await notificationsFor("stranger")).map((n) => n.post_title)).toEqual(["Story d1"]);
  });

  it("belongs to one reader and nobody else", async () => {
    await say("s_reader", "p1", "For the writer.");
    expect(await notificationsFor("reader")).toEqual([]);
    expect(await unreadCount("reader")).toBe(0);
  });
});

describe("the page", () => {
  it("sends a signed-out visitor to sign in", async () => {
    await expect(NotificationsPage()).rejects.toMatchObject({ to: "/login" });
  });

  it("names what happened, links to it, and groups by day", async () => {
    await say("s_reader", "p1", "@writer a remark worth quoting.");
    __setNow(() => NOW + DAY);
    await say("s_stranger", "p1", "The next day.");
    __setNow(() => NOW + DAY);

    stub.session = "s_writer";
    const shown = await page();
    expect(shown).toContain("/u/reader | reader |  commented on ");
    expect(shown).toContain("/s/p1/comments");
    expect(shown).toContain("a remark worth quoting");
    expect(shown).toContain("Today");
    expect(shown).toContain("Yesterday");
  });

  it("marks the inbox read on the way past, and says so to nobody else", async () => {
    await say("s_reader", "p1", "Read me.");
    stub.session = "s_writer";
    await page();
    expect((await notes()).map((n) => n.read_at)).toEqual([NOW]);
    expect(await unreadCount("writer")).toBe(0);
  });

  it("is brief when there is nothing in it", async () => {
    stub.session = "s_reader";
    expect(await page()).toContain("Nothing yet.");
  });
});
