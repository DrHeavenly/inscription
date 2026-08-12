import { beforeEach, describe, expect, it } from "vitest";
import { run, __setNow } from "@/lib/db";
import {
  FEED_PAGE_SIZE,
  POOLS,
  affinityPool,
  candidatesFor,
  explorationPool,
  feedPage,
  feedReader,
  followingPool,
  qualityPool,
  rankedFeed,
  readerTaste,
} from "@/lib/candidates";
import { isFeedTab, storeFeedTab, storedFeedTab } from "@/lib/prefs";
import { DEFAULT_RANK_CONFIG } from "@/lib/rank";
import { withTestDb } from "../helpers/db";

/**
 * §3.4's candidate generation, against a real database.
 *
 * `test/unit/rank.test.ts` proves the arithmetic on synthetic candidates. This
 * file proves the half that arithmetic never sees: that the four pools ask for
 * what §3.4's table says they ask for, that everything §3.4 says to drop is
 * dropped before a reader could be shown it, and that the two chronological
 * tabs are chronological — which is a promise (§3.7) rather than a behaviour,
 * and therefore worth a test that would fail loudly if anyone ever "improved"
 * it into a ranking.
 */

withTestDb();

const DAY = 86_400_000;
const NOW = 1_700_000_000_000;

async function user(id: string) {
  await run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    id, id, "x", "", 1,
  );
}

type PostSpec = {
  author: string;
  at?: number;
  visibility?: string;
  seriesId?: string | null;
  partNo?: number | null;
  genre?: string;
  tags?: string[];
  words?: number;
};

async function post(id: string, spec: PostSpec) {
  const at = spec.at ?? NOW;
  await run(
    `INSERT INTO posts (id, author_id, series_id, part_no, title, body, note, genre, visibility,
                        comments_enabled, word_count, published_at, created_at, updated_at)
     VALUES (?,?,?,?,?,?,'',?,?,1,?,?,?,?)`,
    id,
    spec.author,
    spec.seriesId ?? null,
    spec.partNo ?? null,
    `Story ${id}`,
    "a paragraph of words",
    spec.genre ?? "fiction",
    spec.visibility ?? "public",
    spec.words ?? 900,
    spec.visibility === "draft" ? null : at,
    at,
    at,
  );
  for (const tag of spec.tags ?? []) {
    await run("INSERT INTO post_tags (post_id, tag) VALUES (?,?)", id, tag);
  }
}

const stats = (
  postId: string,
  s: { reads?: number; finishes?: number; reactions?: number; comments?: number },
) =>
  run(
    `INSERT INTO post_stats (post_id, reactions, comments, reads, finishes, finish_rate, computed_at)
     VALUES (?,?,?,?,?,?,?)`,
    postId,
    s.reactions ?? 0,
    s.comments ?? 0,
    s.reads ?? 0,
    s.finishes ?? 0,
    s.reads ? (s.finishes ?? 0) / s.reads : 0,
    NOW,
  );

const affinity = (userId: string, dimension: string, key: string, score: number) =>
  run(
    "INSERT INTO affinity (user_id, dimension, key, score, updated_at) VALUES (?,?,?,?,?)",
    userId, dimension, key, score, NOW,
  );

/** A reader the ranker trusts completely: §3.5 puts `trust` at 1 from a signal
    mass of 40, so a test about ordering is not also a test about cold start. */
const profileRow = (userId: string, signalMass = 40) =>
  run(
    `INSERT INTO reader_profile (user_id, median_words, reads_30d, finish_rate, signal_mass,
                                 computed_at, last_processed_at)
     VALUES (?,?,?,?,?,?,?)`,
    userId, 900, 5, 0.5, signalMass, NOW, NOW,
  );

beforeEach(async () => {
  __setNow(() => NOW);
  await user("reader");
  await user("ida");
  await user("jun");
  await user("kit");
});

/* ————— §3.4's table of pools ————— */

describe("the four pools ask for what §3.4 says they ask for", () => {
  it("Following: followed authors and followed series, thirty days, nobody else", async () => {
    await post("by_ida", { author: "ida" });
    await post("by_jun", { author: "jun" });
    await run("INSERT INTO series (id, author_id, title, created_at) VALUES (?,?,?,?)",
      "se_kit", "kit", "Kit's serial", 1);
    await post("kit_1", { author: "kit", seriesId: "se_kit", partNo: 1 });
    await post("stale", { author: "ida", at: NOW - 40 * DAY });

    const rows = await followingPool(["ida"], ["se_kit"], NOW - POOLS.following.days * DAY);
    expect(rows.map((r) => r.id).sort()).toEqual(["by_ida", "kit_1"]);
  });

  it("Following: a reader who follows nobody has an empty pool, not every pool", async () => {
    await post("by_ida", { author: "ida" });
    expect(await followingPool([], [], NOW - 30 * DAY)).toEqual([]);
  });

  it("Affinity: the reader's tags or their authors, twenty-one days", async () => {
    await post("tagged", { author: "jun", tags: ["slipstream"] });
    await post("authored", { author: "ida", tags: ["westerns"] });
    await post("neither", { author: "kit", tags: ["westerns"] });
    await post("old_tag", { author: "jun", tags: ["slipstream"], at: NOW - 30 * DAY });

    const rows = await affinityPool(["slipstream"], ["ida"], NOW - POOLS.affinity.days * DAY);
    expect(rows.map((r) => r.id).sort()).toEqual(["authored", "tagged"]);
  });

  it("Quality: only pieces with enough readers for a finish rate to mean anything", async () => {
    await post("finished", { author: "ida" });
    await post("abandoned", { author: "jun" });
    await post("unmeasured", { author: "kit" });
    await stats("finished", { reads: 20, finishes: 18 });
    await stats("abandoned", { reads: 20, finishes: 2 });
    await stats("unmeasured", { reads: 3, finishes: 3 });

    const rows = await qualityPool(NOW - POOLS.quality.days * DAY);
    // Ordered by finish rate, and the piece under §3.5's grace is absent: its
    // 1.0 is three people, not a measurement.
    expect(rows.map((r) => r.id)).toEqual(["finished", "abandoned"]);
    expect(DEFAULT_RANK_CONFIG.graceReads).toBe(10);
  });

  it("Exploration: above the median, plus everything still under the grace", async () => {
    await post("proven", { author: "ida" });
    await post("poor", { author: "jun" });
    await post("brand_new", { author: "kit" });
    await stats("proven", { reads: 20, finishes: 16 });
    await stats("poor", { reads: 20, finishes: 2 });
    // `brand_new` has no stats row at all, which is what a piece published five
    // minutes ago looks like.

    const rows = await explorationPool(NOW - POOLS.exploration.days * DAY, 0.5);
    expect(rows.map((r) => r.id).sort()).toEqual(["brand_new", "proven"]);
  });

  it("no pool ever offers a draft or an unlisted piece", async () => {
    await post("draft", { author: "ida", visibility: "draft", tags: ["slipstream"] });
    await post("unlisted", { author: "ida", visibility: "unlisted", tags: ["slipstream"] });
    await stats("unlisted", { reads: 20, finishes: 20 });
    await run("INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?,?,?)",
      "reader", "ida", 1);

    const since = NOW - 30 * DAY;
    const seen = [
      ...(await followingPool(["ida"], [], since)),
      ...(await affinityPool(["slipstream"], ["ida"], since)),
      ...(await qualityPool(since)),
      ...(await explorationPool(since, 0)),
    ].map((r) => r.id);
    expect(seen).toEqual([]);
  });
});

describe("candidate generation as a whole", () => {
  it("keeps the exploration pool for writers this reader has no row for", async () => {
    await post("known", { author: "ida" });
    await post("unknown", { author: "jun" });
    await affinity("reader", "author", "ida", 12);
    await profileRow("reader");

    const reader = await feedReader("reader", NOW);
    expect(reader.knownAuthors.has("ida")).toBe(true);
    const candidates = await candidatesFor(reader, NOW);
    const pools = new Map(candidates.map((c) => [c.id, c.pool]));
    expect(pools.get("unknown")).toBe("exploration");
    // `known` may still arrive through another pool; what it must never be is
    // an *exploration* candidate, which would pay §3.4's W_E for a claim the
    // reader's own affinity row disproves.
    expect(pools.get("known")).not.toBe("exploration");
  });

  it("carries the row through so a ranked page needs no second lookup", async () => {
    await post("p1", { author: "ida", tags: ["slipstream"] });
    await profileRow("reader");
    const candidates = await candidatesFor(await feedReader("reader", NOW), NOW);
    const found = candidates.find((c) => c.id === "p1");
    expect(found?.row.title).toBe("Story p1");
    expect(found?.tags).toEqual(["slipstream"]);
    expect(found?.authorHandle).toBe("ida");
  });
});

/* ————— §3.4's "then drop", and §3.8's invariants 2, 3 and 10 ————— */

describe("what a ranked feed drops before anyone sees it", () => {
  beforeEach(async () => {
    await profileRow("reader");
  });

  it("never ranks the reader's own writing", async () => {
    await post("mine", { author: "reader" });
    await post("theirs", { author: "ida" });
    const ranked = await rankedFeed(await feedReader("reader", NOW), NOW);
    expect(ranked.map((r) => r.post.id)).toEqual(["theirs"]);
  });

  it("never ranks a muted tag, a muted author or a muted series", async () => {
    await run("INSERT INTO series (id, author_id, title, created_at) VALUES (?,?,?,?)",
      "se_kit", "kit", "Kit's serial", 1);
    await post("by_tag", { author: "ida", tags: ["gore"] });
    await post("by_author", { author: "jun" });
    await post("by_series", { author: "kit", seriesId: "se_kit", partNo: 1 });
    await post("kept", { author: "kit" });
    for (const [kind, value] of [["tag", "gore"], ["author", "jun"], ["series", "se_kit"]]) {
      await run("INSERT INTO mutes (user_id, kind, value, created_at) VALUES (?,?,?,?)",
        "reader", kind, value, 1);
    }
    const ranked = await rankedFeed(await feedReader("reader", NOW), NOW);
    expect(ranked.map((r) => r.post.id)).toEqual(["kept"]);
  });

  it("never ranks a blocked person's work, whichever of them filed the block", async () => {
    await post("blocked_them", { author: "ida" });
    await post("blocked_me", { author: "jun" });
    await post("kept", { author: "kit" });
    await run("INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)",
      "reader", "ida", 1);
    await run("INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)",
      "jun", "reader", 1);
    const ranked = await rankedFeed(await feedReader("reader", NOW), NOW);
    expect(ranked.map((r) => r.post.id)).toEqual(["kept"]);
  });

  it("honours feed_seen, and forgets it again after a day", async () => {
    await post("seen", { author: "ida" });
    await post("fresh", { author: "jun" });
    await run("INSERT INTO feed_seen (user_id, post_id, seen_at) VALUES (?,?,?)",
      "reader", "seen", NOW - 60_000);
    expect((await rankedFeed(await feedReader("reader", NOW), NOW)).map((r) => r.post.id)).toEqual([
      "fresh",
    ]);

    // §3.6 sweeps the table at 24 hours; the read applies the same horizon, so a
    // deployment whose cron has not run does not narrow a feed with last week.
    await run("UPDATE feed_seen SET seen_at = ?", NOW - 2 * DAY);
    expect(
      (await rankedFeed(await feedReader("reader", NOW), NOW)).map((r) => r.post.id).sort(),
    ).toEqual(["fresh", "seen"]);
  });

  it("honours the ids a page says it has already shown", async () => {
    await post("one", { author: "ida" });
    await post("two", { author: "jun" });
    const reader = await feedReader("reader", NOW);
    const ranked = await rankedFeed(reader, NOW, ["one"]);
    expect(ranked.map((r) => r.post.id)).toEqual(["two"]);
  });

  it("gives every ranked row a reason (§3.8's invariant 9)", async () => {
    await post("p1", { author: "ida", tags: ["slipstream"] });
    await post("p2", { author: "jun" });
    await affinity("reader", "tag", "slipstream", 20);
    const ranked = await rankedFeed(await feedReader("reader", NOW), NOW);
    expect(ranked.length).toBe(2);
    for (const row of ranked) expect(row.reason.length).toBeGreaterThan(0);
    expect(ranked[0].reason).toContain("slipstream");
  });
});

/* ————— §3.7's tabs ————— */

describe("a page of each tab", () => {
  beforeEach(async () => {
    await profileRow("reader");
  });

  it("For you is ranked, and Latest is not", async () => {
    // Two pieces whose clock order and whose merit order disagree: the older
    // one is what this reader reads, and the newer one is by a stranger.
    await post("loved", { author: "ida", tags: ["slipstream"], at: NOW - 2 * DAY });
    await post("newer", { author: "kit", at: NOW - 60_000 });
    await affinity("reader", "tag", "slipstream", 30);
    await affinity("reader", "author", "ida", 30);

    const ranked = await feedPage({ view: "foryou" }, "reader", NOW);
    expect(ranked.items.map((i) => i.post.id)).toEqual(["loved", "newer"]);
    expect(ranked.items[0].reason).toBeTruthy();

    const latest = await feedPage({ view: "latest" }, "reader", NOW);
    expect(latest.items.map((i) => i.post.id)).toEqual(["newer", "loved"]);
    // A chronological row is offered no reason at all rather than a made-up one.
    expect(latest.items.every((i) => i.reason === "")).toBe(true);
  });

  it("Following is the followed writers and serials, in clock order", async () => {
    await run("INSERT INTO series (id, author_id, title, created_at) VALUES (?,?,?,?)",
      "se_kit", "kit", "Kit's serial", 1);
    await run("INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?,?,?)",
      "reader", "ida", 1);
    await run("INSERT INTO series_follows (user_id, series_id, created_at) VALUES (?,?,?)",
      "reader", "se_kit", 1);
    await post("older_follow", { author: "ida", at: NOW - 3 * DAY });
    await post("newer_follow", { author: "kit", seriesId: "se_kit", partNo: 1, at: NOW - DAY });
    await post("stranger", { author: "jun" });

    const page = await feedPage({ view: "following" }, "reader", NOW);
    expect(page.items.map((i) => i.post.id)).toEqual(["newer_follow", "older_follow"]);
  });

  it("gives a signed-out visitor Latest, and no ranked page at all", async () => {
    await post("p1", { author: "ida" });
    expect((await feedPage({ view: "latest" }, null, NOW)).items.map((i) => i.post.id)).toEqual([
      "p1",
    ]);
    expect(await feedPage({ view: "foryou" }, null, NOW)).toEqual({
      items: [],
      cursor: null,
      more: false,
    });
  });

  it("pages Latest at twenty rows and resumes exactly where it stopped", async () => {
    for (let i = 0; i < 25; i++) {
      await post(`p${String(i).padStart(2, "0")}`, { author: "ida", at: NOW - i * 60_000 });
    }
    const first = await feedPage({ view: "latest" }, "reader", NOW);
    expect(first.items.length).toBe(FEED_PAGE_SIZE);
    expect(first.more).toBe(true);

    const second = await feedPage({ view: "latest", cursor: first.cursor }, "reader", NOW);
    expect(second.items.length).toBe(5);
    expect(second.more).toBe(false);
    const ids = [...first.items, ...second.items].map((i) => i.post.id);
    expect(new Set(ids).size).toBe(25);
  });

  it("pages For you without ever offering the same piece twice", async () => {
    // Through the affinity pool, whose quota is eighty: the exploration pool is
    // twenty by §3.4's table, so a reader with no profile at all has a feed one
    // page deep and nothing to page to. That is §3.5's cold start, not a bug.
    await affinity("reader", "tag", "slipstream", 30);
    for (let i = 0; i < 25; i++) {
      await user(`w${i}`);
      await post(`p${String(i).padStart(2, "0")}`, {
        author: `w${i}`,
        at: NOW - i * 60_000,
        tags: ["slipstream"],
      });
    }
    const first = await feedPage({ view: "foryou" }, "reader", NOW);
    expect(first.items.length).toBe(FEED_PAGE_SIZE);
    const shown = first.items.map((i) => i.post.id);
    const second = await feedPage({ view: "foryou", shown }, "reader", NOW);
    expect(second.items.length).toBe(5);
    expect(second.items.some((i) => shown.includes(i.post.id))).toBe(false);
  });

  it("hands a row its excerpt rather than the whole manuscript", async () => {
    await run(
      `INSERT INTO posts (id, author_id, title, body, note, genre, visibility, comments_enabled,
                          word_count, published_at, created_at, updated_at)
       VALUES ('long','ida','Long','${"word ".repeat(400)}','','fiction','public',1,400,?,?,?)`,
      NOW, NOW, NOW,
    );
    const page = await feedPage({ view: "latest" }, "reader", NOW);
    expect(page.items[0].post.body.length).toBeLessThan(300);
  });
});

/* ————— §3.7's mirror, and the tab it remembers ————— */

describe("the profile shown back to the reader", () => {
  it("normalizes to their own top key and reports only what it likes", async () => {
    await affinity("reader", "tag", "slipstream", 40);
    await affinity("reader", "tag", "westerns", 10);
    await affinity("reader", "tag", "gore", -6);
    await affinity("reader", "author", "ida", 8);
    await profileRow("reader", 20);

    const taste = await readerTaste("reader");
    expect(taste.tags.map((t) => t.key)).toEqual(["slipstream", "westerns"]);
    expect(taste.tags[0].score).toBe(1);
    expect(taste.tags[1].score).toBeCloseTo(0.25, 12);
    expect(taste.authors).toEqual([{ id: "ida", handle: "ida", score: 1 }]);
    expect(taste.signalMass).toBe(20);
  });

  it("is empty rather than absent for a reader with no profile at all", async () => {
    expect(await readerTaste("reader")).toEqual({
      tags: [],
      authors: [],
      signalMass: 0,
      computedAt: 0,
    });
  });
});

describe("the tab a reader is remembered in", () => {
  it("stores one of §3.7's three and nothing else", async () => {
    expect(await storedFeedTab("reader")).toBe(null);
    await storeFeedTab("reader", "following");
    expect(await storedFeedTab("reader")).toBe("following");
    expect(isFeedTab("top")).toBe(false);
    expect(isFeedTab("foryou")).toBe(true);
  });

  it("keeps a preference it does not understand rather than dropping it", async () => {
    await run("INSERT INTO prefs (user_id, json) VALUES (?,?)", "reader", '{"someday":"a value"}');
    await storeFeedTab("reader", "latest");
    const row = await storedFeedTab("reader");
    expect(row).toBe("latest");
    const stored = await run("SELECT json FROM prefs WHERE user_id = ?", "reader");
    expect(String(stored.rows[0].json)).toContain("someday");
  });

  it("reads a corrupt blob as no preference rather than throwing", async () => {
    await run("INSERT INTO prefs (user_id, json) VALUES (?,?)", "reader", "not json at all");
    expect(await storedFeedTab("reader")).toBe(null);
  });
});
