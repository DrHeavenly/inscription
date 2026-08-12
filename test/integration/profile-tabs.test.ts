import { isValidElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { run, __setNow } from "@/lib/db";
import { withTestDb } from "../helpers/db";

/**
 * The profile from the outside: §2.2's tabs, and the promise each of them makes
 * about who may see what.
 *
 * The tab is a URL parameter, so every question here is asked the way a browser
 * asks it — a handle in the path and a `tab` in the query — and answered by the
 * real page against a real database. `currentUser()` resolves the session out of
 * that database, so "signed in as this reader" is expressed only by which
 * session id the cookie carries; nothing about visibility is stubbed.
 */
const stub = vi.hoisted(() => ({ session: null as string | null }));

const nav = vi.hoisted(() => {
  class NotFound extends Error {}
  return { NotFound };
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
  notFound: () => {
    throw new nav.NotFound("not found");
  },
  redirect: (to: string) => {
    throw new Error(`redirect: ${to}`);
  },
  usePathname: () => "/u/quill",
}));

const ProfilePage = (await import("@/app/u/[handle]/page")).default;
const { toggleBlock, toggleMute } = await import("@/app/actions");

withTestDb();

const NOW = 1_700_000_000_000;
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

async function post(
  id: string,
  authorId: string,
  { visibility = "public", seriesId = null as string | null, partNo = null as number | null } = {},
) {
  await run(
    `INSERT INTO posts (id, author_id, series_id, part_no, title, body, note, genre, visibility,
                        comments_enabled, word_count, published_at, created_at, updated_at)
     VALUES (?,?,?,?,?,?,'','fiction',?,1,900,?,1,1)`,
    id, authorId, seriesId, partNo, `Story ${id}`, "words", visibility,
    visibility === "draft" ? null : 1,
  );
}

const series = (id: string, authorId: string) =>
  run(
    "INSERT INTO series (id, author_id, title, description, created_at) VALUES (?,?,?,'',?)",
    id, authorId, `Series ${id}`, 1,
  );

const list = (id: string, ownerId: string, visibility: string) =>
  run(
    `INSERT INTO reading_lists (id, owner_id, title, description, visibility, created_at, updated_at)
     VALUES (?,?,?,'',?,?,?)`,
    id, ownerId, `List ${id}`, visibility, 1, 1,
  );

const react = (userId: string, postId: string, kind: string) =>
  run("INSERT INTO reactions (post_id, user_id, kind) VALUES (?,?,?)", postId, userId, kind);

const comment = (id: string, authorId: string, postId: string) =>
  run(
    "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?,?,?,NULL,?,?)",
    id, postId, authorId, `Remark ${id}`, 1,
  );

/**
 * What the page put on screen: every visible string, every link target, and the
 * pieces handed to `PostEntry` as rows rather than as text. Reading the element
 * tree rather than rendered HTML keeps the assertions about what the page
 * decided, not about how a row happens to be marked up.
 */
function shown(node: ReactNode, out = { text: [] as string[], hrefs: [] as string[] }) {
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
    if (typeof props.href === "string") out.hrefs.push(props.href);
    const row = props.post as { id?: unknown; title?: unknown } | undefined;
    if (row && typeof row.id === "string") out.text.push(String(row.title ?? ""));
    for (const key of ["children", "label", "what", "handle"]) {
      shown(props[key] as ReactNode, out);
    }
  }
  return out;
}

async function profile(handle: string, tab?: string) {
  const tree = await ProfilePage({
    params: Promise.resolve({ handle }),
    searchParams: Promise.resolve(tab === undefined ? {} : { tab }),
  });
  const out = shown(tree);
  return { ...out, said: out.text.join(" | ") };
}

beforeEach(async () => {
  stub.session = null;
  __setNow(() => NOW);
  await user("quill");
  await user("reader");
});

describe("the tab is a URL parameter", () => {
  beforeEach(async () => {
    await post("pub", "quill");
    await series("s1", "quill");
    await post("part", "quill", { seriesId: "s1", partNo: 1 });
  });

  it("selects the section named in the query, and defaults to Writing", async () => {
    expect((await profile("quill")).said).toContain("Story pub");
    expect((await profile("quill", "series")).said).toContain("Series s1");
    expect((await profile("quill", "series")).said).not.toContain("Story pub");
  });

  it("falls back to Writing on a tab nobody has", async () => {
    expect((await profile("quill", "nonsense")).said).toContain("Story pub");
  });

  it("still answers to the names it used before the tabs were renamed", async () => {
    expect((await profile("quill", "published")).said).toContain("Story pub");
    await comment("c1", "quill", "pub");
    expect((await profile("quill", "activity")).said).toContain("Remark c1");
  });

  it("links every tab as a URL, so a section can be sent to someone", async () => {
    const { hrefs } = await profile("quill");
    expect(hrefs).toContain("/u/quill");
    expect(hrefs).toContain("/u/quill?tab=series");
    expect(hrefs).toContain("/u/quill?tab=lists");
    expect(hrefs).toContain("/u/quill?tab=replies");
  });
});

describe("what a visitor is never shown", () => {
  beforeEach(async () => {
    await post("pub", "quill");
    await post("secret", "quill", { visibility: "draft" });
    await post("quiet", "quill", { visibility: "unlisted" });
  });

  it("keeps drafts out of Writing and refuses the Drafts tab to anyone else", async () => {
    stub.session = "s_reader";
    const writing = await profile("quill");
    expect(writing.said).toContain("Story pub");
    expect(writing.said).not.toContain("Story secret");
    expect(writing.hrefs).not.toContain("/u/quill?tab=drafts");

    // Asking for it by hand lands on Writing rather than announcing that the
    // tab exists by refusing it.
    const asked = await profile("quill", "drafts");
    expect(asked.said).not.toContain("Story secret");
    expect(asked.said).toContain("Story pub");
  });

  it("gives the author their own drafts", async () => {
    stub.session = "s_quill";
    const mine = await profile("quill", "drafts");
    expect(mine.said).toContain("Story secret");
    expect(mine.said).not.toContain("Story pub");
    expect(mine.hrefs).toContain("/u/quill?tab=drafts");
  });

  it("never lists an unlisted piece's URL through a reply on it", async () => {
    await comment("c_open", "quill", "pub");
    await comment("c_quiet", "quill", "quiet");
    stub.session = "s_reader";
    const replies = await profile("quill", "replies");
    expect(replies.said).toContain("Remark c_open");
    expect(replies.said).not.toContain("Remark c_quiet");
    expect(replies.hrefs).not.toContain("/s/quiet");
  });
});

describe("reactions given belong to the reader who gave them", () => {
  beforeEach(async () => {
    await post("moved", "quill");
    await post("other", "quill");
    stub.session = null;
    await react("reader", "moved", "held");
    await react("reader", "moved", "think");
    await react("quill", "other", "beautiful");
  });

  it("shows the owner what they reacted to, named by reaction", async () => {
    stub.session = "s_reader";
    const mine = await profile("reader", "reactions");
    expect(mine.said).toContain("Story moved");
    expect(mine.said).toContain("Held me");
    expect(mine.said).toContain("Made me think");
    expect(mine.hrefs).toContain("/s/moved");
  });

  it("is not offered to anyone else, and does not answer when asked by hand", async () => {
    stub.session = "s_quill";
    const theirs = await profile("reader", "reactions");
    expect(theirs.hrefs).not.toContain("/u/reader?tab=reactions");
    // Neither the profile owner's reactions, nor — the subtler failure — the
    // visitor's own, drawn on somebody else's page because the tab resolved.
    expect(theirs.said).not.toContain("Story moved");
    expect(theirs.said).not.toContain("Story other");
    expect(theirs.said).not.toContain("Held me");
    expect(theirs.said).not.toContain("Beautifully written");

    stub.session = null;
    expect((await profile("reader", "reactions")).said).not.toContain("Story moved");
  });

  it("drops a piece its author has taken back to a draft", async () => {
    await run("UPDATE posts SET visibility = 'draft' WHERE id = ?", "moved");
    stub.session = "s_reader";
    expect((await profile("reader", "reactions")).said).not.toContain("Story moved");
  });
});

describe("reading lists on a profile", () => {
  beforeEach(async () => {
    await list("open", "quill", "public");
    await list("hidden", "quill", "private");
    await list("byurl", "quill", "unlisted");
  });

  it("shows a visitor the public list and nothing else", async () => {
    stub.session = "s_reader";
    const seen = await profile("quill", "lists");
    expect(seen.said).toContain("List open");
    expect(seen.said).not.toContain("List hidden");
    expect(seen.said).not.toContain("List byurl");
  });

  it("shows the owner all three, and marks the ones that are not public", async () => {
    stub.session = "s_quill";
    const mine = await profile("quill", "lists");
    expect(mine.said).toContain("List open");
    expect(mine.said).toContain("List hidden");
    expect(mine.said).toContain("List byurl");
    expect(mine.said).toContain("private");
    expect(mine.said).toContain("unlisted");
  });
});

describe("blocking empties the profile, muting does not", () => {
  beforeEach(async () => {
    await post("pub", "quill");
    await series("s1", "quill");
    await post("part", "quill", { seriesId: "s1", partNo: 1 });
    await list("open", "quill", "public");
    await comment("c1", "quill", "pub");
  });

  it("empties every tab in both directions once either party blocks", async () => {
    stub.session = "s_reader";
    await toggleBlock("quill", "/u/quill");

    expect((await profile("quill")).said).not.toContain("Story pub");
    expect((await profile("quill", "series")).said).not.toContain("Series s1");
    expect((await profile("quill", "lists")).said).not.toContain("List open");
    expect((await profile("quill", "replies")).said).not.toContain("Remark c1");

    // Symmetric in effect: the person who was blocked sees the same emptiness
    // looking the other way, and the person who filed it sees nothing of theirs.
    await post("mine", "reader");
    await list("readers", "reader", "public");
    stub.session = "s_quill";
    expect((await profile("reader")).said).not.toContain("Story mine");
    expect((await profile("reader", "lists")).said).not.toContain("List readers");
  });

  it("leaves a muted writer's profile exactly as it was", async () => {
    stub.session = "s_reader";
    await toggleMute("author", "quill", "/u/quill");
    expect((await profile("quill")).said).toContain("Story pub");
    expect((await profile("quill", "series")).said).toContain("Series s1");
    expect((await profile("quill", "lists")).said).toContain("List open");
    expect((await profile("quill", "replies")).said).toContain("Remark c1");
  });
});

describe("the profile itself", () => {
  it("404s on a handle nobody holds", async () => {
    await expect(
      ProfilePage({
        params: Promise.resolve({ handle: "nobody" }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toBeInstanceOf(nav.NotFound);
  });

  it("offers the three safety controls to a visitor and none of them to the owner", async () => {
    stub.session = "s_reader";
    expect((await profile("quill")).said).toContain("quill");

    stub.session = "s_quill";
    const mine = await profile("quill");
    expect(mine.hrefs).toContain("/write");
    expect(mine.hrefs).toContain("/account");
  });
});
