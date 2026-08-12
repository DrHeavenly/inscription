import { describe, expect, it } from "vitest";
import { all } from "@/lib/db";
import { feedPage } from "@/lib/candidates";
import { withTestDb } from "../helpers/db";
import {
  DAY,
  FIXED_NOW,
  HOUR,
  ago,
  finishedSitting,
  midSitting,
  pinClock,
  seedAffinity,
  seedBlock,
  seedFeedSeen,
  seedFollow,
  seedMute,
  seedPost,
  seedReaderProfile,
  seedReading,
  seedSeries,
  seedSeriesFollow,
  seedStats,
  seedUser,
} from "../fixtures/ledger";

withTestDb();

/** A seeded PRNG, so a corpus that breaks something can be rebuilt from its
    seed rather than described. */
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1_664_525 + 1_013_904_223) >>> 0;
    return s / 4_294_967_296;
  };
}

const TAGS = ["slipstream", "gore", "westerns", "quiet", "epistolary"];
const VISIBILITIES = ["public", "public", "public", "unlisted", "draft"] as const;

type Forbidden = {
  unpublished: Set<string>;
  blocked: Set<string>;
  mutedTag: Set<string>;
  mutedAuthorOrSeries: Set<string>;
  seen: Set<string>;
  own: Set<string>;
};

/**
 * A corpus with every privacy attribute in it, and the independent answer to
 * "what may this reader never see" — computed from the seeded rows directly
 * rather than from the code under test.
 */
async function corpus(seed: number): Promise<Forbidden> {
  const rand = prng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];

  pinClock();
  const authors = ["a0", "a1", "a2", "a3", "a4", "a5"];
  await seedUser("reader");
  for (const a of authors) await seedUser(a);
  await seedReaderProfile("reader", { signalMass: 80 });

  for (let s = 0; s < 3; s += 1) await seedSeries(`se${s}`, authors[s]);

  const forbidden: Forbidden = {
    unpublished: new Set(),
    blocked: new Set(),
    mutedTag: new Set(),
    mutedAuthorOrSeries: new Set(),
    seen: new Set(),
    own: new Set(),
  };

  // Blocks in both directions, mutes of all three kinds.
  await seedBlock("reader", "a1");
  await seedBlock("a2", "reader");
  await seedMute("reader", "author", "a3");
  await seedMute("reader", "tag", "gore");
  await seedMute("reader", "series", "se2");
  await seedFollow("reader", "a0");
  await seedFollow("reader", "a1");
  await seedFollow("reader", "a2");
  await seedFollow("reader", "a3");
  await seedFollow("reader", "a4");
  await seedSeriesFollow("reader", "se0");
  await seedSeriesFollow("reader", "se1");
  await seedSeriesFollow("reader", "se2");
  await seedAffinity("reader", "tag", "slipstream", 30);
  await seedAffinity("reader", "author", "a0", 20);
  await seedAffinity("reader", "author", "a4", 5);

  for (let i = 0; i < 70; i += 1) {
    const id = `p${String(i).padStart(2, "0")}`;
    // Every sixth piece is the reader's own, which is what invariant 10 is about.
    const author = i % 6 === 0 ? "reader" : pick(authors);
    const visibility = pick(VISIBILITIES);
    const inSeries = rand() < 0.4;
    const seriesId = inSeries ? `se${Math.floor(rand() * 3)}` : null;
    const tags = TAGS.filter(() => rand() < 0.35);
    // A public row with no publication date: the third thing invariant 4 names,
    // and the one the app itself cannot write.
    const orphan = rand() < 0.08 && visibility === "public";
    await seedPost(id, {
      author,
      visibility,
      seriesId,
      partNo: seriesId ? 1 + Math.floor(rand() * 4) : null,
      tags,
      genre: pick(["fiction", "essay", "poetry"]),
      publishedAt: orphan ? null : ago(Math.floor(rand() * 13 * DAY)),
    });
    const reads = Math.floor(rand() * 60);
    await seedStats(id, {
      reads,
      finishes: Math.floor(reads * rand()),
      reactions: Math.floor(rand() * 30),
      comments: Math.floor(rand() * 8),
    });

    if (visibility !== "public" || orphan) forbidden.unpublished.add(id);
    if (author === "a1" || author === "a2") forbidden.blocked.add(id);
    if (tags.includes("gore")) forbidden.mutedTag.add(id);
    if (author === "a3" || seriesId === "se2") forbidden.mutedAuthorOrSeries.add(id);
    if (author === "reader") forbidden.own.add(id);

    if (rand() < 0.15) {
      await seedFeedSeen("reader", id, ago(Math.floor(rand() * 20 * HOUR)));
      forbidden.seen.add(id);
    }
    // Some reading history, so the serial rules and the profile are live rather
    // than theoretical while the privacy rules are under test.
    if (author !== "reader" && rand() < 0.2) {
      await seedReading("reader", id, {
        ...(rand() < 0.5 ? finishedSitting() : midSitting()),
        at: ago(Math.floor(1 + rand() * 20) * HOUR),
      });
    }
  }

  return forbidden;
}

describe("§3.8 invariants 2, 3, 4 and 10 over a seeded corpus", () => {
  for (const seed of [1, 7, 42, 1337, 90_210]) {
    it(`admits nothing forbidden, at seed ${seed}`, async () => {
      const forbidden = await corpus(seed);
      const page = await feedPage({ view: "foryou" }, "reader", FIXED_NOW);
      const got = page.items.map((i) => i.post.id);
      expect(got.length).toBeGreaterThan(0);

      expect(got.filter((id) => forbidden.unpublished.has(id))).toEqual([]);
      expect(got.filter((id) => forbidden.blocked.has(id))).toEqual([]);
      expect(got.filter((id) => forbidden.mutedTag.has(id))).toEqual([]);
      expect(got.filter((id) => forbidden.mutedAuthorOrSeries.has(id))).toEqual([]);
      expect(got.filter((id) => forbidden.seen.has(id))).toEqual([]);
      expect(got.filter((id) => forbidden.own.has(id))).toEqual([]);

      // Invariant 9 rides along: a row nobody can be given a reason for is a row
      // that should not have been chosen.
      expect(page.items.filter((i) => !i.reason.trim())).toEqual([]);
    });

    it(`keeps the chronological tabs as private as the ranked one, at seed ${seed}`, async () => {
      const forbidden = await corpus(seed);
      for (const view of ["latest", "following", "top"] as const) {
        const got = (await feedPage({ view }, "reader", FIXED_NOW)).items.map((i) => i.post.id);
        expect(got.filter((id) => forbidden.unpublished.has(id))).toEqual([]);
        expect(got.filter((id) => forbidden.blocked.has(id))).toEqual([]);
        expect(got.filter((id) => forbidden.mutedTag.has(id))).toEqual([]);
        expect(got.filter((id) => forbidden.mutedAuthorOrSeries.has(id))).toEqual([]);
      }
    });

    it(`repeats nothing across a paged session, at seed ${seed}`, async () => {
      await corpus(seed);
      const seen: string[] = [];
      const already = new Set(
        (await all<{ post_id: string }>("SELECT post_id FROM feed_seen")).map((r) => r.post_id),
      );
      for (let page = 0; page < 5; page += 1) {
        const got = await feedPage({ view: "foryou", shown: seen }, "reader", FIXED_NOW);
        for (const item of got.items) {
          expect(seen).not.toContain(item.post.id);
          seen.push(item.post.id);
        }
        // What `moreFeed()` writes between one page and the next.
        for (const id of seen) {
          if (already.has(id)) continue;
          already.add(id);
          await seedFeedSeen("reader", id);
        }
      }
    });
  }
});
