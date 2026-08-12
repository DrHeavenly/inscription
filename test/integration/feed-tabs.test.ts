import { isValidElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, one, run, __setNow } from "@/lib/db";
import { withTestDb } from "../helpers/db";

/**
 * §3.7's surface: which feed a reader lands in, what a ranked row tells them,
 * and what the four controls on it actually write.
 *
 * The page is exercised as a page — `currentUser()` resolves a real session out
 * of the test database through the cookie jar below, so "signed in" is only
 * ever expressed the way a browser expresses it. What the page put on screen is
 * read off the returned element tree: the stream is one component and it
 * carries its rows, its tab and whether they were ranked in its props, which
 * makes those the things to assert about.
 */
const stub = vi.hoisted(() => ({ session: null as string | null }));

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
    throw new Error(`redirect ${to}`);
  },
  usePathname: () => "/",
}));

const FeedPage = (await import("@/app/page")).default;
const { dismissPost, moreFeed, setFeedTab } = await import("@/app/actions");
const { storedFeedTab } = await import("@/lib/prefs");
const { SIGNAL_WEIGHTS } = await import("@/lib/affinity");

withTestDb();

const DAY = 86_400_000;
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

async function post(id: string, author: string, at = NOW, tags: string[] = []) {
  await run(
    `INSERT INTO posts (id, author_id, title, body, note, genre, visibility, comments_enabled,
                        word_count, published_at, created_at, updated_at)
     VALUES (?,?,?,?,'','fiction','public',1,900,?,?,?)`,
    id, author, `Story ${id}`, "a paragraph of words", at, at, at,
  );
  for (const tag of tags) {
    await run("INSERT INTO post_tags (post_id, tag) VALUES (?,?)", id, tag);
  }
}

/** Every element in the tree the page returned, in document order. */
function elements(node: ReactNode, out: { type: unknown; props: Record<string, unknown> }[] = []) {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (Array.isArray(node)) {
    for (const child of node) elements(child as ReactNode, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  const props = node.props as Record<string, unknown>;
  out.push({ type: node.type, props });
  for (const value of Object.values(props)) {
    if (Array.isArray(value) || isValidElement(value)) elements(value as ReactNode, out);
  }
  return out;
}

type Stream = {
  ranked: boolean;
  empty: string;
  query: { view: string };
  items: { post: { id: string }; reason: string; topTag: string | null }[];
};

async function render(search: Record<string, string> = {}) {
  const tree = await FeedPage({ searchParams: Promise.resolve(search) });
  const nodes = elements(tree);
  const stream = nodes.find((n) => "initial" in n.props);
  const remember = nodes.find((n) => "tab" in n.props && "stored" in n.props);
  const continues = nodes
    .filter((n) => {
      const row = n.props.post as { post_id?: unknown } | undefined;
      return !!row && typeof row.post_id === "string";
    })
    .map((n) => (n.props.post as { post_id: string }).post_id);
  return {
    stream: {
      ranked: stream?.props.ranked,
      empty: stream?.props.empty,
      query: stream?.props.query,
      items: stream?.props.initial,
    } as Stream,
    ids: ((stream?.props.initial ?? []) as Stream["items"]).map((i) => i.post.id),
    remembering: remember?.props.tab as string | undefined,
    continueReading: continues,
  };
}

beforeEach(async () => {
  stub.session = null;
  __setNow(() => NOW);
  await user("reader");
  await user("ida");
});

describe("§3.7's three tabs", () => {
  it("defaults a signed-out visitor to Latest, chronological", async () => {
    await post("p1", "ida");
    const page = await render();
    expect(page.stream.query.view).toBe("latest");
    expect(page.stream.ranked).toBe(false);
    expect(page.ids).toEqual(["p1"]);
  });

  it("defaults a signed-in reader to For you", async () => {
    stub.session = "s_reader";
    await post("p1", "ida");
    const page = await render();
    expect(page.stream.query.view).toBe("foryou");
    expect(page.stream.ranked).toBe(true);
    expect(page.stream.items[0].reason.length).toBeGreaterThan(0);
  });

  it("puts a reader back in the tab they last chose", async () => {
    stub.session = "s_reader";
    await setFeedTab("latest");
    expect(await storedFeedTab("reader")).toBe("latest");
    expect((await render()).stream.query.view).toBe("latest");
    // …and an explicit tab in the URL still wins over the stored one.
    expect((await render({ view: "following" })).stream.query.view).toBe("following");
  });

  it("ignores a tab that is not one of the three", async () => {
    stub.session = "s_reader";
    await setFeedTab("top");
    await setFeedTab("nonsense");
    expect(await storedFeedTab("reader")).toBe(null);
  });

  it("tells the client to remember the tab it actually rendered", async () => {
    stub.session = "s_reader";
    expect((await render({ view: "following" })).remembering).toBe("following");
  });

  it("offers a signed-out visitor no ranked page, and says why the page is empty", async () => {
    await post("p1", "ida");
    const page = await render({ view: "foryou" });
    expect(page.ids).toEqual([]);
    expect(page.stream.empty).toContain("Sign in");
  });

  it("treats a tag as a chronological act rather than ignoring it", async () => {
    stub.session = "s_reader";
    await post("tagged", "ida", NOW, ["slipstream"]);
    await post("untagged", "ida", NOW - 60_000);
    const page = await render({ tag: "slipstream" });
    expect(page.stream.query.view).toBe("latest");
    expect(page.stream.ranked).toBe(false);
    expect(page.ids).toEqual(["tagged"]);
  });

  it("never ranks Following or Latest, whatever the profile says", async () => {
    stub.session = "s_reader";
    await run("INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?,?,?)",
      "reader", "ida", 1);
    await post("old", "ida", NOW - 5 * DAY, ["slipstream"]);
    await post("new", "ida", NOW - 60_000);
    await run("INSERT INTO affinity (user_id, dimension, key, score, updated_at) VALUES (?,?,?,?,?)",
      "reader", "tag", "slipstream", 40, NOW);

    for (const view of ["following", "latest"]) {
      const page = await render({ view });
      expect(page.ids).toEqual(["new", "old"]);
      expect(page.stream.items.every((i) => i.reason === "")).toBe(true);
    }
  });
});

describe("§4.4's continue reading, at the top of the feed", () => {
  it("offers a signed-in reader what they left open, and nobody else's", async () => {
    await post("started", "ida");
    await post("finished", "ida");
    await run(
      `INSERT INTO reading_progress (user_id, post_id, depth, dwell_ms, finished, updated_at)
       VALUES (?,?,?,?,?,?)`,
      "reader", "started", 0.4, 60_000, 0, NOW,
    );
    await run(
      `INSERT INTO reading_progress (user_id, post_id, depth, dwell_ms, finished, updated_at)
       VALUES (?,?,?,?,?,?)`,
      "reader", "finished", 1, 600_000, 1, NOW,
    );

    stub.session = "s_reader";
    expect((await render()).continueReading).toEqual(["started"]);
    stub.session = null;
    expect((await render()).continueReading).toEqual([]);
  });
});

describe("§3.7's controls on a row", () => {
  beforeEach(async () => {
    stub.session = "s_reader";
    await post("p1", "ida", NOW, ["slipstream"]);
    await post("p2", "ida", NOW - 60_000);
  });

  it("show me less writes §3.1's dismissal and takes the piece off the next page", async () => {
    await dismissPost("p1", "less", "/");

    const event = await one<{ kind: string }>(
      "SELECT kind FROM reading_events WHERE user_id = ? AND post_id = ?",
      "reader", "p1",
    );
    expect(event?.kind).toBe("dismiss");
    // The weight the recompute will spend on it is §3.1's, and it is negative.
    expect(SIGNAL_WEIGHTS.dismiss).toBe(-6);
    expect(await all("SELECT post_id FROM feed_seen WHERE user_id = ?", "reader")).toEqual([
      { post_id: "p1" },
    ]);
    expect((await render()).ids).toEqual(["p2"]);
  });

  it("not interested hides the piece and files no judgement about its author", async () => {
    await dismissPost("p2", "quiet", "/");
    expect(await all("SELECT kind FROM reading_events WHERE user_id = ?", "reader")).toEqual([]);
    expect((await render()).ids).toEqual(["p1"]);
  });

  it("supersedes a reading of the same piece in the same hour", async () => {
    await run(
      `INSERT INTO reading_events (id, user_id, post_id, kind, depth, dwell_ms, word_count, created_at)
       VALUES ('e1',?,?,'read',1,300000,900,?)`,
      "reader", "p1", NOW,
    );
    await dismissPost("p1", "less", "/");
    const rows = await all<{ kind: string }>(
      "SELECT kind FROM reading_events WHERE user_id = ? AND post_id = ?",
      "reader", "p1",
    );
    expect(rows).toEqual([{ kind: "dismiss" }]);
  });

  it("refuses to record anything for a signed-out caller", async () => {
    stub.session = null;
    await dismissPost("p1", "less", "/");
    expect(await all("SELECT * FROM feed_seen")).toEqual([]);
    expect(await all("SELECT * FROM reading_events")).toEqual([]);
  });
});

describe("§4.4's Load more", () => {
  it("marks what it was given as seen and answers with what comes next", async () => {
    stub.session = "s_reader";
    await run("INSERT INTO affinity (user_id, dimension, key, score, updated_at) VALUES (?,?,?,?,?)",
      "reader", "tag", "slipstream", 40, NOW);
    // Eleven writers, two pieces each. §3.4 caps a ranked page at two posts per
    // author, so twenty-two pieces by one person is a two-row page however many
    // were generated — the fixture has to spread if it wants to fill a page.
    for (let i = 0; i < 11; i++) await user(`a${i}`);
    for (let i = 0; i < 22; i++) {
      await post(`p${String(i).padStart(2, "0")}`, `a${i % 11}`, NOW - i * 60_000, ["slipstream"]);
    }

    const first = await render();
    expect(first.ids.length).toBe(20);
    const page = await moreFeed({ view: "foryou", shown: first.ids });
    expect(page?.items.length).toBe(2);
    expect(page?.items.some((i) => first.ids.includes(i.post.id))).toBe(false);

    const seen = await all<{ post_id: string }>(
      "SELECT post_id FROM feed_seen WHERE user_id = ?",
      "reader",
    );
    expect(seen.length).toBe(20);
  });

  it("pages a chronological tab for a signed-out visitor, writing nothing", async () => {
    for (let i = 0; i < 22; i++) {
      await post(`p${String(i).padStart(2, "0")}`, "ida", NOW - i * 60_000);
    }
    const first = await render();
    const page = await moreFeed({
      view: "latest",
      cursor: { publishedAt: NOW - 19 * 60_000, id: "p19" },
    });
    expect(page?.items.map((i) => i.post.id)).toEqual(["p20", "p21"]);
    expect(first.ids.length).toBe(20);
    expect(await all("SELECT * FROM feed_seen")).toEqual([]);
  });

  it("has no ranked answer for a caller with no session", async () => {
    await post("p1", "ida");
    expect(await moreFeed({ view: "foryou", shown: ["p1"] })).toBe(null);
    expect(await all("SELECT * FROM feed_seen")).toEqual([]);
  });
});
