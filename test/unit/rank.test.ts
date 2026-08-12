import { describe, expect, it } from "vitest";
import {
  admissible,
  affinityDecay,
  affinityMatch,
  blankProfile,
  DEFAULT_RANK_CONFIG,
  normalizeDimension,
  normalizeProfile,
  qualityPrior,
  rank,
  recency,
  trust,
  type Candidate,
  type PostStats,
  type ReaderProfile,
} from "@/lib/rank";

/**
 * §3.4's arithmetic, asserted against the constants in the table rather than
 * against the code's own output.
 *
 * Every expected number here is written out as the term it comes from —
 * `0.45 · 1.0` rather than `0.45` — so that a coefficient changed in
 * `lib/rank.ts` fails here with the term that moved, and so that this file
 * stays readable as a statement of the spec. §3.4 permits tuning only with the
 * fixture harness; this is the half of that harness that pins the maths.
 */

const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = 1_700_000_000_000;

/**
 * Ten reads and a finish rate of zero, so the default post scores exactly 0 on
 * quality: §3.5's grace substitutes the platform median below ten reads, and a
 * term isolated in a test must not carry a hidden 0.3.
 */
const MEASURED: PostStats = { reactions: 0, comments: 0, reads: 10, finishes: 0, finishRate: 0 };

function post(over: Partial<Candidate> = {}): Candidate {
  return {
    id: "p1",
    authorId: "a1",
    authorHandle: "ida",
    seriesId: null,
    partNo: null,
    genre: "",
    tags: [],
    visibility: "public",
    publishedAt: NOW,
    pool: "affinity",
    stats: MEASURED,
    ...over,
  };
}

/** A profile whose signal mass is past §3.5's threshold, so `trust` is 1. */
function reader(over: Partial<ReaderProfile> = {}): ReaderProfile {
  return { ...blankProfile("me"), signalMass: 40, ...over };
}

function withAffinity(dim: "tag" | "author" | "series" | "genre", scores: [string, number][]) {
  const base = blankProfile("me").affinity;
  return { ...base, [dim]: new Map(scores) };
}

const only = (c: Candidate[], p: ReaderProfile, at = NOW) => rank(p, c, at);

describe("§3.3 decay — 2^(−age_days / 21)", () => {
  it("is 1 at zero days, a half at 21 and a quarter at 42", () => {
    expect(affinityDecay(0)).toBe(1);
    expect(affinityDecay(21)).toBeCloseTo(0.5, 12);
    expect(affinityDecay(42)).toBeCloseTo(0.25, 12);
    expect(affinityDecay(63)).toBeCloseTo(0.125, 12);
  });

  it("holds three weeks of a reader's taste above half, unlike a day half-life", () => {
    // The argument for 21 days, as arithmetic: after a fortnight's gap between
    // chapters a 24-hour half-life has erased the reader entirely.
    expect(affinityDecay(14)).toBeGreaterThan(0.6);
    expect(affinityDecay(14, 1)).toBeLessThan(0.0001);
  });

  it("gives a future-dated event no more weight than a present one", () => {
    expect(affinityDecay(-30)).toBe(1);
  });

  it("gives an uncomputable age no weight at all", () => {
    expect(affinityDecay(Number.NaN)).toBe(0);
    expect(affinityDecay(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("carries a stored score forward the way the cron does", () => {
    // Why the curve is exponential: decaying twice over 7 and 14 days is the
    // same as decaying once over 21, which is what makes the watermark work.
    expect(affinityDecay(7) * affinityDecay(14)).toBeCloseTo(affinityDecay(21), 12);
  });
});

describe("§3.4 recency — 2^(−age_hours / 72), floored at 0.15", () => {
  it("is 1 at zero hours, a half at 72 and a quarter at 144", () => {
    expect(recency(0)).toBe(1);
    expect(recency(72)).toBeCloseTo(0.5, 12);
    expect(recency(144)).toBeCloseTo(0.25, 12);
  });

  it("floors at 0.15 rather than reaching zero", () => {
    // 2^(−h/72) crosses 0.15 just before eight days; a month-old post is held
    // at the floor so a genuinely well-matched older work can still surface.
    expect(recency(196)).toBeCloseTo(0.15, 2);
    expect(recency(24 * 30)).toBe(0.15);
    expect(recency(Number.POSITIVE_INFINITY)).toBe(0.15);
  });

  it("caps at 1 for a post dated in the future", () => {
    expect(recency(-100)).toBe(1);
  });
});

describe("§3.5 trust — min(1, signal_mass / 40)", () => {
  it("is 0 at no signal, a half at 20 and 1 from 40 up", () => {
    expect(trust(0)).toBe(0);
    expect(trust(20)).toBe(0.5);
    expect(trust(40)).toBe(1);
    expect(trust(400)).toBe(1);
    expect(trust(-5)).toBe(0);
  });
});

describe("§3.4 qualityPrior — 0.6·finish_rate + 0.4·min(1, log10(1+r+2c)/2)", () => {
  it("weights finish rate at 0.6", () => {
    expect(qualityPrior({ ...MEASURED, finishRate: 1 })).toBeCloseTo(0.6, 12);
    expect(qualityPrior({ ...MEASURED, finishRate: 0.5 })).toBeCloseTo(0.3, 12);
  });

  it("saturates engagement at 100 weighted responses", () => {
    expect(qualityPrior({ ...MEASURED, reactions: 9 })).toBeCloseTo(0.4 * 0.5, 12);
    expect(qualityPrior({ ...MEASURED, reactions: 99 })).toBeCloseTo(0.4, 12);
    expect(qualityPrior({ ...MEASURED, reactions: 9_999 })).toBeCloseTo(0.4, 12);
  });

  it("counts a comment as two reactions", () => {
    expect(qualityPrior({ ...MEASURED, comments: 1 })).toBeCloseTo(
      qualityPrior({ ...MEASURED, reactions: 2 }),
      12,
    );
  });

  it("never exceeds 1 and never drops below 0", () => {
    expect(qualityPrior({ reactions: 500, comments: 500, reads: 99, finishes: 99, finishRate: 1 })).toBeCloseTo(1, 12);
    expect(qualityPrior(MEASURED)).toBe(0);
  });

  it("§3.5: lends the platform median to a post with fewer than ten reads", () => {
    const fresh = { reactions: 0, comments: 0, reads: 0, finishes: 0, finishRate: 0 };
    expect(qualityPrior(fresh)).toBeCloseTo(0.6 * 0.5, 12);
    expect(qualityPrior({ ...fresh, reads: 9 })).toBeCloseTo(0.6 * 0.5, 12);
    // Ten reads is where the post's own numbers take over, for better or worse.
    expect(qualityPrior({ ...fresh, reads: 10 })).toBe(0);
    expect(qualityPrior({ ...fresh, reads: 10, finishRate: 1 })).toBeCloseTo(0.6, 12);
  });
});

describe("§3.3 normalization — shape, not volume", () => {
  it("puts every reader's top key at 1.0", () => {
    const light = normalizeDimension(new Map([["slipstream", 3], ["essay", 1.5]]));
    const heavy = normalizeDimension(new Map([["slipstream", 300], ["essay", 150]]));
    expect(light.get("slipstream")).toBe(1);
    expect(heavy.get("slipstream")).toBe(1);
    expect(light.get("essay")).toBe(0.5);
    expect(heavy.get("essay")).toBe(0.5);
  });

  it("lets an explicit dismissal stay negative, clamped at −1", () => {
    const norm = normalizeDimension(new Map([["loved", 12], ["dismissed", -6], ["hated", -600]]));
    expect(norm.get("dismissed")).toBe(-0.5);
    expect(norm.get("hated")).toBe(-1);
  });

  it("normalizes to nothing when no key is positive", () => {
    expect(normalizeDimension(new Map([["dismissed", -6]])).size).toBe(0);
    expect(normalizeDimension(new Map()).size).toBe(0);
  });
});

describe("§3.4 affinityMatch — 0.45 tag / 0.30 author / 0.15 series / 0.10 genre", () => {
  const norm = (p: ReaderProfile) => normalizeProfile(p);

  it("pays each dimension its own coefficient in isolation", () => {
    const tagged = post({ tags: ["slipstream"] });
    expect(
      affinityMatch(tagged, norm(reader({ affinity: withAffinity("tag", [["slipstream", 9]]) }))).total,
    ).toBeCloseTo(0.45, 12);
    expect(
      affinityMatch(post(), norm(reader({ affinity: withAffinity("author", [["a1", 9]]) }))).total,
    ).toBeCloseTo(0.3, 12);
    expect(
      affinityMatch(post({ seriesId: "s1" }), norm(reader({ affinity: withAffinity("series", [["s1", 9]]) }))).total,
    ).toBeCloseTo(0.15, 12);
    expect(
      affinityMatch(post({ genre: "Speculative" }), norm(reader({ affinity: withAffinity("genre", [["Speculative", 9]]) }))).total,
    ).toBeCloseTo(0.1, 12);
  });

  it("reaches exactly 1 when all four dimensions are the reader's favourite", () => {
    const p = reader({
      affinity: {
        tag: new Map([["slipstream", 9]]),
        author: new Map([["a1", 9]]),
        series: new Map([["s1", 9]]),
        genre: new Map([["Speculative", 9]]),
      },
    });
    const match = affinityMatch(
      post({ tags: ["slipstream"], seriesId: "s1", genre: "Speculative" }),
      norm(p),
    );
    expect(match.total).toBeCloseTo(1, 12);
  });

  it("takes the mean over a post's tags, so a second unloved tag halves the term", () => {
    const p = reader({ affinity: withAffinity("tag", [["slipstream", 9]]) });
    expect(affinityMatch(post({ tags: ["slipstream", "sport"] }), norm(p)).total).toBeCloseTo(
      0.45 * 0.5,
      12,
    );
  });

  it("scores a dimension the post has no key in at zero rather than redistributing it", () => {
    const p = reader({ affinity: withAffinity("tag", [["slipstream", 9]]) });
    // No series and no genre: the 0.15 and the 0.10 are simply forfeit.
    expect(affinityMatch(post({ tags: ["slipstream"] }), norm(p)).total).toBeCloseTo(0.45, 12);
  });

  it("lets a dismissed tag subtract", () => {
    const p = reader({ affinity: withAffinity("tag", [["loved", 12], ["dismissed", -6]]) });
    expect(affinityMatch(post({ tags: ["dismissed"] }), norm(p)).total).toBeCloseTo(-0.225, 12);
  });
});

describe("§3.4 S — each term in isolation, at recency 1", () => {
  const score = (c: Candidate, p: ReaderProfile) => only([c], p)[0].score;

  it("pays W_A · affinityMatch", () => {
    const p = reader({ affinity: withAffinity("tag", [["slipstream", 9]]) });
    expect(score(post({ tags: ["slipstream"] }), p)).toBeCloseTo(1.0 * 0.45, 12);
  });

  it("pays W_Q · qualityPrior", () => {
    expect(score(post({ stats: { ...MEASURED, finishRate: 1 } }), reader())).toBeCloseTo(
      0.35 * 0.6,
      12,
    );
  });

  it("pays W_S · serialContinuity, the largest coefficient in the table", () => {
    const p = reader({
      series: new Map([["s1", { lastFinishedPart: 1, reading: null }]]),
    });
    const next = post({ id: "p2", seriesId: "s1", partNo: 2 });
    expect(score(next, p)).toBeCloseTo(1.2, 12);
    // Larger than a perfect affinity match, which is what "a reader mid-book
    // wants the next chapter" has to mean numerically.
    expect(1.2).toBeGreaterThan(DEFAULT_RANK_CONFIG.wAffinity);
  });

  it("pays W_E for a post from the exploration pool and nothing for the others", () => {
    expect(score(post({ pool: "exploration" }), reader())).toBeCloseTo(0.2, 12);
    expect(score(post({ pool: "quality" }), reader())).toBe(0);
    expect(score(post({ pool: "following" }), reader())).toBe(0);
  });

  it("multiplies the whole bracket by recency", () => {
    const p = reader({ affinity: withAffinity("tag", [["slipstream", 9]]) });
    const old = post({ tags: ["slipstream"], publishedAt: NOW - 72 * HOUR });
    expect(score(old, p)).toBeCloseTo(0.45 * 0.5, 12);
  });
});

describe("§3.4 diversityPenalty — 0.15·(same author)² + 0.10·(same top tag)", () => {
  it("charges the second post by an author 0.15 and the third is capped away", () => {
    // Published at the same instant, so recency is 1 for all three and the
    // difference between the rows is the penalty and nothing else.
    const stats = { ...MEASURED, finishRate: 1 };
    const posts = [1, 2, 3].map((n) => post({ id: `p${n}`, stats }));
    const page = only(posts, reader());
    expect(page).toHaveLength(2);
    expect(page[0].terms.diversity).toBe(0);
    expect(page[1].terms.diversity).toBeCloseTo(0.15, 12);
    // W_D multiplies the penalty, so the second row loses 0.30 · 0.15.
    expect(page[0].score - page[1].score).toBeCloseTo(0.3 * 0.15, 12);
  });

  it("charges 0.10 for a second post sharing a top tag with a different author", () => {
    const stats = { ...MEASURED, finishRate: 1 };
    const posts = [1, 2].map((n) =>
      post({ id: `p${n}`, authorId: `a${n}`, tags: ["slipstream"], stats }),
    );
    const page = only(posts, reader());
    expect(page[1].terms.diversity).toBeCloseTo(0.1, 12);
    expect(page[0].score - page[1].score).toBeCloseTo(0.3 * 0.1, 12);
  });

  it("squares the author count, so a third row would cost four times the second", () => {
    const page = only([1, 2, 3].map((n) => post({ id: `p${n}` })), reader());
    // The cap fires before the square can, which is the point of having both.
    expect(page.map((r) => r.post.id)).toEqual(["p1", "p2"]);
    expect(DEFAULT_RANK_CONFIG.diversitySameAuthor * 4).toBeCloseTo(0.6, 12);
  });
});

describe("§3.4 the diversity pass — at most 2 per author, 1 per series", () => {
  it("holds an author to two rows however many they publish", () => {
    const posts = Array.from({ length: 500 }, (_, i) =>
      post({ id: `p${i}`, publishedAt: NOW - i * 1000, stats: { ...MEASURED, finishRate: 1 } }),
    );
    const page = only(posts, reader());
    expect(page).toHaveLength(2);
  });

  it("holds a series to one row even when every part is eligible", () => {
    // Unnumbered parts: the serial gate cannot order them, so the cap is what
    // keeps the page from being one book.
    const posts = [1, 2, 3].map((n) =>
      post({ id: `p${n}`, authorId: `a${n}`, authorHandle: `h${n}`, seriesId: "s1", partNo: null }),
    );
    const page = only(posts, reader());
    expect(page).toHaveLength(1);
    expect(page[0].post.seriesId).toBe("s1");
  });

  it("still caps at trust 0, where the penalty term is multiplied away", () => {
    const posts = [1, 2, 3].map((n) => post({ id: `p${n}`, publishedAt: NOW - n * 1000 }));
    expect(only(posts, blankProfile("me"))).toHaveLength(2);
  });
});

describe("§3.4 the serial rules — invariants 6 and 7", () => {
  const chapters = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      post({ id: `c${i + 1}`, seriesId: "s1", partNo: i + 1, authorId: "a1", authorHandle: "ida" }),
    );

  it("surfaces only part 1 to a reader who has never touched the series", () => {
    const page = only(chapters(6), reader());
    expect(page.map((r) => r.post.id)).toEqual(["c1"]);
    expect(page[0].terms.serial).toBe(0);
  });

  it("surfaces only part n+1 to a reader who finished part n", () => {
    const p = reader({ series: new Map([["s1", { lastFinishedPart: 3, reading: null }]]) });
    const page = only(chapters(6), p);
    expect(page.map((r) => r.post.id)).toEqual(["c4"]);
    expect(page[0].terms.serial).toBe(1);
    expect(page[0].reason).toBe("Next in a series you're reading");
  });

  it("never offers n+2 when n+1 is missing from the candidates", () => {
    const p = reader({ series: new Map([["s1", { lastFinishedPart: 3, reading: null }]]) });
    const withoutFour = chapters(6).filter((c) => c.partNo !== 4);
    expect(only(withoutFour, p)).toEqual([]);
  });

  it("treats a gap as the highest finished part", () => {
    // Finished 1 and 3, skipped 2: the feed offers 4, not an argument about 2.
    const p = reader({ series: new Map([["s1", { lastFinishedPart: 3, reading: null }]]) });
    expect(only(chapters(6), p).map((r) => r.post.id)).toEqual(["c4"]);
  });

  it("surfaces nothing from a series the reader is mid-part in", () => {
    const p = reader({
      series: new Map([
        [
          "s1",
          {
            lastFinishedPart: 2,
            reading: { postId: "c3", partNo: 3, depth: 0.5, dwellMs: 30_000, wordCount: 240 },
          },
        ],
      ]),
    });
    // That sitting is a `partial` by §3.1's table, so it belongs in /library's
    // Continue reading and not in discovery.
    expect(only(chapters(6), p)).toEqual([]);
  });

  it("does not let a glance delete a serial from discovery", () => {
    const p = reader({
      series: new Map([
        [
          "s1",
          {
            lastFinishedPart: null,
            // The bottom of a 4,000-word chapter in a second: §4.5's arbiter
            // calls this a glance, so the reader has still never read a part.
            reading: { postId: "c4", partNo: 4, depth: 1, dwellMs: 1_000, wordCount: 4_000 },
          },
        ],
      ]),
    });
    expect(only(chapters(6), p).map((r) => r.post.id)).toEqual(["c1"]);
  });

  it("keeps a 40-chapter serial from owning the page", () => {
    const p = reader({ series: new Map([["s1", { lastFinishedPart: 10, reading: null }]]) });
    const standalone = post({ id: "solo", authorId: "a2", authorHandle: "kit" });
    const page = only([...chapters(40), standalone], p);
    expect(page.filter((r) => r.post.seriesId === "s1")).toHaveLength(1);
    expect(page.map((r) => r.post.id)).toEqual(["c11", "solo"]);
  });
});

describe("§3.5 cold start — S_final = trust·S + (1 − trust)·S_cold", () => {
  const measured = post({ stats: { ...MEASURED, finishRate: 1 } });

  it("is the personalized score at trust 1", () => {
    expect(only([measured], reader({ signalMass: 40 }))[0].score).toBeCloseTo(0.35 * 0.6, 12);
  });

  it("is the cold score at trust 0", () => {
    // S_cold = 0.5·qualityPrior + 0.5·recency = 0.5·0.6 + 0.5·1
    expect(only([measured], reader({ signalMass: 0 }))[0].score).toBeCloseTo(0.8, 12);
  });

  it("is the midpoint at trust 0.5", () => {
    const at = only([measured], reader({ signalMass: 20 }))[0];
    expect(at.terms.trust).toBe(0.5);
    expect(at.score).toBeCloseTo(0.5 * 0.21 + 0.5 * 0.8, 12);
  });

  it("invariant 8: trust 0 reduces the output exactly to the cold ordering", () => {
    const posts = [
      post({ id: "p1", authorId: "a1", tags: ["slipstream"], publishedAt: NOW - 200 * HOUR, stats: { ...MEASURED, finishRate: 1 } }),
      post({ id: "p2", authorId: "a2", tags: ["slipstream"], publishedAt: NOW - HOUR, stats: { ...MEASURED, finishRate: 0.1 } }),
      post({ id: "p3", authorId: "a3", tags: ["essay"], publishedAt: NOW - 24 * HOUR, stats: { ...MEASURED, finishRate: 0.9 } }),
      post({ id: "p4", authorId: "a4", tags: ["essay"], publishedAt: NOW - 500 * HOUR, stats: { ...MEASURED, finishRate: 0.2 } }),
    ];
    // A profile that would reorder these completely if it were trusted.
    const cold = { ...blankProfile("me"), affinity: withAffinity("tag", [["slipstream", 30]]) };
    const expected = posts
      .map((p) => ({
        id: p.id,
        cold:
          0.5 * qualityPrior(p.stats) + 0.5 * recency((NOW - p.publishedAt) / HOUR),
      }))
      .sort((a, b) => b.cold - a.cold)
      .map((r) => r.id);
    expect(only(posts, cold).map((r) => r.post.id)).toEqual(expected);
    // And the same set, trusted, is a different page.
    expect(only(posts, reader({ affinity: withAffinity("tag", [["slipstream", 30]]) })).map((r) => r.post.id)).not.toEqual(expected);
  });

  it("shows a brand-new reader recent work that people finish, not an empty page", () => {
    const page = only(
      [
        post({ id: "finished", authorId: "a1", stats: { ...MEASURED, reads: 100, finishRate: 0.9 } }),
        post({ id: "abandoned", authorId: "a2", stats: { ...MEASURED, reads: 100, finishRate: 0.1 } }),
      ],
      blankProfile("me"),
    );
    expect(page.map((r) => r.post.id)).toEqual(["finished", "abandoned"]);
  });
});

describe("§3.8 invariant 1 — determinism and tie-breaking", () => {
  const flat = [
    post({ id: "b", authorId: "a1", publishedAt: NOW - 5 * HOUR }),
    post({ id: "a", authorId: "a2", publishedAt: NOW - 5 * HOUR }),
    post({ id: "c", authorId: "a3", publishedAt: NOW - HOUR }),
  ];

  it("breaks a tie on published_at DESC, then post_id ASC", () => {
    // Every term is zero for all three, so the scores are exactly equal and the
    // tie-break is the whole of the ordering.
    const page = only(flat, reader());
    expect(page.map((r) => r.score)).toEqual([0, 0, 0]);
    expect(page.map((r) => r.post.id)).toEqual(["c", "a", "b"]);
  });

  it("gives the same page whatever order the candidates arrive in", () => {
    const shuffled = [flat[2], flat[0], flat[1]];
    expect(only(shuffled, reader()).map((r) => r.post.id)).toEqual(
      only(flat, reader()).map((r) => r.post.id),
    );
  });

  it("gives the same page twice for the same inputs", () => {
    const a = only(flat, reader());
    const b = only(flat, reader());
    expect(a.map((r) => [r.post.id, r.score, r.reason])).toEqual(
      b.map((r) => [r.post.id, r.score, r.reason]),
    );
  });
});

describe("§3.8 invariants 2, 3, 4 and 10 — what may never be ranked", () => {
  const p = reader({
    hardFilters: {
      postIds: new Set(["seen"]),
      authorIds: new Set(["blocked"]),
      tags: new Set(["muted-tag"]),
      seriesIds: new Set(["muted-series"]),
    },
  });

  it("refuses the reader's own post", () => {
    expect(admissible(p, post({ authorId: "me" }))).toBe(false);
    expect(only([post({ authorId: "me" })], p)).toEqual([]);
  });

  it("refuses a draft, an unlisted post and one that was never published", () => {
    const draft = { ...post(), visibility: "draft" } as unknown as Candidate;
    const unlisted = { ...post(), visibility: "unlisted" } as unknown as Candidate;
    const unpublished = { ...post(), publishedAt: null } as unknown as Candidate;
    for (const bad of [draft, unlisted, unpublished]) {
      expect(admissible(p, bad)).toBe(false);
      expect(only([bad], p)).toEqual([]);
    }
  });

  it("refuses a muted tag, a muted series and a blocked author", () => {
    expect(admissible(p, post({ tags: ["ok", "muted-tag"] }))).toBe(false);
    expect(admissible(p, post({ seriesId: "muted-series", partNo: 1 }))).toBe(false);
    expect(admissible(p, post({ authorId: "blocked" }))).toBe(false);
  });

  it("refuses a post already seen this session", () => {
    expect(admissible(p, post({ id: "seen" }))).toBe(false);
  });

  it("shows a post once when two pools both generated it", () => {
    const page = only(
      [post({ id: "p1", pool: "affinity" }), post({ id: "p1", pool: "exploration" })],
      reader(),
    );
    expect(page).toHaveLength(1);
    // Exploration loses the collision, so its bonus is not paid for a post the
    // affinity pool already claimed.
    expect(page[0].terms.exploration).toBe(0);
  });
});

describe("§3.7 why am I seeing this — invariant 9", () => {
  it("names the tag when the tag term is the largest", () => {
    const p = reader({ affinity: withAffinity("tag", [["slipstream", 9], ["essay", 3]]) });
    const row = only([post({ tags: ["essay", "slipstream"] })], p)[0];
    expect(row.reasonKind).toBe("tag");
    expect(row.reason).toBe("Because you finish stories tagged slipstream");
  });

  it("names the writer when the author term is the largest", () => {
    const p = reader({ affinity: withAffinity("author", [["a1", 9]]) });
    const row = only([post({ authorHandle: "ida" })], p)[0];
    expect(row.reason).toBe("Because you keep reading ida");
  });

  it("says the series is the one you are reading when continuity carries it", () => {
    const p = reader({ series: new Map([["s1", { lastFinishedPart: 1, reading: null }]]) });
    const row = only([post({ seriesId: "s1", partNo: 2 })], p)[0];
    expect(row.reason).toBe("Next in a series you're reading");
  });

  it("says a writer is new to the reader for an exploration row", () => {
    const row = only([post({ pool: "exploration" })], reader())[0];
    expect(row.reason).toBe("From a writer you haven't read before");
  });

  it("talks about finishing, not about numbers, when quality carries it", () => {
    const old = post({ publishedAt: NOW - 500 * HOUR, stats: { ...MEASURED, reads: 80, finishRate: 1 } });
    const row = only([old], blankProfile("me"))[0];
    expect(row.reasonKind).toBe("quality");
    expect(row.reason).toBe("Readers who start this one finish it");
  });

  it("refuses to claim a finish rate that is §3.5's borrowed median", () => {
    const brandNew = post({
      publishedAt: NOW - 500 * HOUR,
      stats: { reactions: 0, comments: 0, reads: 2, finishes: 1, finishRate: 0.5 },
    });
    const row = only([brandNew], blankProfile("me"))[0];
    expect(row.reason).toBe("New work, shown before its numbers are in");
  });

  it("falls back to the pool rather than to nothing", () => {
    // A fully trusted profile that matches this post in no dimension at all:
    // every term is zero and there is still a true sentence to say.
    const row = only([post({ pool: "following" })], reader())[0];
    expect(row.score).toBe(0);
    expect(row.reason).toBe("From someone you follow");
  });

  it("gives every row on a mixed page a non-empty reason", () => {
    const p = reader({
      signalMass: 25,
      affinity: withAffinity("tag", [["slipstream", 9]]),
      series: new Map([["s1", { lastFinishedPart: 1, reading: null }]]),
    });
    const page = only(
      [
        post({ id: "p1", authorId: "a1", tags: ["slipstream"] }),
        post({ id: "p2", authorId: "a2", seriesId: "s1", partNo: 2 }),
        post({ id: "p3", authorId: "a3", pool: "exploration" }),
        post({ id: "p4", authorId: "a4", genre: "Memoir", stats: { ...MEASURED, reads: 40, finishRate: 0.8 } }),
        post({ id: "p5", authorId: "a5", publishedAt: NOW - 30 * DAY }),
      ],
      p,
    );
    expect(page).toHaveLength(5);
    for (const row of page) expect(row.reason.length).toBeGreaterThan(0);
  });
});

describe("the page itself", () => {
  it("returns at most one page and takes the size from the config", () => {
    const posts = Array.from({ length: 60 }, (_, i) =>
      post({ id: `p${i}`, authorId: `a${i}`, authorHandle: `h${i}`, publishedAt: NOW - i * HOUR }),
    );
    expect(rank(reader(), posts, NOW)).toHaveLength(DEFAULT_RANK_CONFIG.pageSize);
    expect(rank(reader(), posts, NOW, { pageSize: 5 })).toHaveLength(5);
  });

  it("survives a reader with no tags and a post with no words, tags or series", () => {
    const page = rank(blankProfile("nobody"), [post()], NOW);
    expect(page).toHaveLength(1);
    expect(Number.isFinite(page[0].score)).toBe(true);
  });

  it("returns nothing rather than throwing on an empty candidate set", () => {
    expect(rank(blankProfile("nobody"), [], NOW)).toEqual([]);
  });

  it("hands the caller back the row it passed in, whatever else is on it", () => {
    // The generic is what lets lib/posts.ts carry a PostRow through the ranker
    // without a second lookup by id on the way out.
    const carried = { ...post(), row: { title: "The Weather in Hell" } };
    const page = rank(reader(), [carried], NOW);
    expect(page[0].post.row.title).toBe("The Weather in Hell");
  });
});
