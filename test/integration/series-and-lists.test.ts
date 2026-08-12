import { isValidElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, one, run } from "@/lib/db";
import { withTestDb } from "../helpers/db";

/**
 * Series follows and reading lists, end to end against a real database.
 *
 * `next/headers` is the only mock with behaviour in it: the cookie jar is how a
 * test says who is signed in, and every authorisation check in the actions then
 * runs for real — `currentUser()` resolves the session out of this file's
 * database, and each mutation reads the ownership and visibility rows the test
 * inserted. Nothing here stubs out a check and then asserts on it.
 */
const stub = vi.hoisted(() => ({ session: null as string | null }));

/** `notFound()` throws in Next, and the list page's whole answer to "may I see
    this?" is whether it throws, so the mock has to keep that shape. */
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
  redirect: () => {},
  notFound: () => {
    throw new nav.NotFound("not found");
  },
}));

const {
  addToList,
  createList,
  deleteList,
  moveListItem,
  removeFromList,
  toggleSeriesFollow,
  updateList,
} = await import("@/app/actions");
const { canSeeList, listById, listItems, listsByOwner } = await import("@/lib/lists");
const { followedSeries, isFollowingSeries, seriesByAuthor, seriesParts } = await import(
  "@/lib/series"
);
const ListPage = (await import("@/app/list/[id]/page")).default;

withTestDb();

/** Fixture sessions never expire: `currentUser()` refuses a session whose
    expiry has passed, and a hand-written row has to stamp one as
    `createSession` does. */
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

async function series(id: string, authorId: string) {
  await run(
    "INSERT INTO series (id, author_id, title, description, created_at) VALUES (?,?,?,?,?)",
    id, authorId, `Series ${id}`, "", 1,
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
     VALUES (?,?,?,?,?,?,'','fiction',?,1,500,?,1,1)`,
    id, authorId, seriesId, partNo, `Post ${id}`, "words", visibility,
    visibility === "draft" ? null : 1,
  );
}

async function signedIn(id: string | null) {
  stub.session = id ? `s_${id}` : null;
}

/** Makes a list the way the action does, and hands back its id. */
async function makeList(ownerId: string, title: string, visibility: string) {
  await signedIn(ownerId);
  const form = new FormData();
  form.set("title", title);
  form.set("visibility", visibility);
  await createList({}, form);
  const row = await one<{ id: string }>(
    "SELECT id FROM reading_lists WHERE owner_id = ? AND title = ?", ownerId, title,
  );
  if (!row) throw new Error(`createList did not make "${title}"`);
  return row.id;
}

beforeEach(() => {
  stub.session = null;
});

describe("following a series", () => {
  beforeEach(async () => {
    await user("ivy");
    await user("reader");
    await series("s1", "ivy");
  });

  it("follows and unfollows, and tells nobody", async () => {
    await signedIn("reader");
    await toggleSeriesFollow("s1", "/series/s1");
    expect(await isFollowingSeries("reader", "s1")).toBe(true);
    // §2.4: a new follower is not a notification, for a series any more than
    // for a person.
    expect(await all("SELECT 1 FROM notifications")).toHaveLength(0);

    await toggleSeriesFollow("s1", "/series/s1");
    expect(await isFollowingSeries("reader", "s1")).toBe(false);
  });

  it("refuses a signed-out caller and an unknown series", async () => {
    await signedIn(null);
    await toggleSeriesFollow("s1", "/series/s1");
    await signedIn("reader");
    await toggleSeriesFollow("nosuch", "/series/nosuch");
    expect(await all("SELECT 1 FROM series_follows")).toHaveLength(0);
  });

  it("will not let an author follow their own work", async () => {
    await signedIn("ivy");
    await toggleSeriesFollow("s1", "/series/s1");
    expect(await isFollowingSeries("ivy", "s1")).toBe(false);
  });

  it("refuses a follow across a block, and still allows the unfollow", async () => {
    await signedIn("reader");
    await toggleSeriesFollow("s1", "/series/s1");
    await run("INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)",
      "ivy", "reader", 1);

    // The row survives the block — unblocking should restore what was there —
    // so the series is filtered out of the reader's shelf instead.
    expect(await followedSeries("reader")).toHaveLength(0);
    expect(await seriesByAuthor("ivy", "reader")).toHaveLength(0);

    await toggleSeriesFollow("s1", "/series/s1");
    expect(await isFollowingSeries("reader", "s1")).toBe(false);
    await toggleSeriesFollow("s1", "/series/s1");
    expect(await isFollowingSeries("reader", "s1")).toBe(false);
  });
});

describe("a series page's chapter list", () => {
  it("is in part order and carries only this reader's progress", async () => {
    await user("ivy");
    await user("reader");
    await user("other");
    await series("s1", "ivy");
    await post("p2", "ivy", { seriesId: "s1", partNo: 2 });
    await post("p1", "ivy", { seriesId: "s1", partNo: 1 });
    await post("p3", "ivy", { seriesId: "s1", partNo: 3, visibility: "draft" });
    await run(
      `INSERT INTO reading_progress (user_id, post_id, depth, dwell_ms, finished, updated_at)
       VALUES (?,?,?,?,?,?)`,
      "reader", "p1", 0.5, 1000, 0, 1,
    );
    await run(
      `INSERT INTO reading_progress (user_id, post_id, depth, dwell_ms, finished, updated_at)
       VALUES (?,?,?,?,?,?)`,
      "other", "p2", 0.9, 1000, 1, 1,
    );

    const parts = await seriesParts("s1", "reader");
    expect(parts.map((p) => p.id)).toEqual(["p1", "p2"]);
    expect(parts[0].depth).toBe(0.5);
    // Someone else's reading is nobody's business but theirs.
    expect(parts[1].depth).toBeNull();

    const anonymous = await seriesParts("s1", null);
    expect(anonymous.every((p) => p.depth === null)).toBe(true);
  });
});

describe("a private list", () => {
  it("is invisible to everyone but its owner, including at its own URL", async () => {
    await user("ivy");
    await user("nosy");
    const id = await makeList("ivy", "Quiet shelf", "private");

    const list = await listById(id);
    expect(list).toBeDefined();
    expect(canSeeList(list!, "ivy")).toBe(true);
    expect(canSeeList(list!, "nosy")).toBe(false);
    expect(canSeeList(list!, null)).toBe(false);

    // And it is absent from the tab a visitor reads, while the owner's own
    // view of the same tab has it.
    expect(await listsByOwner("ivy", "nosy")).toHaveLength(0);
    expect(await listsByOwner("ivy", null)).toHaveLength(0);
    expect(await listsByOwner("ivy", "ivy")).toHaveLength(1);
  });

  it("is what a list is by default, whatever the form says", async () => {
    await user("ivy");
    const id = await makeList("ivy", "Unspecified", "everyone");
    const list = await listById(id);
    expect(list?.visibility).toBe("private");
  });

  it("stays unlisted rather than public when it is unlisted", async () => {
    await user("ivy");
    await user("nosy");
    const id = await makeList("ivy", "By link", "unlisted");
    const list = await listById(id);
    expect(canSeeList(list!, "nosy")).toBe(true);
    // "Unlisted" means the URL is the way in: it is not on the profile.
    expect(await listsByOwner("ivy", "nosy")).toHaveLength(0);
  });
});

describe("editing a list", () => {
  beforeEach(async () => {
    await user("ivy");
    await user("nosy");
  });

  it("renames and re-scopes only for its owner", async () => {
    const id = await makeList("ivy", "Shelf", "private");

    await signedIn("nosy");
    const theirs = new FormData();
    theirs.set("listId", id);
    theirs.set("title", "Mine now");
    theirs.set("visibility", "public");
    const refused = await updateList({}, theirs);
    expect(refused.error).toBeTruthy();
    expect((await listById(id))?.title).toBe("Shelf");

    await signedIn("ivy");
    const mine = new FormData();
    mine.set("listId", id);
    mine.set("title", "  Shelf   two ");
    mine.set("visibility", "public");
    await updateList({}, mine);
    const after = await listById(id);
    // Normalised on the way in, like every other user string.
    expect(after?.title).toBe("Shelf two");
    expect(after?.visibility).toBe("public");
  });

  it("keeps the visibility it had when the form sends nonsense", async () => {
    const id = await makeList("ivy", "Shelf", "public");
    await signedIn("ivy");
    const form = new FormData();
    form.set("listId", id);
    form.set("title", "Shelf");
    form.set("visibility", "secret");
    await updateList({}, form);
    expect((await listById(id))?.visibility).toBe("public");
  });

  it("is deleted only by its owner, and takes its membership rows with it", async () => {
    const id = await makeList("ivy", "Shelf", "private");
    await post("p1", "ivy");
    await signedIn("ivy");
    await addToList(id, "p1", "/list/x");

    await signedIn("nosy");
    await deleteList(id);
    expect(await listById(id)).toBeDefined();

    await signedIn("ivy");
    await deleteList(id);
    expect(await listById(id)).toBeUndefined();
    expect(await all("SELECT 1 FROM reading_list_items WHERE list_id = ?", id)).toHaveLength(0);
  });
});

describe("what a list may hold, and show", () => {
  beforeEach(async () => {
    await user("ivy");
    await user("kit");
    await user("nosy");
  });

  it("takes a piece into the owner's list only, and only one copy of it", async () => {
    const id = await makeList("ivy", "Shelf", "public");
    await post("p1", "kit");

    await signedIn("nosy");
    await addToList(id, "p1", "/list/x");
    expect(await all("SELECT 1 FROM reading_list_items WHERE list_id = ?", id)).toHaveLength(0);

    await signedIn("ivy");
    await addToList(id, "p1", "/list/x");
    await addToList(id, "p1", "/list/x");
    expect(await all("SELECT 1 FROM reading_list_items WHERE list_id = ?", id)).toHaveLength(1);
  });

  it("refuses someone else's draft and accepts an unlisted piece", async () => {
    const id = await makeList("ivy", "Shelf", "public");
    await post("draft", "kit", { visibility: "draft" });
    await post("quiet", "kit", { visibility: "unlisted" });

    await signedIn("ivy");
    await addToList(id, "draft", "/list/x");
    await addToList(id, "quiet", "/list/x");
    const rows = await all<{ post_id: string }>(
      "SELECT post_id FROM reading_list_items WHERE list_id = ?", id,
    );
    expect(rows.map((r) => r.post_id)).toEqual(["quiet"]);
  });

  it("refuses a piece by someone either party has blocked", async () => {
    const id = await makeList("ivy", "Shelf", "public");
    await post("p1", "kit");
    await run("INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)",
      "kit", "ivy", 1);
    await signedIn("ivy");
    await addToList(id, "p1", "/list/x");
    expect(await all("SELECT 1 FROM reading_list_items WHERE list_id = ?", id)).toHaveLength(0);
  });

  it("shows a visitor only the pieces they could open themselves", async () => {
    const id = await makeList("ivy", "Shelf", "public");
    await post("open", "kit");
    await post("quiet", "kit", { visibility: "unlisted" });
    await post("mine", "ivy", { visibility: "draft" });
    await signedIn("ivy");
    await addToList(id, "open", "/list/x");
    await addToList(id, "quiet", "/list/x");
    await addToList(id, "mine", "/list/x");

    const list = (await listById(id))!;
    expect(list.item_count).toBe(3);

    // The owner's own shelf: their draft and the unlisted piece they hold.
    const owners = await listItems(list, "ivy");
    expect(owners.map((i) => i.post_id)).toEqual(["open", "quiet", "mine"]);

    // A visitor gets the public one alone — a list cannot hand out an unlisted
    // URL, and someone else's draft is nobody's.
    const visitor = await listItems(list, "nosy");
    expect(visitor.map((i) => i.post_id)).toEqual(["open"]);

    // And the page has the number it needs to say so rather than leave a hole.
    expect(list.item_count - visitor.length).toBe(2);
  });

  it("drops a blocked writer's piece from the list in both directions", async () => {
    const id = await makeList("ivy", "Shelf", "public");
    await post("p1", "kit");
    await signedIn("ivy");
    await addToList(id, "p1", "/list/x");
    await run("INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)",
      "nosy", "kit", 1);

    const list = (await listById(id))!;
    expect(await listItems(list, "nosy")).toHaveLength(0);
    expect(await listItems(list, "ivy")).toHaveLength(1);
  });

  it("removes a piece for its owner and for nobody else", async () => {
    const id = await makeList("ivy", "Shelf", "public");
    await post("p1", "kit");
    await signedIn("ivy");
    await addToList(id, "p1", "/list/x");

    await signedIn("nosy");
    await removeFromList(id, "p1", "/list/x");
    expect(await all("SELECT 1 FROM reading_list_items WHERE list_id = ?", id)).toHaveLength(1);

    await signedIn("ivy");
    await removeFromList(id, "p1", "/list/x");
    expect(await all("SELECT 1 FROM reading_list_items WHERE list_id = ?", id)).toHaveLength(0);
  });
});

describe("reordering a list", () => {
  it("moves one piece one place, and only for the owner", async () => {
    await user("ivy");
    await user("nosy");
    const id = await makeList("ivy", "Shelf", "public");
    await post("a", "ivy");
    await post("b", "ivy");
    await post("c", "ivy");
    await signedIn("ivy");
    for (const p of ["a", "b", "c"]) await addToList(id, p, "/list/x");

    const order = async () => {
      const list = (await listById(id))!;
      return (await listItems(list, "ivy")).map((i) => i.post_id);
    };
    expect(await order()).toEqual(["a", "b", "c"]);

    await signedIn("nosy");
    await moveListItem(id, "c", "up");
    expect(await order()).toEqual(["a", "b", "c"]);

    await signedIn("ivy");
    await moveListItem(id, "c", "up");
    expect(await order()).toEqual(["a", "c", "b"]);
    await moveListItem(id, "a", "down");
    expect(await order()).toEqual(["c", "a", "b"]);

    // The ends do nothing rather than wrapping around.
    await moveListItem(id, "c", "up");
    await moveListItem(id, "b", "down");
    expect(await order()).toEqual(["c", "a", "b"]);
  });

  /**
   * The arrows on the page are drawn against the list the owner can see — the
   * first row has no "Up" and the last has no "Down" — so a move has to happen
   * in those terms too. A piece that has since gone dark still holds a
   * membership row, and a reorder that shuffled it instead of the piece the
   * reader pointed at would be a control that appears to work and does nothing.
   */
  it("moves one visible piece past another, over a row that has gone dark", async () => {
    await user("ivy");
    await user("kit");
    const id = await makeList("ivy", "Shelf", "public");
    await post("a", "ivy");
    await post("gone", "kit");
    await post("b", "ivy");
    await signedIn("ivy");
    for (const p of ["a", "gone", "b"]) await addToList(id, p, "/list/x");
    await run("UPDATE posts SET visibility = 'draft', published_at = NULL WHERE id = 'gone'");

    const order = async () => {
      const list = (await listById(id))!;
      return (await listItems(list, "ivy")).map((i) => i.post_id);
    };
    expect(await order()).toEqual(["a", "b"]);

    await moveListItem(id, "a", "down");
    expect(await order()).toEqual(["b", "a"]);
    await moveListItem(id, "a", "up");
    expect(await order()).toEqual(["a", "b"]);
    // And the row nobody can see is still in the list, waiting to come back.
    expect(await all("SELECT 1 FROM reading_list_items WHERE list_id = ?", id)).toHaveLength(3);
  });

  it("still orders correctly when every row carries the column's default", async () => {
    await user("ivy");
    const id = await makeList("ivy", "Shelf", "public");
    await post("a", "ivy");
    await post("b", "ivy");
    // Rows written before positions existed, all tied at 0 and separated only
    // by when they were added.
    await run("INSERT INTO reading_list_items (list_id, post_id, added_at) VALUES (?,?,?)", id, "a", 10);
    await run("INSERT INTO reading_list_items (list_id, post_id, added_at) VALUES (?,?,?)", id, "b", 20);

    await signedIn("ivy");
    await moveListItem(id, "b", "up");
    const list = (await listById(id))!;
    expect((await listItems(list, "ivy")).map((i) => i.post_id)).toEqual(["b", "a"]);
  });
});

/**
 * The list at its own URL, which is the only place the visibility rules above
 * are actually enforced against a visitor. `canSeeList()` returning false is a
 * fact about a function; a 404 at `/list/[id]` is the fact readers experience,
 * and the two are worth asserting separately.
 *
 * Function components are not called while reading the tree: the owner's
 * controls are client components, and invoking `useTransition` outside a
 * renderer would throw. Everything asserted below — the count in the meta line
 * and the sentence about what is missing — is written in host elements by the
 * page itself.
 */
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
  if (isValidElement(node)) text((node.props as { children?: ReactNode }).children, out);
  return out;
}

/** The page as a reader would read it aloud: every string in document order,
    with the runs of whitespace a JSX tree leaves between them collapsed. */
const openList = async (id: string) =>
  text(await ListPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }))
    .join(" ")
    .replace(/\s+/g, " ");

describe("a list at its own URL", () => {
  beforeEach(async () => {
    await user("ivy");
    await user("nosy");
  });

  it("is not there for anyone but its owner while it is private", async () => {
    const id = await makeList("ivy", "Quiet shelf", "private");

    await signedIn("nosy");
    await expect(openList(id)).rejects.toBeInstanceOf(nav.NotFound);
    await signedIn(null);
    await expect(openList(id)).rejects.toBeInstanceOf(nav.NotFound);

    // A 404 rather than a refusal, so the id is not confirmed to name anything;
    // an id that names nothing gets the same answer.
    await signedIn("nosy");
    await expect(openList("no-such-list")).rejects.toBeInstanceOf(nav.NotFound);

    await signedIn("ivy");
    expect(await openList(id)).toContain("Quiet shelf");
  });

  it("opens for a stranger holding the link when it is unlisted", async () => {
    const id = await makeList("ivy", "By link", "unlisted");
    await signedIn("nosy");
    expect(await openList(id)).toContain("By link");
  });

  it("is not there in either direction once a block stands between the two", async () => {
    const id = await makeList("ivy", "Open shelf", "public");
    await signedIn("nosy");
    expect(await openList(id)).toContain("Open shelf");

    await run("INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)",
      "nosy", "ivy", 1);
    await expect(openList(id)).rejects.toBeInstanceOf(nav.NotFound);
    // And the owner's own list is still theirs to read.
    await signedIn("ivy");
    expect(await openList(id)).toContain("Open shelf");
  });

  /**
   * The row that goes away underneath a list. A curator cannot stop the writer
   * taking a piece down, so the interesting question is not whether the page
   * can hold a broken row — it is what the reader is told instead.
   */
  it("loses a piece that turned draft, and says so rather than breaking", async () => {
    const id = await makeList("ivy", "Open shelf", "public");
    await user("kit");
    await post("kept", "kit");
    await post("withdrawn", "kit");
    await signedIn("ivy");
    await addToList(id, "kept", `/list/${id}`);
    await addToList(id, "withdrawn", `/list/${id}`);
    expect(await openList(id)).toContain("2 pieces");

    await run("UPDATE posts SET visibility = 'draft', published_at = NULL WHERE id = 'withdrawn'");

    const shown = await openList(id);
    // What is on the page, and then the difference, named in a sentence.
    expect(shown).toContain("1 piece · updated");
    expect(shown).toContain("1 piece in this list is not available to you");
    // The membership row is untouched: the piece returning restores the list.
    expect(await all("SELECT 1 FROM reading_list_items WHERE list_id = ?", id)).toHaveLength(2);
    await run("UPDATE posts SET visibility = 'public', published_at = 1 WHERE id = 'withdrawn'");
    expect(await openList(id)).toContain("2 pieces");
  });

  it("is an empty shelf rather than an error when every piece in it has gone", async () => {
    const id = await makeList("ivy", "Open shelf", "public");
    await user("kit");
    await post("withdrawn", "kit");
    await signedIn("ivy");
    await addToList(id, "withdrawn", `/list/${id}`);
    await run("UPDATE posts SET visibility = 'draft', published_at = NULL WHERE id = 'withdrawn'");

    const shown = await openList(id);
    expect(shown).toContain("Nothing here yet.");
    expect(shown).toContain("1 piece in this list is not available to you");
  });
});
