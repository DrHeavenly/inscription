import { describe, expect, it } from "vitest";
import { run } from "@/lib/db";
import { candidatesFor, feedPage, feedReader, rankedFeed } from "@/lib/candidates";
import { rank } from "@/lib/rank";
import { withTestDb } from "../helpers/db";
import {
  DAY,
  FIXED_NOW,
  HOUR,
  ago,
  finishedSitting,
  pinClock,
  seedAffinity,
  seedBlock,
  seedFeedSeen,
  seedFollow,
  seedMute,
  seedPost,
  seedReading,
  seedReaderProfile,
  seedSeries,
  seedSeriesFollow,
  seedStats,
  seedUser,
  seedUsers,
} from "../fixtures/ledger";

withTestDb();

const ids = (rows: { post: { id: string } }[]) => rows.map((r) => r.post.id);
const shown = (page: { items: { post: { id: string } }[] }) => page.items.map((i) => i.post.id);

async function world() {
  pinClock();
  await seedUsers("reader", "writer");
  await seedReaderProfile("reader", { signalMass: 80 });
}

/** A serial by one author, part 1 first, each part a day newer than the last. */
async function serial(seriesId: string, author: string, parts: number): Promise<string[]> {
  await seedSeries(seriesId, author);
  const out: string[] = [];
  for (let n = 1; n <= parts; n += 1) {
    const id = `${seriesId}_${n}`;
    await seedPost(id, { author, seriesId, partNo: n, publishedAt: ago((parts - n + 1) * DAY) });
    await seedStats(id, { reads: 40, finishes: 30 });
    out.push(id);
  }
  return out;
}

describe("§3.8 invariant 4 — nothing unpublished reaches a ranked page", () => {
  it("refuses a draft, an unlisted piece and a public row with no published_at", async () => {
    await world();
    await seedFollow("reader", "writer");
    await seedPost("draft", { author: "writer", visibility: "draft" });
    await seedPost("unlisted", { author: "writer", visibility: "unlisted" });
    await seedPost("never", { author: "writer", publishedAt: null });
    await seedPost("ok", { author: "writer" });
    for (const id of ["draft", "unlisted", "never", "ok"]) {
      await seedStats(id, { reads: 40, finishes: 30 });
    }

    expect(shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW))).toEqual(["ok"]);
  });

  it("keeps an unlisted piece out of every pool, even one the reader follows the series of", async () => {
    await world();
    await seedSeries("s1", "writer");
    await seedSeriesFollow("reader", "s1");
    await seedFollow("reader", "writer");
    await seedAffinity("reader", "author", "writer", 40);
    await seedAffinity("reader", "tag", "slipstream", 40);
    await seedPost("hidden", {
      author: "writer",
      seriesId: "s1",
      partNo: 1,
      visibility: "unlisted",
      tags: ["slipstream"],
    });
    await seedStats("hidden", { reads: 500, finishes: 500 });

    const reader = await feedReader("reader", FIXED_NOW);
    expect(await candidatesFor(reader, FIXED_NOW)).toEqual([]);
  });
});

describe("§3.8 invariant 3 — mutes and blocks, through the whole feed path", () => {
  it("refuses a blocked person's work whichever of them filed the block", async () => {
    await world();
    await seedUsers("i_blocked", "blocked_me");
    await seedFollow("reader", "i_blocked");
    await seedFollow("reader", "blocked_me");
    await seedFollow("reader", "writer");
    await seedBlock("reader", "i_blocked");
    await seedBlock("blocked_me", "reader");
    await seedPost("theirs", { author: "i_blocked" });
    await seedPost("hers", { author: "blocked_me" });
    await seedPost("fine", { author: "writer" });
    for (const id of ["theirs", "hers", "fine"]) await seedStats(id, { reads: 40, finishes: 30 });

    expect(shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW))).toEqual(["fine"]);
  });

  it("refuses a muted tag carried among the tags of a piece it otherwise loves", async () => {
    await world();
    await seedFollow("reader", "writer");
    await seedMute("reader", "tag", "gore");
    await seedAffinity("reader", "tag", "slipstream", 40);
    await seedAffinity("reader", "author", "writer", 40);
    await seedPost("mixed", { author: "writer", tags: ["slipstream", "gore"] });
    await seedStats("mixed", { reads: 200, finishes: 200, reactions: 90 });

    expect(shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW))).toEqual([]);
  });

  it("refuses a muted series the reader is part-way through", async () => {
    await world();
    const parts = await serial("s1", "writer", 3);
    await seedSeriesFollow("reader", "s1");
    await seedMute("reader", "series", "s1");
    await seedReading("reader", parts[0], { ...finishedSitting(), at: ago(2 * DAY) });

    const reader = await feedReader("reader", FIXED_NOW);
    expect(ids(await rankedFeed(reader, FIXED_NOW))).toEqual([]);
  });

  it("does not let a muted part 1 promote part 2 in its place", async () => {
    await world();
    const parts = await serial("s1", "writer", 3);
    await seedSeriesFollow("reader", "s1");
    await seedMute("reader", "tag", "gore");
    await run("INSERT INTO post_tags (post_id, tag) VALUES (?,?)", parts[0], "gore");

    const reader = await feedReader("reader", FIXED_NOW);
    expect(ids(await rankedFeed(reader, FIXED_NOW))).toEqual([]);
  });

  it("does not let a blocked next part promote the one after it", async () => {
    await world();
    const parts = await serial("s1", "writer", 4);
    await seedSeriesFollow("reader", "s1");
    await seedReading("reader", parts[0], { ...finishedSitting(), at: ago(2 * DAY) });
    await seedBlock("writer", "reader");

    const reader = await feedReader("reader", FIXED_NOW);
    expect(ids(await rankedFeed(reader, FIXED_NOW))).toEqual([]);
  });
});

describe("§3.8 invariant 10 — the reader's own writing is never ranked back at them", () => {
  it("refuses the reader's own serial however far into it they are", async () => {
    await world();
    const parts = await serial("mine", "reader", 3);
    await seedSeriesFollow("reader", "mine");
    await seedFollow("reader", "reader");
    await seedReading("reader", parts[0], { ...finishedSitting(), at: ago(2 * DAY) });

    const reader = await feedReader("reader", FIXED_NOW);
    expect(ids(await rankedFeed(reader, FIXED_NOW))).toEqual([]);
  });

  it("refuses the reader's own piece where the exploration pool would have offered it", async () => {
    await world();
    await seedPost("mine", { author: "reader", publishedAt: ago(2 * HOUR) });
    await seedStats("mine", { reads: 0, finishes: 0 });

    const reader = await feedReader("reader", FIXED_NOW);
    const candidates = await candidatesFor(reader, FIXED_NOW);
    // The pools are reader-blind by design (§3.6's cache), so the row is fetched
    // and the refusal has to happen in `rank()`. That is what is being checked.
    expect(candidates.map((c) => c.id)).toEqual(["mine"]);
    expect(ids(rank(reader.profile, candidates, FIXED_NOW))).toEqual([]);
  });
});

describe("§3.8 invariant 2 — feed_seen, honoured across a session's pages", () => {
  it("refuses a piece already seen this session, and forgets it after a day", async () => {
    await world();
    await seedFollow("reader", "writer");
    await seedPost("p1", { author: "writer", publishedAt: ago(HOUR) });
    await seedStats("p1", { reads: 40, finishes: 30 });
    await seedFeedSeen("reader", "p1", ago(2 * HOUR));

    expect(shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW))).toEqual([]);

    await run("UPDATE feed_seen SET seen_at = ?", ago(2 * DAY));
    expect(shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW))).toEqual(["p1"]);
  });

  it("pages a whole session without ever repeating a piece", async () => {
    await world();
    await seedFollow("reader", "writer");
    for (let n = 0; n < 45; n += 1) {
      const id = `p${String(n).padStart(2, "0")}`;
      await seedPost(id, { author: "writer", publishedAt: ago((n + 1) * HOUR) });
      await seedStats(id, { reads: 40, finishes: 30 });
    }

    const seen: string[] = [];
    for (let page = 0; page < 4; page += 1) {
      const got = await feedPage({ view: "foryou", shown: seen }, "reader", FIXED_NOW);
      for (const id of shown(got)) {
        expect(seen).not.toContain(id);
        seen.push(id);
      }
      // What `moreFeed()` writes to `feed_seen` between one page and the next.
      for (const id of seen) await seedFeedSeen("reader", id).catch(() => {});
    }
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("honours feed_seen alone when the browser names nothing", async () => {
    await world();
    await seedFollow("reader", "writer");
    for (let n = 0; n < 30; n += 1) {
      const id = `p${String(n).padStart(2, "0")}`;
      await seedPost(id, { author: "writer", publishedAt: ago((n + 1) * HOUR) });
      await seedStats(id, { reads: 40, finishes: 30 });
    }

    const first = shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW));
    for (const id of first) await seedFeedSeen("reader", id);
    const second = shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW));
    expect(second.filter((id) => first.includes(id))).toEqual([]);
  });
});

describe("§3.5's cold start relaxes the ordering, never the filters", () => {
  it("refuses everything forbidden for a reader with no profile row at all", async () => {
    pinClock();
    await seedUsers("reader", "writer", "blocked_me");
    await seedFollow("reader", "writer");
    await seedFollow("reader", "blocked_me");
    await seedBlock("blocked_me", "reader");
    await seedMute("reader", "tag", "gore");
    await seedPost("theirs", { author: "blocked_me" });
    await seedPost("gory", { author: "writer", tags: ["gore"] });
    await seedPost("draft", { author: "writer", visibility: "draft" });
    await seedPost("mine", { author: "reader" });
    await seedPost("seen", { author: "writer" });
    await seedPost("fine", { author: "writer" });
    for (const id of ["theirs", "gory", "draft", "mine", "seen", "fine"]) {
      await seedStats(id, { reads: 40, finishes: 40 });
    }
    await seedFeedSeen("reader", "seen", ago(HOUR));

    const reader = await feedReader("reader", FIXED_NOW);
    expect(reader.profile.signalMass).toBe(0);
    expect(ids(await rankedFeed(reader, FIXED_NOW))).toEqual(["fine"]);
  });
});

describe("§3.7's chronological tabs owe the same privacy", () => {
  it("keeps a blocked person and a muted tag out of Latest, Following and Most held", async () => {
    await world();
    await seedUser("blocked_me");
    await seedFollow("reader", "blocked_me");
    await seedFollow("reader", "writer");
    await seedBlock("blocked_me", "reader");
    await seedMute("reader", "tag", "gore");
    await seedPost("theirs", { author: "blocked_me" });
    await seedPost("gory", { author: "writer", tags: ["gore"] });
    await seedPost("fine", { author: "writer" });

    for (const view of ["latest", "following", "top"] as const) {
      expect(shown(await feedPage({ view }, "reader", FIXED_NOW))).toEqual(["fine"]);
    }
  });

  it("leaves a draft and an unlisted piece out of every tab", async () => {
    await world();
    await seedFollow("reader", "writer");
    await seedPost("draft", { author: "writer", visibility: "draft" });
    await seedPost("unlisted", { author: "writer", visibility: "unlisted" });
    await seedPost("never", { author: "writer", publishedAt: null });
    await seedPost("fine", { author: "writer" });
    await seedStats("fine", { reads: 40, finishes: 30 });

    for (const view of ["latest", "following", "top", "foryou"] as const) {
      expect(shown(await feedPage({ view }, "reader", FIXED_NOW))).toEqual(["fine"]);
    }
  });
});
