import type { InStatement } from "@libsql/client";
import { all, chunks, db, one, run } from "./db";
import { DAY_MS, HOUR_MS, affinityDecay } from "./rank";

/**
 * §3.3's profile: §3.1's ledger of acts turned into decayed weight per
 * dimension, plus the four scalars `reader_profile` holds.
 *
 *     score(u, dim, key) = Σ w(act) · 2^(−age_days / 21)
 *
 * The curve is `affinityDecay()` from lib/rank.ts and is imported rather than
 * restated, because a second copy of that line is a second half-life that will
 * drift from the one the ranker scores against.
 *
 * **What this file does not do.** It does not decide what a read is: the ledger
 * row already carries `classify()`'s verdict from the moment it was written
 * (§4.5), so the weight table below is a lookup on `reading_events.kind` and
 * never a second classification. It does not apply mutes or blocks either.
 * Those are hard filters at ranking time (§3.1) — a mute is a statement about a
 * feed, not a retraction of the afternoon a reader spent inside a story — and
 * `recordReading` already refuses to write a ledger row across a block, so the
 * asymmetry stays in lib/visibility.ts where it belongs.
 *
 * **Affinity is a decayed record of what a reader did, not a snapshot of what
 * they currently hold.** Unfollowing an author or removing a reaction does not
 * subtract the weight it once earned; it stops adding more, and the 21-day
 * half-life retires the rest within a month. This is forced — a deleted row
 * leaves no tombstone to subtract against — but it is also right: the reader
 * did follow that writer for a season, and that season is the thing being
 * measured. The controls that erase rather than fade are §3.7's, and they are
 * exact: a mute or a block filters at rank time, and "clear my reading history"
 * deletes the ledger, the affinity rows and the profile outright.
 *
 * **The honest gap, stated once here rather than buried.** `reactions` carries
 * no timestamp — see the table in migration 0001 — so a reaction cannot be
 * dated from its own row and cannot be recognised as new. It is dated instead
 * at the reader's *first* sitting with that piece, falling back to the piece's
 * publication: the moment the two of them met.
 *
 * That the proxy is the first sitting and not the most recent one is the whole
 * of its correctness. A date that moved forward when the reader came back to
 * reread would cross the watermark again and pay the 3.5 a second time, and a
 * favourite reread monthly would inflate without limit. A first sitting only
 * ever moves *backwards* — a later sitting cannot lower a minimum, and losing
 * the earliest one to §3.6's prune falls back to publication, which is earlier
 * still — and a date that moves backwards moves behind the watermark, where it
 * is simply never selected again.
 *
 * The price is a real signal lost: a tap on something read weeks ago is dated
 * weeks ago, lands behind the watermark, and is never scored. The fix is a
 * `created_at` column on `reactions`, added by one deploy and written by the
 * next (§5.4). Until then the loss is named here and in the handoff rather than
 * papered over.
 */

/**
 * §3.1's table, verbatim. `glance` is 0 and is kept in the record rather than
 * omitted: it is recorded for diagnostics and dedup and *never scored*, and a
 * zero that is written down is a rule, where a missing key is an oversight.
 *
 * `dismiss` is the "show me less" control's −6.0, and §3.7's row menu now
 * writes it: `dismissPost(id, "less", …)` files a `reading_events` row of that
 * kind, upserted against the same hour bucket as the sitting that provoked it
 * so the dismissal is the reader's last word about the piece rather than a
 * −6.0 sitting beside a +3.0 read. The fold below is generic over kind, so it
 * spends that weight across the piece's author, series, genre and every tag.
 * The lighter half of the control — "not interested" — writes `feed_seen` and
 * no ledger row at all, because not wanting one story is not evidence about a
 * whole taste.
 */
export const SIGNAL_WEIGHTS = Object.freeze({
  deep_read: 4.5,
  read: 3.0,
  partial: 1.0,
  glance: 0,
  reaction: 3.5,
  comment: 6.0,
  reply: 5.0,
  bookmark: 5.0,
  follow_author: 8.0,
  follow_series: 8.0,
  dismiss: -6.0,
});

export type SignalKind = keyof typeof SIGNAL_WEIGHTS;

/** §3.1's bonus for continuing a serial, added to the read that continues it. */
export const NEXT_PART_BONUS = 2.0;

/**
 * A kind this file has no weight for scores nothing. The ledger's `kind` column
 * is free text, and a row written by a future beacon this recompute has never
 * heard of must not be able to award itself a number.
 */
export function weightOf(kind: string): number {
  const w = (SIGNAL_WEIGHTS as Record<string, number>)[kind];
  return typeof w === "number" ? w : 0;
}

/** The three reading classes §3.1 scores. A glance is absent because it is not
    a read, which is what makes the next-part bonus below refuse to pay for a
    scroll-past of chapter five. */
const READING_KINDS = new Set(["partial", "read", "deep_read"]);

/** §3.6's prune horizons, both swept by the same fifteen-minute job. */
export const EVENT_RETENTION_DAYS = 180;
export const FEED_SEEN_RETENTION_HOURS = 24;

/** The window §3.3's scalars describe. */
export const PROFILE_WINDOW_DAYS = 30;

/**
 * Below this a stored score is deleted rather than carried.
 *
 * Not a coefficient of the model — no term in §3.4 reads it — but a bound on
 * the table: without it every tag a reader ever touched keeps a row forever and
 * the per-user rewrite below grows without limit. The number is chosen against
 * the ledger's own horizon rather than by feel: the smallest scored act is a
 * `partial` at 1.0, and 1.0 decays past 0.01 after 21·log₂(100) ≈ 139.5 days,
 * inside the 180 days §3.2 keeps events for. So a row that falls below this can
 * only have come from acts the ledger no longer holds, and after normalization
 * (§3.3) it is 0.0003 of a reader's top key — a row that cannot change an
 * ordering, standing between the recompute and a table that only ever grows.
 */
export const AFFINITY_FLOOR = 0.01;

/**
 * How far the arithmetic may advance: the start of the hour now open.
 *
 * 0002 made a `reading_events` row a *sitting* rather than an emission — one
 * row per reader, per post, per hour, upserted with `max()` — so a row inside
 * the open bucket can still grow, and its `created_at` does not move out of
 * that bucket when it does. A watermark placed at "now" would fold that row in
 * at its `partial` weight and never look at it again. Every row in a closed
 * bucket is final, because a later emission lands in a different bucket and
 * therefore a different row, so processing the half-open range
 * `[last_processed_at, boundary)` counts each sitting exactly once, at its
 * final weight. A second run inside the same hour has an empty range.
 */
export function closedBucketBoundary(at: number): number {
  return Math.floor(at / HOUR_MS) * HOUR_MS;
}

type ActRow = {
  kind: string;
  post_id: string | null;
  author_id: string | null;
  series_id: string | null;
  part_no: number | null;
  genre: string | null;
  at: number;
};

/**
 * Every act §3.1 scores, in one shape and one round trip.
 *
 * unscoped: every arm is filtered to the acts of one reader — their own
 * sittings, their own taps, their own remarks — so there is no viewer standing
 * outside it to scope against. What may be *shown* to that reader is decided
 * later and elsewhere, by `postScope()` in the candidate pools.
 *
 * `?1` is the reader, `?2` and `?3` the half-open window. The arms are unioned
 * rather than fetched one query at a time because this runs per active user
 * every fifteen minutes, and six round trips a user is what §3.6 names as the
 * thing that breaks first.
 *
 * Each arm reports which dimensions its act belongs to by which columns it
 * fills, so the fold does not need to know one act from another: a follow of an
 * author carries an author and nothing else, and a follow of a series carries a
 * series and nothing else, which is §3.1's "author dimension only" and "series
 * dimension only" expressed as data rather than as a branch.
 *
 * `p.author_id <> ?1` on every post-shaped arm is the same rule the capture
 * path applies: a writer's passes over their own work are proofreading, not
 * taste, and would train the feed on their own back catalogue.
 *
 * One arm is measurably worse than the rest and it is the same one:
 * `EXPLAIN QUERY PLAN` reports `SCAN r` for the reactions arm, because that
 * table's primary key is `(post_id, user_id, kind)` and nothing leads with the
 * reader. Every other arm is an index seek. The fix is an index on
 * `reactions(user_id)`, which belongs in the same migration as the `created_at`
 * column the note at the top of this file asks for — one gap, one repair.
 */
const ACTS_SQL = `
  SELECT e.kind AS kind, e.post_id AS post_id, p.author_id AS author_id,
         p.series_id AS series_id, p.part_no AS part_no, p.genre AS genre,
         e.created_at AS at
    FROM reading_events e JOIN posts p ON p.id = e.post_id
   WHERE e.user_id = ?1 AND e.created_at >= ?2 AND e.created_at < ?3
     AND p.author_id <> ?1
  UNION ALL
  SELECT * FROM (
    SELECT 'reaction' AS kind, r.post_id AS post_id, p.author_id AS author_id,
           p.series_id AS series_id, p.part_no AS part_no, p.genre AS genre,
           COALESCE(
             (SELECT MIN(m.created_at) FROM reading_events m
               WHERE m.user_id = r.user_id AND m.post_id = r.post_id),
             p.published_at, p.created_at) AS at
      FROM reactions r JOIN posts p ON p.id = r.post_id
     WHERE r.user_id = ?1 AND p.author_id <> ?1
  ) WHERE at >= ?2 AND at < ?3
  UNION ALL
  SELECT CASE WHEN c.parent_id IS NULL THEN 'comment' ELSE 'reply' END,
         c.post_id, p.author_id, p.series_id, p.part_no, p.genre, c.created_at
    FROM comments c JOIN posts p ON p.id = c.post_id
   WHERE c.author_id = ?1 AND c.created_at >= ?2 AND c.created_at < ?3
     AND p.author_id <> ?1
  UNION ALL
  SELECT 'bookmark', b.post_id, p.author_id, p.series_id, p.part_no, p.genre, b.created_at
    FROM bookmarks b JOIN posts p ON p.id = b.post_id
   WHERE b.user_id = ?1 AND b.created_at >= ?2 AND b.created_at < ?3
     AND p.author_id <> ?1
  UNION ALL
  SELECT 'follow_author', NULL, f.followee_id, NULL, NULL, '', f.created_at
    FROM follows f
   WHERE f.follower_id = ?1 AND f.created_at >= ?2 AND f.created_at < ?3
     AND f.followee_id <> ?1
  UNION ALL
  SELECT 'follow_series', NULL, NULL, sf.series_id, NULL, '', sf.created_at
    FROM series_follows sf
   WHERE sf.user_id = ?1 AND sf.created_at >= ?2 AND sf.created_at < ?3
`;

/** Dimension name to key to score. Keyed by string rather than by lib/rank.ts's
    `Dimension` so that a stored row naming a dimension this build has never
    heard of is carried forward and decayed rather than silently deleted. */
type Scores = Map<string, Map<string, number>>;

function add(scores: Scores, dimension: string, key: string | null, weight: number): void {
  if (!key) return;
  let dim = scores.get(dimension);
  if (!dim) scores.set(dimension, (dim = new Map()));
  dim.set(key, (dim.get(key) ?? 0) + weight);
}

export type ReaderRecompute = {
  userId: string;
  /** The instant every stored score for this reader is now expressed at. */
  processedTo: number;
  /** Acts folded in by this run. */
  acts: number;
  /** Affinity rows the reader is left holding. */
  keys: number;
  signalMass: number;
  /** True when the range was empty because the hour has not closed yet. */
  skipped: boolean;
};

type ProfileRow = { signal_mass: number; last_processed_at: number };

/**
 * One reader's profile, brought up to the last closed hour.
 *
 * unscoped: this is arithmetic over one reader's own acts, not a list rendered
 * to anybody. There is no viewer to scope to — the reader *is* the subject —
 * and filtering the sum by their mutes would make the soft control rewrite
 * their history rather than shape their feed.
 *
 * The step is incremental (§3.6's mitigation (b)) and exact, not approximate,
 * because the decay is exponential: a score stored at `updated_at` is carried
 * to a later instant by multiplying it by the decay over the gap, and the acts
 * inside the new window are decayed to that same instant and added. Nothing is
 * re-read, which is what lets §3.2 prune the ledger at 180 days without losing
 * the weight those events earned.
 *
 * Every one of the reader's rows is rewritten, not only the ones this window
 * touched. §3.3 normalizes by the largest score in a dimension, and a maximum
 * taken over rows expressed at different instants is not a maximum of anything;
 * bringing them all to the same instant is what makes the comparison mean
 * something. It is one batch — one transaction — so a run that dies half way
 * leaves the watermark where it was and is retried rather than double-counted.
 */
export async function recomputeReader(userId: string, at: number): Promise<ReaderRecompute> {
  const boundary = closedBucketBoundary(at);
  const profile = await one<ProfileRow>(
    "SELECT signal_mass, last_processed_at FROM reader_profile WHERE user_id = ?",
    userId,
  );
  const from = profile?.last_processed_at ?? 0;
  if (from >= boundary) {
    return {
      userId,
      processedTo: from,
      acts: 0,
      keys: 0,
      signalMass: profile?.signal_mass ?? 0,
      skipped: true,
    };
  }

  const acts = await all<ActRow>(ACTS_SQL, userId, from, boundary);
  const tags = await tagsForActs(acts);
  const finished = await finishedParts(userId, acts);

  const scores: Scores = new Map();
  let mass = 0;
  for (const act of acts) {
    let weight = weightOf(act.kind);
    // A glance, and any kind this build does not know, contributes nothing at
    // all — not a row, not a key, not a millisecond of mass.
    if (weight === 0) continue;
    // §3.1's next_part_read. The reader is continuing a serial only if they
    // finished the part before this one; a bookmark on chapter five is not
    // continuing anything, and neither is a scroll-past, so the bonus is paid
    // on a scored *reading* of the next part and nowhere else. Which parts are
    // finished is read as it stands now rather than as it stood at the sitting,
    // because the ledger does not record the second thing.
    if (
      READING_KINDS.has(act.kind) &&
      act.series_id &&
      act.part_no !== null &&
      finished.has(`${act.series_id}\u0000${act.part_no - 1}`)
    ) {
      weight += NEXT_PART_BONUS;
    }

    const decayed = weight * affinityDecay((boundary - act.at) / DAY_MS);
    mass += decayed;
    add(scores, "author", act.author_id, decayed);
    add(scores, "series", act.series_id, decayed);
    add(scores, "genre", act.genre, decayed);
    // Every tag of the piece earns the act's full weight rather than a share of
    // it. §3.3 sums the same events into each key it belongs to, and §3.4 takes
    // the *mean* over a post's tags at read time, which is where the division
    // by however many tags a piece carries actually belongs.
    for (const tag of tags.get(act.post_id ?? "") ?? []) add(scores, "tag", tag, decayed);
  }

  const stored = await all<{ dimension: string; key: string; score: number; updated_at: number }>(
    "SELECT dimension, key, score, updated_at FROM affinity WHERE user_id = ?",
    userId,
  );
  for (const row of stored) {
    add(scores, row.dimension, row.key, row.score * affinityDecay((boundary - row.updated_at) / DAY_MS));
  }

  const scalars = await scalarsFor(userId, at);
  // The old mass was expressed at the old watermark, so it is carried by the
  // same curve as the scores. Floored at zero because §3.5 spends it as
  // confidence and a run of dismissals means the profile is known better, not
  // less: it may stop the mass growing, and it must not push `trust` below the
  // zero a brand-new reader already sits at.
  const signalMass = Math.max(0, (profile?.signal_mass ?? 0) * affinityDecay((boundary - from) / DAY_MS) + mass);

  const writes: InStatement[] = [];
  let keys = 0;
  for (const [dimension, dim] of scores) {
    for (const [key, score] of dim) {
      if (Math.abs(score) < AFFINITY_FLOOR) {
        writes.push({
          sql: "DELETE FROM affinity WHERE user_id = ? AND dimension = ? AND key = ?",
          args: [userId, dimension, key],
        });
        continue;
      }
      keys++;
      writes.push({
        sql: `INSERT INTO affinity (user_id, dimension, key, score, updated_at)
              VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(user_id, dimension, key) DO UPDATE SET
                score = excluded.score, updated_at = excluded.updated_at`,
        args: [userId, dimension, key, score, boundary],
      });
    }
  }
  writes.push({
    sql: `INSERT INTO reader_profile
            (user_id, median_words, reads_30d, finish_rate, signal_mass, computed_at, last_processed_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            median_words      = excluded.median_words,
            reads_30d         = excluded.reads_30d,
            finish_rate       = excluded.finish_rate,
            signal_mass       = excluded.signal_mass,
            computed_at       = excluded.computed_at,
            last_processed_at = excluded.last_processed_at`,
    args: [
      userId,
      scalars.medianWords,
      scalars.reads30d,
      scalars.finishRate,
      signalMass,
      at,
      boundary,
    ],
  });

  const client = await db();
  await client.batch(writes);
  return { userId, processedTo: boundary, acts: acts.length, keys, signalMass, skipped: false };
}

/**
 * A reader's profile computed from nothing, for the harness and for an operator
 * holding a profile they no longer trust. It is the same arithmetic over the
 * whole ledger instead of over one window, which is what makes it the thing the
 * incremental path is tested against.
 */
export async function rebuildReader(userId: string, at: number): Promise<ReaderRecompute> {
  await run("DELETE FROM affinity WHERE user_id = ?", userId);
  await run(
    "UPDATE reader_profile SET signal_mass = 0, last_processed_at = 0 WHERE user_id = ?",
    userId,
  );
  return recomputeReader(userId, at);
}

/** unscoped: the tags of pieces this reader has already acted on, which is not
    a listing — the act is the reader's own and has already happened. */
async function tagsForActs(acts: readonly ActRow[]): Promise<Map<string, string[]>> {
  const ids = [...new Set(acts.map((a) => a.post_id).filter((id): id is string => !!id))];
  const out = new Map<string, string[]>();
  for (const chunk of chunks(ids, 200)) {
    const rows = await all<{ post_id: string; tag: string }>(
      `SELECT post_id, tag FROM post_tags WHERE post_id IN (${chunk.map(() => "?").join(",")})`,
      ...chunk,
    );
    for (const row of rows) {
      const list = out.get(row.post_id);
      if (list) list.push(row.tag);
      else out.set(row.post_id, [row.tag]);
    }
  }
  return out;
}

/**
 * The parts of the serials in this window that the reader has already finished,
 * as `series\0part`.
 *
 * unscoped: one reader's own progress, asked about the pieces they have just
 * been reading. `reading_progress.finished` is `classify()`'s verdict as the
 * capture path stored it, so the bonus above cannot disagree with §4.5 about
 * what finishing a chapter was.
 */
async function finishedParts(userId: string, acts: readonly ActRow[]): Promise<Set<string>> {
  const series = [
    ...new Set(
      acts
        .filter((a) => READING_KINDS.has(a.kind) && a.part_no !== null)
        .map((a) => a.series_id)
        .filter((id): id is string => !!id),
    ),
  ];
  const out = new Set<string>();
  for (const chunk of chunks(series, 200)) {
    const rows = await all<{ series_id: string; part_no: number }>(
      `SELECT p.series_id AS series_id, p.part_no AS part_no
         FROM reading_progress rp JOIN posts p ON p.id = rp.post_id
        WHERE rp.user_id = ? AND rp.finished = 1 AND p.part_no IS NOT NULL
          AND p.series_id IN (${chunk.map(() => "?").join(",")})`,
      userId,
      ...chunk,
    );
    for (const row of rows) out.add(`${row.series_id}\u0000${row.part_no}`);
  }
  return out;
}

/**
 * §3.3's three scalars, over the last 30 days.
 *
 * Recomputed from scratch on every run rather than carried by the watermark,
 * because a window is not a decaying sum: last week's count of the last 30 days
 * cannot be turned into this week's by multiplying it by anything. The scan is
 * one reader's slice of `reading_events_user`, which is the index §3.6's
 * mitigation (a) exists for.
 *
 * The two denominators differ on purpose. `reads_30d` counts the pieces this
 * reader actually read — a glance is not a read, and §4.5 is the arbiter of
 * that, not this file. `finish_rate` divides finishes by everything they
 * *opened*, glances included, because a glance is precisely an abandonment: a
 * finish rate that only counted the pieces someone stayed with would be 1.0 for
 * every reader alive and would measure nothing.
 */
async function scalarsFor(
  userId: string,
  at: number,
): Promise<{ medianWords: number; reads30d: number; finishRate: number }> {
  const rows = await all<{ post_id: string; kind: string; word_count: number }>(
    `SELECT post_id, kind, word_count FROM reading_events
      WHERE user_id = ? AND created_at >= ?`,
    userId,
    at - PROFILE_WINDOW_DAYS * DAY_MS,
  );
  // A piece read across three evenings is one piece, so every count here is
  // over distinct posts rather than over sittings.
  const opened = new Set<string>();
  const read = new Map<string, number>();
  const finishedPosts = new Set<string>();
  for (const row of rows) {
    opened.add(row.post_id);
    if (row.kind === "glance") continue;
    read.set(row.post_id, Math.max(read.get(row.post_id) ?? 0, row.word_count));
    if (row.kind === "read" || row.kind === "deep_read") finishedPosts.add(row.post_id);
  }
  const lengths = [...read.values()].sort((a, b) => a - b);
  return {
    medianWords: median(lengths),
    reads30d: read.size,
    finishRate: opened.size ? finishedPosts.size / opened.size : 0,
  };
}

/** The middle value, or the mean of the two middle ones, rounded to the integer
    column it goes into. */
function median(sorted: readonly number[]): number {
  if (!sorted.length) return 0;
  const mid = sorted.length >> 1;
  if (sorted.length % 2) return Math.round(sorted[mid]);
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export type PendingReader = { userId: string; oldest: number };

/**
 * The readers with acts the arithmetic has not seen yet, oldest backlog first.
 *
 * unscoped: a list of work to do, not a list of anything anyone will read. Each
 * reader is compared against their *own* watermark rather than against a global
 * one, which is what makes the selection self-healing — a run that dies leaves
 * the reader selected next time, and a reader whose acts are all in the still
 * open hour is simply picked up when it closes.
 *
 * Ordering by the oldest unprocessed act rather than by id is what keeps the
 * per-run cap from starving anybody: the reader waiting longest goes first,
 * every run, so a backlog drains rather than circling.
 *
 * `reactions` is absent from the union and cannot be added: with no timestamp
 * there is no expression that says "since your watermark". A reader whose only
 * new act is a reaction is not selected by it — see the note at the top of this
 * file.
 *
 * What this costs, measured rather than assumed: the first arm plans as
 * `SEARCH e USING INDEX reading_events_created (created_at<?)`, which is most
 * of the ledger every fifteen minutes, because the other side of the comparison
 * is a different watermark for every reader and no index can lead with that.
 * §3.6's mitigation (b) makes the *recompute* incremental and leaves the
 * *selection* here, which is why §3.6 also names mitigation (c) — per-day
 * rollups — as what to reach for next. Narrowing this to a fixed recent window
 * would be cheaper and would quietly abandon any reader whose backlog is older
 * than the window, which is precisely the reader a run that failed left behind.
 */
export async function pendingReaders(at: number, limit = 500): Promise<PendingReader[]> {
  const boundary = closedBucketBoundary(at);
  const rows = await all<{ user_id: string; oldest: number }>(
    `SELECT user_id, MIN(at) AS oldest FROM (
        SELECT e.user_id AS user_id, e.created_at AS at
          FROM reading_events e LEFT JOIN reader_profile rp ON rp.user_id = e.user_id
         WHERE e.created_at >= COALESCE(rp.last_processed_at, 0) AND e.created_at < ?1
        UNION ALL
        SELECT c.author_id, c.created_at
          FROM comments c LEFT JOIN reader_profile rp ON rp.user_id = c.author_id
         WHERE c.created_at >= COALESCE(rp.last_processed_at, 0) AND c.created_at < ?1
        UNION ALL
        SELECT b.user_id, b.created_at
          FROM bookmarks b LEFT JOIN reader_profile rp ON rp.user_id = b.user_id
         WHERE b.created_at >= COALESCE(rp.last_processed_at, 0) AND b.created_at < ?1
        UNION ALL
        SELECT f.follower_id, f.created_at
          FROM follows f LEFT JOIN reader_profile rp ON rp.user_id = f.follower_id
         WHERE f.created_at >= COALESCE(rp.last_processed_at, 0) AND f.created_at < ?1
        UNION ALL
        SELECT sf.user_id, sf.created_at
          FROM series_follows sf LEFT JOIN reader_profile rp ON rp.user_id = sf.user_id
         WHERE sf.created_at >= COALESCE(rp.last_processed_at, 0) AND sf.created_at < ?1
     )
      GROUP BY user_id
      ORDER BY oldest ASC
      LIMIT ?2`,
    boundary,
    limit,
  );
  return rows.map((r) => ({ userId: r.user_id, oldest: r.oldest }));
}

export type ProfileSweep = {
  readers: number;
  acts: number;
  failed: number;
  /** Error class names, deduplicated. Never a message: a message can carry a
      row's contents, and this body is written to a log. */
  errors: string[];
};

/**
 * §3.6's second job: every reader with something new, brought up to date.
 *
 * One reader failing does not stop the sweep. Their watermark is untouched — the
 * batch above is atomic — so the next run picks them up from exactly where this
 * one left them, and the run reports the count rather than the row.
 */
export async function recomputeReaders(at: number, limit = 500): Promise<ProfileSweep> {
  const pending = await pendingReaders(at, limit);
  const sweep: ProfileSweep = { readers: 0, acts: 0, failed: 0, errors: [] };
  for (const reader of pending) {
    try {
      const result = await recomputeReader(reader.userId, at);
      sweep.readers++;
      sweep.acts += result.acts;
    } catch (err) {
      sweep.failed++;
      const name = err instanceof Error ? err.constructor.name : "unknown";
      if (!sweep.errors.includes(name)) sweep.errors.push(name);
    }
  }
  return sweep;
}

/**
 * §3.6's third job: the ledger back to 180 days and the dedup table back to 24
 * hours. Both deletes are keyed on the timestamp alone and both have an index
 * that starts there, added by migration 0005 for exactly this sweep.
 *
 * Pruning cannot cost a reader their profile. The weight those events earned is
 * already inside `affinity.score`, carried forward on the exponential rather
 * than recomputed from the rows, which is the property that makes an
 * append-only ledger disposable.
 */
export async function pruneLedger(at: number): Promise<{ events: number; seen: number }> {
  const events = await run(
    "DELETE FROM reading_events WHERE created_at < ?",
    at - EVENT_RETENTION_DAYS * DAY_MS,
  );
  const seen = await run(
    "DELETE FROM feed_seen WHERE seen_at < ?",
    at - FEED_SEEN_RETENTION_HOURS * HOUR_MS,
  );
  return { events: Number(events.rowsAffected), seen: Number(seen.rowsAffected) };
}
