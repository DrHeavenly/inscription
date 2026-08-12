import { describe, expect, it } from "vitest";
import { all, run } from "@/lib/db";
import { candidatesFor, feedPage, feedReader, rankedFeed, readerTaste } from "@/lib/candidates";
import { rank } from "@/lib/rank";
import { withTestDb } from "../helpers/db";
import {
  DAY,
  FIXED_NOW,
  HOUR,
  ago,
  chapterId,
  finishedSitting,
  midSitting,
  pinClock,
  seedAffinity,
  seedBlock,
  seedFeedSeen,
  seedFollow,
  seedMute,
  seedPost,
  seedProlific,
  seedReaderProfile,
  seedReading,
  seedSerial,
  seedSeries,
  seedSeriesFollow,
  seedStats,
  seedUser,
  seedUsers,
} from "../fixtures/ledger";

/**
 * §3.8's invariants 2, 3, 4 and 10 attacked from the side the existing suites
 * approach head-on: not "is a forbidden row filtered" — `feed-privacy.test.ts`
 * settles that — but "what happens when the forbidden row is the one the ranker
 * has already decided to build a page around".
 *
 * The serial gate is where that question has teeth. It picks exactly one part
 * per series *after* `admissible()` has run, so a fixture whose muted, blocked,
 * unlisted or reader-authored row is the part the gate would have landed on is
 * asking whether the two rules compose or whether the second quietly promotes
 * the chapter behind the first. Likewise the pools: each has a LIMIT applied in
 * SQL, before any per-reader filter, so a corpus that fills one entirely with
 * forbidden rows is asking whether starvation is answered with an empty page or
 * with a leak.
 */

withTestDb();

const ids = (rows: { post: { id: string } }[]) => rows.map((r) => r.post.id);
const shown = (page: { items: { post: { id: string } }[] }) => page.items.map((i) => i.post.id);

async function world() {
  pinClock();
  await seedUsers("reader", "writer");
  await seedReaderProfile("reader", { signalMass: 80 });
}

describe("§3.8 invariant 4 — the gate never promotes the chapter behind a hidden one", () => {
  it("refuses a visibility value outside the vocabulary", async () => {
    await world();
    await seedFollow("reader", "writer");
    await seedPost("weird", { author: "writer" });
    // Nothing constrains `posts.visibility` in the DDL, and every read path
    // tests for the literal 'public' rather than against the other two.
    await run("UPDATE posts SET visibility = 'archived' WHERE id = ?", "weird");
    await seedPost("ok", { author: "writer" });
    await seedStats("weird", { reads: 90, finishes: 90 });
    await seedStats("ok", { reads: 40, finishes: 30 });

    expect(shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW))).toEqual(["ok"]);
  });

  it("offers nothing when part 1 of an untouched serial is unlisted", async () => {
    await world();
    await seedSerial({ id: "s1", author: "writer", chapters: 3, holes: { unlisted: [1] } });
    await seedSeriesFollow("reader", "s1");
    for (const part of [2, 3]) await seedStats(chapterId("s1", part), { reads: 200, finishes: 200 });

    const reader = await feedReader("reader", FIXED_NOW);
    expect(ids(await rankedFeed(reader, FIXED_NOW))).toEqual([]);
  });

  it("offers nothing when part 1 of an untouched serial is a draft", async () => {
    await world();
    await seedSerial({ id: "s1", author: "writer", chapters: 3, holes: { drafted: [1] } });
    await seedSeriesFollow("reader", "s1");
    for (const part of [2, 3]) await seedStats(chapterId("s1", part), { reads: 200, finishes: 200 });

    const reader = await feedReader("reader", FIXED_NOW);
    expect(ids(await rankedFeed(reader, FIXED_NOW))).toEqual([]);
  });
});

describe("§3.8 invariant 3 — when the forbidden row is the gate itself", () => {
  it("does not promote part n+2 when part n+1 is by a muted author", async () => {
    await world();
    await seedUser("guest");
    await seedSerial({
      id: "s1",
      author: "writer",
      chapters: 3,
      byOther: { 2: "guest" },
      latest: ago(DAY),
    });
    await seedSeriesFollow("reader", "s1");
    for (const part of [1, 2, 3]) await seedStats(chapterId("s1", part), { reads: 60, finishes: 50 });
    await seedMute("reader", "author", "guest");
    await seedReading("reader", chapterId("s1", 1), { ...finishedSitting(), at: ago(2 * DAY) });

    const reader = await feedReader("reader", FIXED_NOW);
    expect(ids(await rankedFeed(reader, FIXED_NOW))).toEqual([]);
  });

  it("keeps a blocked author who saturates the affinity pool out of the page", async () => {
    await world();
    await seedUser("loud");
    await seedBlock("loud", "reader");
    await seedAffinity("reader", "author", "loud", 90);
    await seedAffinity("reader", "tag", "slipstream", 50);
    // More than §3.4's affinity quota, all of it forbidden: the pool's LIMIT is
    // spent in SQL before this reader's blocks are known.
    await seedProlific("loud", 90, { tags: ["slipstream"], reads: 80, finishes: 70 });
    await seedPost("quiet", { author: "writer", tags: ["slipstream"], publishedAt: ago(2 * HOUR) });
    await seedStats("quiet", { reads: 40, finishes: 30 });

    const page = shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW));
    expect(page.filter((id) => id.startsWith("loud"))).toEqual([]);
  });

  it("keeps a muted tag out when it saturates the quality pool", async () => {
    await world();
    await seedMute("reader", "tag", "gore");
    await seedProlific("writer", 60, { prefix: "g", tags: ["gore"], reads: 100, finishes: 100 });

    expect(shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW))).toEqual([]);
  });

  it("retires an author from page two when the block lands between the pages", async () => {
    await world();
    await seedUser("later");
    await seedFollow("reader", "writer");
    await seedFollow("reader", "later");
    await seedProlific("writer", 30, { prefix: "w" });
    await seedProlific("later", 30, { prefix: "l" });

    const first = shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW));
    await seedBlock("later", "reader");
    const second = shown(await feedPage({ view: "foryou", shown: first }, "reader", FIXED_NOW));
    expect(second.filter((id) => id.startsWith("l"))).toEqual([]);
  });

  it("does not resurrect a series whose mid-part is by a blocked author", async () => {
    await world();
    await seedSerial({ id: "s1", author: "writer", chapters: 4, latest: ago(DAY) });
    await seedSeriesFollow("reader", "s1");
    for (const part of [1, 2, 3, 4]) await seedStats(chapterId("s1", part), { reads: 60, finishes: 50 });
    await seedReading("reader", chapterId("s1", 2), { ...midSitting(), at: ago(2 * DAY) });
    await seedBlock("reader", "writer");

    const reader = await feedReader("reader", FIXED_NOW);
    expect(ids(await rankedFeed(reader, FIXED_NOW))).toEqual([]);
  });
});

describe("§3.8 invariant 10 — every pool arguing at once for the reader's own work", () => {
  it("refuses a piece the reader follows, has affinity for, and wrote", async () => {
    await world();
    await seedFollow("reader", "reader");
    await seedSeries("mine", "reader");
    await seedSeriesFollow("reader", "mine");
    await seedAffinity("reader", "author", "reader", 90);
    await seedAffinity("reader", "tag", "slipstream", 90);
    await seedPost("mine_1", {
      author: "reader",
      seriesId: "mine",
      partNo: 1,
      tags: ["slipstream"],
      publishedAt: ago(HOUR),
    });
    await seedStats("mine_1", { reads: 400, finishes: 400, reactions: 200, comments: 90 });
    await seedPost("other", { author: "writer", publishedAt: ago(2 * HOUR) });
    await seedStats("other", { reads: 40, finishes: 30 });

    const reader = await feedReader("reader", FIXED_NOW);
    const candidates = await candidatesFor(reader, FIXED_NOW);
    // The pools are reader-blind (§3.6's cache), so the row is fetched by all
    // four and the refusal has to be `rank()`'s.
    expect(candidates.map((c) => c.id)).toContain("mine_1");
    expect(ids(rank(reader.profile, candidates, FIXED_NOW))).toEqual(["other"]);
  });

  it("refuses the reader's own part n+1 without promoting part n+2", async () => {
    await world();
    await seedSerial({
      id: "s1",
      author: "writer",
      chapters: 3,
      byOther: { 2: "reader" },
      latest: ago(DAY),
    });
    await seedSeriesFollow("reader", "s1");
    for (const part of [1, 2, 3]) await seedStats(chapterId("s1", part), { reads: 60, finishes: 50 });
    await seedReading("reader", chapterId("s1", 1), { ...finishedSitting(), at: ago(2 * DAY) });

    const reader = await feedReader("reader", FIXED_NOW);
    expect(ids(await rankedFeed(reader, FIXED_NOW))).toEqual([]);
  });
});

describe("§3.8 invariant 2 — the edges of one session", () => {
  it("shows a piece once when all four pools nominate it", async () => {
    await world();
    await seedFollow("reader", "writer");
    await seedAffinity("reader", "author", "writer", 40);
    await seedAffinity("reader", "tag", "slipstream", 40);
    await seedPost("p1", { author: "writer", tags: ["slipstream"], publishedAt: ago(HOUR) });
    await seedStats("p1", { reads: 40, finishes: 40 });

    expect(shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW))).toEqual(["p1"]);
  });

  it("repeats nothing over a session longer than the browser's own memory", async () => {
    await world();
    // Forty writers so §3.4's two-per-author cap does not end the session before
    // `MAX_SHOWN` is reached, and `shown` is truncated the way `moreFeed()`
    // truncates it — the first two hundred ids and no more.
    for (let n = 0; n < 40; n += 1) {
      await seedUser(`a${n}`);
      await seedFollow("reader", `a${n}`);
      await seedProlific(`a${n}`, 6, { cadence: 7 * HOUR });
    }

    const seen: string[] = [];
    const written = new Set<string>();
    for (let page = 0; page < 14; page += 1) {
      const got = await feedPage({ view: "foryou", shown: seen.slice(0, 200) }, "reader", FIXED_NOW);
      for (const id of shown(got)) {
        expect(seen).not.toContain(id);
        seen.push(id);
      }
      for (const id of seen.slice(0, 200)) {
        if (written.has(id)) continue;
        written.add(id);
        await seedFeedSeen("reader", id);
      }
    }
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("keeps one reader's feed_seen out of another reader's feed", async () => {
    await world();
    await seedUser("other_reader");
    await seedFollow("reader", "writer");
    await seedFollow("other_reader", "writer");
    await seedPost("p1", { author: "writer", publishedAt: ago(HOUR) });
    await seedStats("p1", { reads: 40, finishes: 30 });
    await seedFeedSeen("other_reader", "p1", ago(HOUR));

    expect(shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW))).toEqual(["p1"]);
  });

  it("leaves feed_seen untouched by a render", async () => {
    await world();
    await seedFollow("reader", "writer");
    await seedPost("p1", { author: "writer" });
    await seedStats("p1", { reads: 40, finishes: 30 });
    await feedPage({ view: "foryou" }, "reader", FIXED_NOW);
    expect(await all("SELECT * FROM feed_seen")).toEqual([]);
  });

  it("cannot be widened by a continuation naming ids it was never shown", async () => {
    await world();
    await seedFollow("reader", "writer");
    await seedPost("p1", { author: "writer", visibility: "draft" });
    await seedPost("p2", { author: "writer" });
    await seedStats("p2", { reads: 40, finishes: 30 });

    const page = await feedPage(
      { view: "foryou", shown: ["p1", "nonexistent"] },
      "reader",
      FIXED_NOW,
    );
    expect(shown(page)).toEqual(["p2"]);
  });
});

describe("the same privacy, asked of the paths that are never ranked", () => {
  it("gives a signed-out visitor nothing private on any tab", async () => {
    await world();
    await seedPost("draft", { author: "writer", visibility: "draft" });
    await seedPost("unlisted", { author: "writer", visibility: "unlisted" });
    await seedPost("never", { author: "writer", publishedAt: null });
    await seedPost("fine", { author: "writer" });
    for (const view of ["latest", "following", "top", "foryou"] as const) {
      const got = shown(await feedPage({ view }, null, FIXED_NOW));
      expect(got.filter((id) => id !== "fine")).toEqual([]);
    }
  });

  it("does not let the reader's own drafts onto their own chronological tabs", async () => {
    await world();
    await seedFollow("reader", "reader");
    await seedPost("mine_draft", { author: "reader", visibility: "draft" });
    await seedPost("mine_unlisted", { author: "reader", visibility: "unlisted" });
    await seedPost("mine_public", { author: "reader" });
    for (const view of ["latest", "following", "top"] as const) {
      expect(shown(await feedPage({ view }, "reader", FIXED_NOW))).toEqual(["mine_public"]);
    }
  });

  it("reads a block in both directions even when both rows exist", async () => {
    await world();
    await seedFollow("reader", "writer");
    await seedBlock("reader", "writer");
    await seedBlock("writer", "reader");
    await seedPost("p1", { author: "writer" });
    await seedStats("p1", { reads: 40, finishes: 30 });

    const reader = await feedReader("reader", FIXED_NOW);
    expect(reader.profile.hardFilters.authorIds.has("writer")).toBe(true);
    expect(ids(await rankedFeed(reader, FIXED_NOW))).toEqual([]);
  });

  it("never names a muted tag as a row's topTag", async () => {
    await world();
    await seedFollow("reader", "writer");
    await seedMute("reader", "tag", "gore");
    await seedAffinity("reader", "tag", "quiet", 40);
    await seedPost("p1", { author: "writer", tags: ["quiet"], publishedAt: ago(HOUR) });
    await seedStats("p1", { reads: 40, finishes: 30 });

    const page = await feedPage({ view: "foryou" }, "reader", FIXED_NOW);
    expect(page.items.map((i) => i.topTag)).toEqual(["quiet"]);
  });
});

/**
 * §3.7's mirror is the one surface in `lib/candidates.ts` that lists *people*
 * rather than posts, and `AGENTS.md` states the rule for exactly that: "a query
 * that lists people rather than content composes `notBlocked()` against
 * whichever column names them". `readerTaste()` names writers, joins `users`
 * for their handles, and `/account` renders each one as a link to `/u/handle` —
 * with no `notBlocked()` anywhere in it.
 *
 * `test/unit/visibility-seam.test.ts` cannot catch this: it reads the modules
 * that query `posts` or `comments`, and this query touches neither.
 */
describe("§2.5's block is symmetric on every surface", () => {
  it("keeps a person who blocked the reader out of the reader's taste mirror", async () => {
    pinClock();
    await seedUsers("reader", "blocked_me", "fine");
    await seedReaderProfile("reader", { signalMass: 80 });
    await seedAffinity("reader", "author", "blocked_me", 40);
    await seedAffinity("reader", "author", "fine", 20);
    await seedBlock("blocked_me", "reader");

    expect((await readerTaste("reader")).authors.map((a) => a.handle)).toEqual(["fine"]);
  });

  it("keeps a person the reader has blocked out of the reader's taste mirror", async () => {
    pinClock();
    await seedUsers("reader", "i_blocked", "fine");
    await seedReaderProfile("reader", { signalMass: 80 });
    await seedAffinity("reader", "author", "i_blocked", 40);
    await seedAffinity("reader", "author", "fine", 20);
    await seedBlock("reader", "i_blocked");

    expect((await readerTaste("reader")).authors.map((a) => a.handle)).toEqual(["fine"]);
  });
});
