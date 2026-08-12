import { unstable_cache } from "next/cache";
import { all, one } from "./db";
import { excerpt } from "./format";
import {
  FEED_SELECT,
  bookmarkedIds,
  feed,
  tagsForMany,
  type FeedCursor,
  type FeedRow,
} from "./posts";
import { platformFinishRate } from "./post-stats";
import { classify } from "./reading-signal";
import {
  DAY_MS,
  DEFAULT_RANK_CONFIG,
  affinityMatch,
  normalizeProfile,
  rank,
  type AffinityScores,
  type Candidate,
  type Dimension,
  type Pool,
  type QuotaPool,
  type ReaderProfile,
  type Ranked,
  type SeriesProgress,
} from "./rank";
import { notBlocked, postScope } from "./visibility";

/**
 * §3.4's candidate generation: the four pools, the reader they are assembled
 * for, and the one function that turns a request for a page of feed into rows.
 *
 * `lib/rank.ts` is pure and scores whatever it is handed. This is the half that
 * fetches, and the division is exact — nothing here scores and nothing there
 * queries. Between them they answer §3.6's budget: four candidate queries, one
 * affinity fetch, one `reader_profile` row, and scoring in memory over about
 * two hundred rows. **The corpus is never scored.**
 *
 * **The commitment, carried through from `lib/rank.ts` because this is where a
 * feed is actually made of something.** The ranker optimizes for what a reader
 * will finish and be glad they read, and never for time-on-site, session count
 * or return frequency. Nothing in this file selects a candidate for being
 * provocative, none of the four pools is ordered by anything a writer can farm
 * with a title, and the two chronological tabs below are never ranked at all —
 * a reader who asks for chronological gets chronological, always. That is a
 * promise rather than an optimisation, which is why `feedPage()` branches on
 * the tab before it does anything else, and why there is no code path from
 * `Following` or `Latest` into `rank()`.
 *
 * **No correlated subqueries (§3.6).** The pools select through `FEED_SELECT`,
 * which joins `post_stats` instead of counting per row, and the affinity pool's
 * tag match is a derived table joined once rather than an `EXISTS` re-run for
 * every candidate. `lib/posts.ts`'s `POST_SELECT` — two correlated counts — is
 * for a single piece at its own URL and must not be used here.
 */

/* ————— §3.4's table of pools ————— */

/**
 * The quotas and windows, verbatim from §3.4. They are not tuning knobs: §3.4
 * says to change any of this only against the fixture harness.
 *
 *   Following   60  posts by followed authors + followed series, last 30 days
 *   Affinity    80  posts matching the top 12 tags / top 8 authors, last 21 days
 *   Quality     40  highest post_stats.finish_rate with ≥ 10 reads, last 14 days
 *   Exploration 20  recent posts from authors with no affinity row at all,
 *                   finish_rate ≥ the platform median, last 7 days
 *
 * Typed over `QuotaPool` rather than over `Pool`, which is the difference
 * between the four the brief tables and the fifth kind of candidate this file
 * also generates: a serial continuation has no quota and no window by
 * construction, and giving it a row here would be inventing a number §3.4 does
 * not state.
 */
export const POOLS: Readonly<Record<QuotaPool, { readonly quota: number; readonly days: number }>> =
  Object.freeze({
    following: Object.freeze({ quota: 60, days: 30 }),
    affinity: Object.freeze({ quota: 80, days: 21 }),
    quality: Object.freeze({ quota: 40, days: 14 }),
    exploration: Object.freeze({ quota: 20, days: 7 }),
  });

/** §3.4's "top 12 tags / top 8 authors", which seed the affinity pool. */
export const TOP_TAGS = 12;
export const TOP_AUTHORS = 8;

/** §3.6's "top 20 rows per dimension" — the whole of the profile the feed reads. */
export const AFFINITY_FETCH = 20;

/**
 * The exploration pool is the only one with a condition the shared query cannot
 * carry: *this reader has no affinity row for the author*. That is per-reader by
 * definition, so the query fetches a wider recent slice and the condition is
 * applied in memory afterwards. Five times the quota is what makes the filter
 * survivable for a reader who already knows most of the writers publishing this
 * week; it costs one wider index range and never a second query.
 */
const EXPLORATION_OVERFETCH = 5;

/** §4.4's page: twenty rows and a `Load more`, never an infinite scroll. §3.4's
    diversity caps are stated per *page*, so this is also the page they cap. */
export const FEED_PAGE_SIZE = 20;

/** The `top` sort keeps the single wider page it has always drawn — see
    `feedPage()` for why it is the one view without a `Load more`. */
const TOP_PAGE_SIZE = 40;

/* ————— §3.6's cache ————— */

/**
 * The tag the cron invalidates (`/api/cron/affinity` calls `revalidateTag`
 * after it rewrites `post_stats`), so a recount is visible in the pools at once
 * rather than at the end of their window.
 */
export const POST_STATS_TAG = "post-stats";

/**
 * §3.6 asks for `cacheLife('minutes')`, whose revalidate is sixty seconds.
 *
 * **Which mechanism, and why not the directive.** `use cache` exists in Next
 * 15.5 only behind `experimental.useCache`, and this project does not enable it
 * — `next.config.ts` sets `devIndicators` and `outputFileTracingIncludes` and
 * nothing else. Rather than switch an experimental compiler flag on underneath
 * a build nobody asked me to change, the pools go through `unstable_cache`,
 * which is the same incremental cache reached through the stable API: it takes
 * the key parts, it takes `tags`, and `revalidateTag` invalidates it. The
 * shapes line up one for one — `cacheLife('minutes')` → `revalidate: 60`,
 * `cacheTag('post-stats')` → `tags: [POST_STATS_TAG]`, and the key parts below
 * are §3.6's `(pool, tagSet, dayBucket)`. Turning the flag on later is a
 * find-and-replace on this one helper.
 */
const POOL_REVALIDATE_SECONDS = 60;

/**
 * Whether there is a Next incremental cache to reach for.
 *
 * `unstable_cache` throws outside a Next server, and the pools below are called
 * directly by tests and could be called by a script. The uncached path is the
 * same query against the same database, so this only decides whether the answer
 * is remembered — never what the answer is.
 */
function cacheAvailable(): boolean {
  return typeof process !== "undefined" && !!process.env.NEXT_RUNTIME;
}

function shared<A extends unknown[]>(
  name: string,
  query: (...args: A) => Promise<FeedRow[]>,
): (...args: A) => Promise<FeedRow[]> {
  // Wrapped on first use inside a server rather than at module load. The wrap
  // is what reaches into Next's cache machinery, and a module that reached into
  // it merely by being imported would be a module no test could import without
  // standing a whole framework up first.
  let cached: ((...args: A) => Promise<FeedRow[]>) | null = null;
  return (...args: A) => {
    if (!cacheAvailable()) return query(...args);
    cached ??= unstable_cache(query, [name], {
      revalidate: POOL_REVALIDATE_SECONDS,
      tags: [POST_STATS_TAG],
    });
    return cached(...args);
  };
}

/**
 * The window boundaries are bucketed to the day before they reach a query.
 *
 * A pool asked for "the last 21 days" from a millisecond clock has a different
 * cache key on every request and is therefore never cached at all. Bucketing
 * makes the boundary move once a day, which is what lets readers share an
 * entry; the *contents* stay fresh because the entry itself revalidates every
 * minute. The cost is that a window is up to a day wider than its name, which
 * §3.4 leaves open and which never admits a piece an unbucketed window would
 * have excluded on merit.
 */
function windowStart(at: number, days: number): number {
  return (Math.floor(at / DAY_MS) - days) * DAY_MS;
}

/**
 * Every pool starts from the reader-independent half of `lib/visibility.ts`:
 * public, published, and nobody's draft.
 *
 * The other half — this reader's blocks and mutes — is deliberately *not* in
 * these queries, and the reason is the cache. A pool that filtered by the
 * viewer would need the viewer in its key, which would make it one cache entry
 * per reader and defeat the only caching §3.6 asks for. So the per-reader hard
 * filters are applied afterwards, in memory, by `admissible()` inside
 * `rank()` — which is where §3.8's invariants 2, 3 and 10 are actually checked,
 * against the sets `feedReader()` builds from `mutes`, `blocks` and
 * `feed_seen`. Nothing cached is ever reader-specific, and nothing
 * reader-specific is ever cached.
 */
function sharedScope(alias = "p") {
  return postScope(null, { alias });
}

function holes(values: readonly unknown[]): string {
  return values.map(() => "?").join(",");
}

/* ————— the four pools ————— */

/**
 * §3.4's Following pool: everything published in the last thirty days by an
 * author or a series this reader asked to be told about.
 *
 * The two lists are OR-ed because they are one question — "the writers I
 * follow, or the serials I follow" — and a reader who follows neither has an
 * empty pool rather than an unbounded one.
 */
export async function followingPool(
  authorIds: readonly string[],
  seriesIds: readonly string[],
  since: number,
  limit = POOLS.following.quota,
): Promise<FeedRow[]> {
  if (!authorIds.length && !seriesIds.length) return [];
  const scope = sharedScope();
  const arms: string[] = [];
  const params: unknown[] = [...scope.params, since];
  if (authorIds.length) {
    arms.push(`p.author_id IN (${holes(authorIds)})`);
    params.push(...authorIds);
  }
  if (seriesIds.length) {
    arms.push(`p.series_id IN (${holes(seriesIds)})`);
    params.push(...seriesIds);
  }
  return all<FeedRow>(
    `${FEED_SELECT}
      WHERE ${scope.sql} AND p.published_at >= ? AND (${arms.join(" OR ")})
      ORDER BY p.published_at DESC, p.id ASC
      LIMIT ?`,
    ...params,
    limit,
  );
}

/**
 * §3.4's Affinity pool: the last twenty-one days of anything carrying one of
 * this reader's top twelve tags or written by one of their top eight authors.
 *
 * The tag arm is a derived table — one `SELECT DISTINCT post_id FROM post_tags
 * WHERE tag IN (…)`, evaluated once for the statement and joined — rather than
 * the `EXISTS (…)` the same condition is usually written as. §3.6 forbids a
 * correlated subquery in a candidate query, and an `EXISTS` here is exactly
 * that: re-executed per candidate row, eighty times over.
 */
export async function affinityPool(
  tags: readonly string[],
  authorIds: readonly string[],
  since: number,
  limit = POOLS.affinity.quota,
): Promise<FeedRow[]> {
  if (!tags.length && !authorIds.length) return [];
  const scope = sharedScope();
  const arms: string[] = [];
  const params: unknown[] = [];
  let join = "";
  if (tags.length) {
    join = `LEFT JOIN (SELECT DISTINCT post_id FROM post_tags WHERE tag IN (${holes(tags)})) mt
              ON mt.post_id = p.id`;
    params.push(...tags);
    arms.push("mt.post_id IS NOT NULL");
  }
  params.push(...scope.params, since);
  if (authorIds.length) {
    arms.push(`p.author_id IN (${holes(authorIds)})`);
    params.push(...authorIds);
  }
  return all<FeedRow>(
    `${FEED_SELECT} ${join}
      WHERE ${scope.sql} AND p.published_at >= ? AND (${arms.join(" OR ")})
      ORDER BY p.published_at DESC, p.id ASC
      LIMIT ?`,
    ...params,
    limit,
  );
}

/**
 * §3.4's Quality pool: the last fourteen days, highest finish rate first, over
 * the pieces that have enough readers for a finish rate to mean anything.
 *
 * The floor is `DEFAULT_RANK_CONFIG.graceReads`, imported rather than written
 * as 10, because it is the same boundary §3.5 draws in `qualityPrior()`: below
 * it a piece is scored on the platform median and its own rate is not evidence,
 * so admitting it *for* that rate would be admitting it for a number nobody
 * measured.
 */
export async function qualityPool(
  since: number,
  minReads = DEFAULT_RANK_CONFIG.graceReads,
  limit = POOLS.quality.quota,
): Promise<FeedRow[]> {
  const scope = sharedScope();
  return all<FeedRow>(
    `${FEED_SELECT}
      WHERE ${scope.sql} AND p.published_at >= ? AND COALESCE(ps.reads, 0) >= ?
      ORDER BY ps.finish_rate DESC, p.published_at DESC, p.id ASC
      LIMIT ?`,
    ...scope.params,
    since,
    minReads,
    limit,
  );
}

/**
 * §3.4's Exploration pool: the last seven days, at or above the platform median
 * finish rate.
 *
 * A piece still inside §3.5's grace is admitted rather than excluded, and that
 * is the whole point of the pool. `finish_rate` is 0 until ten people have read
 * a piece, so a median test on the stored column alone would keep out precisely
 * the writers this pool exists to introduce — a first piece by someone nobody
 * has read is not a piece people abandon, it is a piece with no measurement. So
 * the condition is the same two-part rule the scorer applies: under the grace it
 * passes, over the grace it must beat the median.
 *
 * The "author the reader has no affinity row for" half is applied by the caller,
 * in memory — see `EXPLORATION_OVERFETCH`.
 */
export async function explorationPool(
  since: number,
  medianFinishRate: number,
  graceReads = DEFAULT_RANK_CONFIG.graceReads,
  limit = POOLS.exploration.quota * EXPLORATION_OVERFETCH,
): Promise<FeedRow[]> {
  const scope = sharedScope();
  return all<FeedRow>(
    `${FEED_SELECT}
      WHERE ${scope.sql} AND p.published_at >= ?
        AND (COALESCE(ps.reads, 0) < ? OR COALESCE(ps.finish_rate, 0) >= ?)
      ORDER BY p.published_at DESC, p.id ASC
      LIMIT ?`,
    ...scope.params,
    since,
    graceReads,
    medianFinishRate,
    limit,
  );
}

const cachedFollowing = shared("following", followingPool);
const cachedAffinity = shared("affinity", affinityPool);
const cachedQuality = shared("quality", qualityPool);
const cachedExploration = shared("exploration", explorationPool);

/* ————— the reader the pools are assembled for ————— */

/**
 * Everything about one reader that ranking needs, in the fetches §3.6 budgets
 * for: the `reader_profile` row, the top affinity rows per dimension, the
 * serials they are in the middle of, and the three hard filters.
 *
 * `knownAuthors` is separate from the affinity map on purpose. The map is the
 * top twenty rows per dimension — enough to normalize and to score — while the
 * exploration pool needs the *complement* of every author the reader has any
 * row for, and a top-twenty answer to that question would call a writer
 * unexplored because the reader has only read them twice.
 */
export type FeedReader = {
  profile: ReaderProfile;
  follows: { authorIds: string[]; seriesIds: string[] };
  knownAuthors: ReadonlySet<string>;
  /** The next part of each serial this reader is mid-way through, which no
      window can be relied on to contain — see `continuationRows()`. */
  continuations: FeedRow[];
};

/** Who this reader follows, by person and by work. Both arms of §3.4's
    Following pool, and §3.7's Following tab, read this. */
export async function followSets(
  userId: string,
): Promise<{ authorIds: string[]; seriesIds: string[] }> {
  const [authors, series] = await Promise.all([
    all<{ followee_id: string }>("SELECT followee_id FROM follows WHERE follower_id = ?", userId),
    all<{ series_id: string }>("SELECT series_id FROM series_follows WHERE user_id = ?", userId),
  ]);
  return {
    authorIds: authors.map((r) => r.followee_id),
    seriesIds: series.map((r) => r.series_id),
  };
}

/**
 * The reader's own serials, as §3.4's rules need them: the highest part they
 * have finished, and the unfinished part they are actually inside.
 *
 * unscoped: this is one reader's memory of their own reading, not a listing
 * shown to anyone. Scoping it would be actively wrong — a muted or blocked
 * author's series would drop out of the map, and the gate would then cheerfully
 * offer part 1 of a serial the reader is nine chapters into. What may be
 * *shown* is decided over in `rank()`, against the hard filters below.
 *
 * The unfinished sitting is carried as the sample rather than as a boolean so
 * that `classify()` — §4.5's arbiter — decides whether it counted. A
 * two-second scroll-past of chapter four must not delete a whole serial from
 * discovery, and it does not: a `glance` leaves the series exactly as it was.
 */
async function seriesProgress(userId: string): Promise<Map<string, SeriesProgress>> {
  const rows = await all<{
    post_id: string;
    series_id: string;
    part_no: number | null;
    depth: number;
    dwell_ms: number;
    word_count: number;
    finished: number;
    updated_at: number;
  }>(
    `SELECT rp.post_id, p.series_id, p.part_no, rp.depth, rp.dwell_ms,
            p.word_count, rp.finished, rp.updated_at
       FROM reading_progress rp JOIN posts p ON p.id = rp.post_id
      WHERE rp.user_id = ? AND p.series_id IS NOT NULL
      ORDER BY rp.updated_at ASC, p.part_no ASC, rp.post_id ASC`,
    userId,
  );
  const out = new Map<string, SeriesProgress>();
  for (const row of rows) {
    const held = out.get(row.series_id) ?? { lastFinishedPart: null, reading: null };
    if (row.finished) {
      if (row.part_no !== null && (held.lastFinishedPart === null || row.part_no > held.lastFinishedPart)) {
        held.lastFinishedPart = row.part_no;
      }
    } else {
      // The most recently touched sitting that §4.5 counts — not simply the
      // last row to arrive. Two things make that distinction matter. The order
      // above is total (`updated_at` alone is not: one reader can leave two
      // sittings in the same millisecond, and invariant 1 owes two readers with
      // identical ledgers the same page rather than whichever order SQLite
      // walked). And a two-second scroll-past of a later chapter must not
      // overwrite the chapter the reader is actually inside, so a `glance`
      // yields to an engaged sitting already held.
      const sample = {
        postId: row.post_id,
        depth: row.depth,
        dwellMs: row.dwell_ms,
        wordCount: row.word_count,
        partNo: row.part_no,
      };
      const heldEngaged = held.reading !== null && classify(held.reading) !== "glance";
      if (!heldEngaged || classify(sample) !== "glance") held.reading = sample;
    }
    out.set(row.series_id, held);
  }
  return out;
}

/**
 * The next part of every serial this reader has finished a part of: §3.4's
 * `serialContinuity`, resolved against the corpus rather than against a window.
 *
 * This is a fifth source of candidates and it is deliberately not a pool. Every
 * pool in §3.4's table has a window of 30 days or less, and the chapter after
 * the one a reader finished last night can be a year old — a serial that
 * publishes weekly puts chapter 11 thirty weeks behind chapter 40, and being
 * behind on a long book is the ordinary condition of a serial reader. Invariant
 * 6 promises the reader part *n+1* on the strength of their own ledger, and a
 * promise the publishing calendar can void is not that promise. So the one part
 * each series owes this reader is fetched by id.
 *
 * Two things it must not do, both of which the fixtures probe:
 *
 *   · It must not step over a hole in the *numbering*, but it must step over a
 *     hole in the *listing*. `part_no` is spent at publication and never
 *     rewritten, so a deleted, drafted or unlisted chapter leaves a published
 *     run like 1, 3, 4 — and `frontier + 1` then names nothing forever. This is
 *     `seriesNeighbours()`'s question asked in bulk, and it answers it the same
 *     way: the lowest publicly listed part above the frontier.
 *   · It must not be narrowed by this reader's mutes or blocks. It composes the
 *     shared scope only, so what comes back is what the *corpus* says is next;
 *     `admissible()` then refuses it if this reader may not have it. That order
 *     is what makes a muted part *n+1* empty the series rather than promote
 *     *n+2* — §2.5's mute removes a piece, it does not hand over a different
 *     one from further into the book.
 *
 * One statement, and only for a reader who has finished something. The inner
 * `ROW_NUMBER` runs once over an id range rather than per candidate row, so
 * §3.6's ban on correlated subqueries in a candidate query holds.
 */
async function continuationRows(series: ReadonlyMap<string, SeriesProgress>): Promise<FeedRow[]> {
  const arms: string[] = [];
  const params: unknown[] = [];
  for (const [seriesId, progress] of series) {
    if (progress.lastFinishedPart === null) continue;
    arms.push("(n.series_id = ? AND n.part_no > ?)");
    params.push(seriesId, progress.lastFinishedPart);
  }
  if (!arms.length) return [];
  const scope = sharedScope();
  const inner = sharedScope("n");
  return all<FeedRow>(
    `${FEED_SELECT}
      WHERE ${scope.sql} AND p.id IN (
        SELECT id FROM (
          SELECT n.id,
                 ROW_NUMBER() OVER (PARTITION BY n.series_id ORDER BY n.part_no ASC) AS rn
            FROM posts n
           WHERE ${inner.sql} AND n.part_no IS NOT NULL AND (${arms.join(" OR ")})
        ) WHERE rn = 1
      )`,
    ...scope.params,
    ...inner.params,
    ...params,
  );
}

/**
 * §3.4's "drop anything in mutes, blocks, feed_seen", as the sets `rank()`
 * re-checks every candidate against.
 *
 * Blocks are read in both directions and land in the same set as muted authors,
 * because their effect on a candidate is identical. Their difference is real and
 * lives in `lib/visibility.ts`, where a block also empties a profile page and a
 * mute never does.
 *
 * `feed_seen` is read with its own horizon rather than trusting the sweep: the
 * cron prunes it at 24 hours, and a deployment whose cron has not run must not
 * hand a reader a feed narrowed by last week.
 */
async function hardFilters(userId: string, at: number): Promise<ReaderProfile["hardFilters"]> {
  const [mutes, blocks, seen] = await Promise.all([
    all<{ kind: string; value: string }>("SELECT kind, value FROM mutes WHERE user_id = ?", userId),
    all<{ blocker_id: string; blocked_id: string }>(
      "SELECT blocker_id, blocked_id FROM blocks WHERE blocker_id = ? OR blocked_id = ?",
      userId,
      userId,
    ),
    all<{ post_id: string }>(
      "SELECT post_id FROM feed_seen WHERE user_id = ? AND seen_at >= ?",
      userId,
      at - DAY_MS,
    ),
  ]);
  const authorIds = new Set<string>();
  const tags = new Set<string>();
  const seriesIds = new Set<string>();
  for (const m of mutes) {
    if (m.kind === "author") authorIds.add(m.value);
    else if (m.kind === "tag") tags.add(m.value);
    else if (m.kind === "series") seriesIds.add(m.value);
  }
  for (const b of blocks) authorIds.add(b.blocker_id === userId ? b.blocked_id : b.blocker_id);
  return { postIds: new Set(seen.map((r) => r.post_id)), authorIds, tags, seriesIds };
}

/**
 * The profile row, the affinity rows, the serials and the filters, in the
 * handful of statements §3.6 allows a feed render.
 *
 * The affinity fetch is one query rather than four: a window function partitions
 * by dimension and takes the top twenty of each, which the `affinity_lookup`
 * index (user, dimension, score DESC) serves as a partial scan. A reader with no
 * `reader_profile` row is not an error — it is §3.5's cold start, `trust = 0` —
 * so every scalar falls back to zero rather than to a thrown exception.
 *
 * The continuation fetch is the one statement that cannot join the others: it
 * asks what comes after each frontier, and the frontiers are what
 * `seriesProgress()` has just worked out. It is skipped entirely for a reader
 * who has finished no part of any series, which is every reader of a feed with
 * no serials in it.
 */
export async function feedReader(userId: string, at: number): Promise<FeedReader> {
  const [scalars, rows, authorKeys, series, filters, follows] = await Promise.all([
    one<{ median_words: number; reads_30d: number; finish_rate: number; signal_mass: number }>(
      "SELECT median_words, reads_30d, finish_rate, signal_mass FROM reader_profile WHERE user_id = ?",
      userId,
    ),
    all<{ dimension: string; key: string; score: number }>(
      `SELECT dimension, key, score FROM (
         SELECT dimension, key, score,
                ROW_NUMBER() OVER (PARTITION BY dimension ORDER BY score DESC, key ASC) AS rn
           FROM affinity WHERE user_id = ?
       ) WHERE rn <= ?
       ORDER BY dimension, rn`,
      userId,
      AFFINITY_FETCH,
    ),
    all<{ key: string }>(
      "SELECT key FROM affinity WHERE user_id = ? AND dimension = 'author'",
      userId,
    ),
    seriesProgress(userId),
    hardFilters(userId, at),
    followSets(userId),
  ]);

  const affinity: Record<Dimension, Map<string, number>> = {
    tag: new Map(),
    author: new Map(),
    series: new Map(),
    genre: new Map(),
  };
  for (const row of rows) {
    const dim = affinity[row.dimension as Dimension];
    // A dimension this build has never heard of is carried in the table and
    // ignored here rather than crashing a page: lib/affinity.ts keeps a stored
    // row it cannot name, and so does this.
    if (dim) dim.set(row.key, row.score);
  }

  // The corpus's answer to "what comes after the frontier", written onto the
  // progress the gate reads. `null` here is a claim rather than an absence: it
  // says this reader is caught up, which is why the gate can tell it apart from
  // a profile nobody resolved.
  const continuations = await continuationRows(series);
  const nextBySeries = new Map<string, FeedRow>();
  for (const row of continuations) if (row.series_id) nextBySeries.set(row.series_id, row);
  for (const [seriesId, progress] of series) {
    if (progress.lastFinishedPart === null) continue;
    progress.nextPart = nextBySeries.get(seriesId)?.part_no ?? null;
  }

  return {
    profile: {
      userId,
      affinity,
      signalMass: scalars?.signal_mass ?? 0,
      medianWords: scalars?.median_words ?? 0,
      reads30d: scalars?.reads_30d ?? 0,
      finishRate: scalars?.finish_rate ?? 0,
      series,
      hardFilters: filters,
    },
    follows,
    knownAuthors: new Set(authorKeys.map((r) => r.key)),
    continuations,
  };
}

/** The strongest keys in a dimension, highest first, ties by key so that two
    runs agree. Only positive ones: a tag the reader has dismissed into the
    negative is not a tag to go looking for more of. */
function topKeys(scores: AffinityScores, limit: number): string[] {
  return [...scores]
    .filter(([, score]) => Number.isFinite(score) && score > 0)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, limit)
    .map(([key]) => key);
}

/* ————— candidates ————— */

/**
 * A candidate carrying the row it came from, so the caller gets a renderable
 * piece back out of `rank()` rather than an id to look up again. `rank()` is
 * generic over exactly this.
 */
export type FeedCandidate = Candidate & { row: FeedRow };

function toCandidate(row: FeedRow, pool: Pool, tags: string[]): FeedCandidate | null {
  // §3.8's invariant 4 at the seam where it can be answered: the ranker's types
  // narrow `visibility` to the literal "public" and `publishedAt` to a number,
  // and this is the one cast that decides both. A row that fails either is
  // dropped rather than coerced.
  if (row.visibility !== "public" || row.published_at === null) return null;
  return {
    id: row.id,
    authorId: row.author_id,
    authorHandle: row.handle,
    seriesId: row.series_id,
    partNo: row.part_no,
    genre: row.genre,
    tags,
    visibility: "public",
    publishedAt: row.published_at,
    pool,
    stats: {
      reactions: row.stat_reactions ?? 0,
      comments: row.stat_comments ?? 0,
      reads: row.stat_reads ?? 0,
      finishes: row.stat_finishes ?? 0,
      finishRate: row.stat_finish_rate ?? 0,
    },
    row,
  };
}

/**
 * §3.4's four pools and the reader's serial continuations, generated together
 * and handed to the ranker as one set of about two hundred rows.
 *
 * The pools overlap by design — a followed author whose tags the reader also
 * loves is in two of them — and `rank()` keeps one row per id, preferring the
 * pool with the strongest claim on it. Nothing is deduplicated here, because
 * which pool wins is a scoring question and this file does not score.
 *
 * `medianFinishRate` is optional so that a caller who has already measured the
 * corpus does not measure it twice; without it the median is fetched here, as
 * it always was, because the exploration pool's admission test cannot be asked
 * without it.
 */
export async function candidatesFor(
  reader: FeedReader,
  at: number,
  medianFinishRate?: number,
): Promise<FeedCandidate[]> {
  const { profile, follows, knownAuthors } = reader;
  const median = medianFinishRate ?? (await platformFinishRate());

  const [following, affinity, quality, exploring] = await Promise.all([
    cachedFollowing(
      follows.authorIds,
      follows.seriesIds,
      windowStart(at, POOLS.following.days),
      POOLS.following.quota,
    ),
    cachedAffinity(
      topKeys(profile.affinity.tag, TOP_TAGS),
      topKeys(profile.affinity.author, TOP_AUTHORS),
      windowStart(at, POOLS.affinity.days),
      POOLS.affinity.quota,
    ),
    cachedQuality(
      windowStart(at, POOLS.quality.days),
      DEFAULT_RANK_CONFIG.graceReads,
      POOLS.quality.quota,
    ),
    cachedExploration(
      windowStart(at, POOLS.exploration.days),
      median,
      DEFAULT_RANK_CONFIG.graceReads,
      POOLS.exploration.quota * EXPLORATION_OVERFETCH,
    ),
  ]);

  // The half of §3.4's exploration rule that is about this reader rather than
  // about the corpus. It is applied before the quota so that the pool really
  // does contribute its twenty *unknown* writers rather than twenty rows of
  // which three are new.
  const unexplored = exploring
    .filter((row) => !knownAuthors.has(row.author_id))
    .slice(0, POOLS.exploration.quota);

  const groups: [Pool, FeedRow[]][] = [
    // First, matching `POOL_ORDER`: a chapter that is both the next part and a
    // followed author's newest piece is a continuation before it is anything
    // else, and that is the claim the "why" line should be able to fall back on.
    ["continuity", reader.continuations],
    ["following", following],
    ["affinity", affinity],
    ["quality", quality],
    ["exploration", unexplored],
  ];

  const ids = new Set<string>();
  for (const [, rows] of groups) for (const row of rows) ids.add(row.id);
  const tagMap = await tagsForMany([...ids]);

  const out: FeedCandidate[] = [];
  for (const [pool, rows] of groups) {
    for (const row of rows) {
      const candidate = toCandidate(row, pool, tagMap.get(row.id) ?? []);
      if (candidate) out.push(candidate);
    }
  }
  return out;
}

/**
 * §3.4 and §3.5 end to end for one reader: generate, then rank.
 *
 * `exclude` is what the reader has already been handed in this session but the
 * ledger may not know about yet — the ids the `Load more` control sends back
 * with its request. It is merged into the same hard-filter set as `feed_seen`
 * rather than filtered afterwards, so a suppressed row cannot occupy a slot in
 * the page it was suppressed from.
 *
 * The platform median is measured once here and spent twice, because it has to
 * be the same number in both places it is used. §3.5's grace says a piece under
 * ten reads is scored on the median the platform actually measures, not on the
 * neutral 0.5 `RankConfig` stands in with when nobody supplies one — and a
 * feed that admitted a new writer to the exploration pool on the real median
 * and then scored them on 0.5 would be withdrawing the grace at the moment it
 * mattered. `rank()` is pure and cannot go and look the number up, so this is
 * the caller doing what its config comment asks.
 */
export async function rankedFeed(
  reader: FeedReader,
  at: number,
  exclude: readonly string[] = [],
  pageSize = FEED_PAGE_SIZE,
): Promise<Ranked<FeedCandidate>[]> {
  const profile: ReaderProfile = exclude.length
    ? {
        ...reader.profile,
        hardFilters: {
          ...reader.profile.hardFilters,
          postIds: new Set([...reader.profile.hardFilters.postIds, ...exclude]),
        },
      }
    : reader.profile;
  const median = await platformFinishRate();
  const candidates = await candidatesFor({ ...reader, profile }, at, median);
  return rank(profile, candidates, at, { pageSize, platformFinishRate: median });
}

/* ————— a page of any tab ————— */

/** §3.7's three tabs, plus the reaction sort that predates them. */
export type FeedView = "foryou" | "following" | "latest" | "top";

const FEED_VIEWS: readonly FeedView[] = ["foryou", "following", "latest", "top"];

/** The page and the `Load more` action both take this string from a URL or a
    request body, so both ask the same question about it here. */
export function isFeedView(value: unknown): value is FeedView {
  return typeof value === "string" && (FEED_VIEWS as readonly string[]).includes(value);
}

export type FeedQuery = {
  view: FeedView;
  genre?: string;
  tag?: string;
  length?: "any" | "short" | "long";
  /** Where a chronological page resumes. */
  cursor?: FeedCursor | null;
  /** What a ranked page has already shown. */
  shown?: readonly string[];
};

/**
 * One row as every feed surface draws it: the piece, its tags, whether this
 * reader has saved it, and — on a ranked tab only — §3.7's "why am I seeing
 * this" line.
 *
 * `post.body` is replaced by its own excerpt on the way out. The row is handed
 * to a Client Component so that `Load more` can append to it, and shipping
 * twenty complete manuscripts to a browser to render twenty two-line summaries
 * is the kind of thing that is invisible until it is somebody's data plan.
 */
export type FeedItem = {
  post: FeedRow;
  tags: string[];
  bookmarked: boolean;
  /** Empty on a chronological tab, which is never ranked and owes no reason. */
  reason: string;
  /**
   * The tag this row is about *for this reader* — their strongest affinity
   * among its tags, which is the tag the reason line names and the one §3.7's
   * "mute this tag" control should therefore point at. Null when the piece
   * carries no tags, and on chronological tabs, where no reader's affinity has
   * been consulted about anything.
   */
  topTag: string | null;
};

export type FeedPage = {
  items: FeedItem[];
  /** For chronological tabs: where the next page resumes. */
  cursor: FeedCursor | null;
  /** Whether asking for more is worth the round trip. */
  more: boolean;
};

const EMPTY_PAGE: FeedPage = { items: [], cursor: null, more: false };

/**
 * The one place that decides what a page of feed contains, for the first page
 * the server renders and for every `Load more` after it. They call this with
 * the same query and differ only in the cursor, which is what keeps a feed from
 * disagreeing with its own continuation.
 *
 * **`Following` and `Latest` are never ranked.** The branch is the first thing
 * in the function and there is no path from either of them into `rank()`. A
 * reader who asks for chronological gets chronological — §3.7 states it as a
 * promise, and this is where the promise is kept.
 */
export async function feedPage(
  query: FeedQuery,
  viewerId: string | null,
  at: number,
): Promise<FeedPage> {
  if (query.view === "foryou") {
    // The ranked tab needs a reader to rank for. A signed-out visitor has no
    // profile, no follows and no mutes, so there is nothing to personalize and
    // the page says so rather than dressing the cold blend up as "for you".
    if (!viewerId) return EMPTY_PAGE;
    const reader = await feedReader(viewerId, at);
    const ranked = await rankedFeed(reader, at, query.shown ?? [], FEED_PAGE_SIZE);
    const saved = await bookmarkedIds(
      viewerId,
      ranked.map((r) => r.post.id),
    );
    // The same normalization the scoring just used, asked one more question:
    // which of this piece's tags is the one this reader is here for.
    const norm = normalizeProfile(reader.profile);
    return {
      items: ranked.map((r) => ({
        post: trim(r.post.row),
        tags: [...r.post.tags],
        bookmarked: saved.has(r.post.id),
        reason: r.reason,
        topTag: affinityMatch(r.post, norm).topTag,
      })),
      cursor: null,
      more: ranked.length === FEED_PAGE_SIZE,
    };
  }

  let authorIds: string[] | null = null;
  let seriesIds: string[] | null = null;
  if (query.view === "following") {
    // A signed-out visitor follows nobody, and `feed()` reads two empty lists as
    // "asking about nobody" rather than "asking about everybody".
    const follows = viewerId ? await followSets(viewerId) : { authorIds: [], seriesIds: [] };
    authorIds = follows.authorIds;
    seriesIds = follows.seriesIds;
  }

  // The reaction sort keeps the single wider page it has always drawn. A keyset
  // cursor is defined by the order it walks, and this order is not
  // `published_at`, so paging it from one would skip rows and repeat others as
  // the counts move underneath it.
  const limit = query.view === "top" ? TOP_PAGE_SIZE : FEED_PAGE_SIZE;
  const rows = await feed({
    sort: query.view === "top" ? "top" : "latest",
    genre: query.genre,
    tag: query.tag,
    length: query.length ?? "any",
    authorIds,
    seriesIds,
    before: query.cursor ?? null,
    limit,
    viewerId,
  });

  const ids = rows.map((r) => r.id);
  const [tagMap, saved] = await Promise.all([tagsForMany(ids), bookmarkedIds(viewerId, ids)]);
  const last = rows[rows.length - 1];
  return {
    items: rows.map((row) => ({
      post: trim(row),
      tags: tagMap.get(row.id) ?? [],
      bookmarked: saved.has(row.id),
      reason: "",
      topTag: null,
    })),
    cursor: last?.published_at != null ? { publishedAt: last.published_at, id: last.id } : null,
    more: query.view !== "top" && rows.length === limit,
  };
}

function trim(row: FeedRow): FeedRow {
  return { ...row, body: excerpt(row.body) };
}

/* ————— §3.7's mirror ————— */

export type ReaderTaste = {
  tags: { key: string; score: number }[];
  authors: { id: string; handle: string; score: number }[];
  /** §3.5's `trust` numerator, so `/account` can say how much of the feed this
      profile is currently deciding. */
  signalMass: number;
  computedAt: number;
};

/**
 * The profile, shown back to the person it is about (§3.7).
 *
 * Normalized to the reader's own top key, exactly as §3.3 normalizes it for
 * scoring, because the raw decayed weights are an artefact of how much someone
 * reads and would invite a reader to compare a number that means nothing across
 * two accounts. What this page owes them is the shape of what it thinks they
 * like, in the same terms the ranker uses.
 *
 * Only positive rows: a key the reader has driven negative with §3.7's own
 * "show me less" control is a thing the feed avoids, not a taste to report back
 * as one.
 *
 * The author half of this is a list of *people*, so it composes `notBlocked()`
 * against the column that names them — §2.5's block is symmetric in effect, and
 * `/account` is a surface like any other. The block is applied here rather than
 * in `recomputeReader()`, whose `unscoped:` annotation is right that a stored
 * affinity row is arithmetic over the reader's own acts: the row is not the
 * defect, showing it is, and a block filed after the last sweep has to take
 * effect on the next page load rather than on the next recompute. It is applied
 * in the WHERE rather than after the fetch because `scale()` below reads the
 * top score off the first row of each dimension — a blocked author dropped
 * downstream would still set the denominator, and the bar width would leak the
 * existence of the row it was meant to hide.
 */
export async function readerTaste(userId: string, limit = 8): Promise<ReaderTaste> {
  // `affinity.key` is polymorphic — a user id for an author row, a bare tag
  // string for a tag row — so the block clause is guarded to the dimension it
  // can speak about. Unguarded it would compare tag text against `blocked_id`
  // and silently drop a tag that happened to read like an id.
  const blocks = notBlocked(userId, "a.key");
  const [profile, rows] = await Promise.all([
    one<{ signal_mass: number; computed_at: number }>(
      "SELECT signal_mass, computed_at FROM reader_profile WHERE user_id = ?",
      userId,
    ),
    all<{ dimension: string; key: string; score: number; handle: string | null }>(
      `SELECT a.dimension, a.key, a.score, u.handle
         FROM affinity a
         LEFT JOIN users u ON a.dimension = 'author' AND u.id = a.key
        WHERE a.user_id = ? AND a.dimension IN ('tag', 'author') AND a.score > 0
          AND (a.dimension != 'author' OR (${blocks.sql}))
        ORDER BY a.dimension, a.score DESC, a.key ASC`,
      userId,
      ...blocks.params,
    ),
  ]);

  const scale = (dimension: string) => {
    const top = rows.find((r) => r.dimension === dimension)?.score ?? 0;
    return top > 0 ? top : 1;
  };
  const tagScale = scale("tag");
  const authorScale = scale("author");

  return {
    tags: rows
      .filter((r) => r.dimension === "tag")
      .slice(0, limit)
      .map((r) => ({ key: r.key, score: r.score / tagScale })),
    authors: rows
      .filter((r) => r.dimension === "author" && r.handle)
      .slice(0, limit)
      .map((r) => ({ id: r.key, handle: r.handle as string, score: r.score / authorScale })),
    signalMass: profile?.signal_mass ?? 0,
    computedAt: profile?.computed_at ?? 0,
  };
}
