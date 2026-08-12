import { all, run, __setNow } from "@/lib/db";
import { classify, type ReadingSample } from "@/lib/reading-signal";
import { weightOf, type SignalKind } from "@/lib/affinity";
import {
  blankProfile,
  type Candidate,
  type Pool,
  type PostStats,
  type ReaderProfile,
} from "@/lib/rank";

/**
 * §3.8's fixture harness: synthetic users, posts and event histories written at
 * one fixed injected clock.
 *
 * §3.4 permits tuning a coefficient only against this harness, which is why the
 * builder exists at all — a claim about the ranker made against a wall clock is
 * a claim nobody can reproduce tomorrow. Every helper here takes its instant as
 * an offset from `FIXED_NOW` so that a fixture reads as an age ("nine days
 * before the clock") rather than as an epoch nobody can check.
 *
 * The ledger writes the tables the feed actually reads and nothing else, and it
 * writes them the way the capture path writes them: `seedReading()` files a
 * `reading_events` row *and* a `reading_progress` row, because §3.1's ledger and
 * §3.4's serial rules are fed by different halves of the same sitting, and a
 * fixture that wrote only one of them would prove a feed that cannot exist.
 *
 * `classify()` is imported rather than restated. §4.5 makes it the single
 * arbiter of what a read is, so a fixture that hard-coded `kind: "read"` would
 * be asserting against its own opinion instead of the platform's.
 */

/** The injected clock. Every fixture below is dated relative to this instant. */
export const FIXED_NOW = 1_700_000_000_000;

export const HOUR = 3_600_000;
export const DAY = 86_400_000;

/** Pins `lib/db`'s clock seam. Call from a `beforeEach`, never `Date.now()`. */
export function pinClock(at: number = FIXED_NOW): number {
  __setNow(() => at);
  return at;
}

/** An age, in the direction fixtures think in: `ago(3 * DAY)` is three days old. */
export function ago(ms: number, from: number = FIXED_NOW): number {
  return from - ms;
}

/**
 * The other direction: an instant *after* the clock.
 *
 * Scheduled publishing does not exist (§0's scope), so a `published_at` in the
 * future is clock skew — two machines disagreeing, or a `INSCRIPTION_FIXED_NOW`
 * that has been moved backwards. It is not a state the editor can produce and
 * it is exactly the state a feed has to survive, so the fixtures can write it.
 */
export function hence(ms: number, from: number = FIXED_NOW): number {
  return from + ms;
}

/* ————— the corpus ————— */

export async function seedUser(id: string, handle: string = id): Promise<void> {
  await run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    id,
    handle,
    "x",
    "",
    ago(365 * DAY),
  );
}

export async function seedUsers(...ids: string[]): Promise<void> {
  for (const id of ids) await seedUser(id);
}

export async function seedSeries(id: string, authorId: string, title = `Serial ${id}`) {
  await run(
    "INSERT INTO series (id, author_id, title, created_at) VALUES (?,?,?,?)",
    id,
    authorId,
    title,
    ago(200 * DAY),
  );
}

export type PostSpec = {
  author: string;
  /**
   * Absolute instant; use `ago()` to write it as an age.
   *
   * Explicit `null` writes the third row invariant 4 refuses and no Server
   * Action can produce: `visibility = 'public'` with no `published_at`. It has
   * to be forgeable here, because an invariant that can only be checked against
   * rows the app already refuses to write is an invariant nothing tests.
   */
  publishedAt?: number | null;
  visibility?: "public" | "unlisted" | "draft";
  seriesId?: string | null;
  partNo?: number | null;
  genre?: string;
  tags?: readonly string[];
  words?: number;
  title?: string;
};

export async function seedPost(id: string, spec: PostSpec): Promise<void> {
  const at = spec.publishedAt ?? FIXED_NOW;
  const visibility = spec.visibility ?? "public";
  const published = spec.publishedAt === null || visibility === "draft" ? null : at;
  await run(
    `INSERT INTO posts (id, author_id, series_id, part_no, title, body, note, genre, visibility,
                        comments_enabled, word_count, published_at, created_at, updated_at)
     VALUES (?,?,?,?,?,?,'',?,?,1,?,?,?,?)`,
    id,
    spec.author,
    spec.seriesId ?? null,
    spec.partNo ?? null,
    spec.title ?? `Story ${id}`,
    "a paragraph of words",
    spec.genre ?? "fiction",
    visibility,
    spec.words ?? 900,
    published,
    at,
    at,
  );
  for (const tag of spec.tags ?? []) {
    await run("INSERT INTO post_tags (post_id, tag) VALUES (?,?)", id, tag);
  }
}

/** One more tag on a piece that already exists — a chapter tagged `prologue`
    inside a serial whose other chapters are not. */
export async function tagPost(postId: string, tag: string): Promise<void> {
  await run("INSERT INTO post_tags (post_id, tag) VALUES (?,?)", postId, tag);
}

/**
 * A `post_stats` row as the cron would have left it.
 *
 * `finish_rate` is derived rather than passed, because the cron derives it: a
 * fixture free to state a rate that disagrees with its own counts could prove a
 * cold-start rule against numbers the platform can never produce.
 */
export async function seedStats(
  postId: string,
  s: { reads?: number; finishes?: number; reactions?: number; comments?: number },
): Promise<void> {
  const reads = s.reads ?? 0;
  const finishes = s.finishes ?? 0;
  await run(
    `INSERT INTO post_stats (post_id, reactions, comments, reads, finishes, finish_rate, computed_at)
     VALUES (?,?,?,?,?,?,?)`,
    postId,
    s.reactions ?? 0,
    s.comments ?? 0,
    reads,
    finishes,
    reads ? finishes / reads : 0,
    FIXED_NOW,
  );
}

/* ————— the ledger ————— */

/**
 * One sitting, filed the way the capture path files it.
 *
 * The `reading_events` row is a sitting rather than an emission — 0002's unique
 * index is keyed on the hour bucket — so a fixture that wants two sittings dates
 * them at least an hour apart, and one that passes the same hour twice is
 * writing what the platform would have collapsed anyway.
 */
export async function seedReading(
  userId: string,
  postId: string,
  sample: Omit<ReadingSample, "postId"> & { at?: number; finished?: boolean },
): Promise<"glance" | "partial" | "read" | "deep_read"> {
  const at = sample.at ?? FIXED_NOW;
  const kind = classify({ postId, ...sample });
  await run(
    `INSERT INTO reading_events (id, user_id, post_id, kind, depth, dwell_ms, word_count, created_at)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT DO UPDATE SET depth = max(depth, excluded.depth),
                               dwell_ms = max(dwell_ms, excluded.dwell_ms)`,
    `ev_${userId}_${postId}_${Math.floor(at / HOUR)}`,
    userId,
    postId,
    kind,
    sample.depth,
    sample.dwellMs,
    sample.wordCount,
    at,
  );
  await run(
    `INSERT INTO reading_progress (user_id, post_id, depth, dwell_ms, finished, updated_at)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(user_id, post_id) DO UPDATE SET depth = max(depth, excluded.depth),
                                                 dwell_ms = max(dwell_ms, excluded.dwell_ms),
                                                 finished = max(finished, excluded.finished),
                                                 updated_at = excluded.updated_at`,
    userId,
    postId,
    sample.depth,
    sample.dwellMs,
    sample.finished ? 1 : 0,
    at,
  );
  return kind;
}

/** A sitting that finishes the piece: §3.4's serial rules key on this flag. */
export function finishedSitting(words = 900): Omit<ReadingSample, "postId"> & { finished: true } {
  return { depth: 1, dwellMs: Math.ceil(words * 250), wordCount: words, finished: true };
}

/** A sitting the reader is in the middle of, deep enough that §4.5 calls it a read. */
export function midSitting(words = 900): Omit<ReadingSample, "postId"> {
  return { depth: 0.85, dwellMs: Math.ceil(words * 250 * 0.6), wordCount: words };
}

/** Two seconds and a scroll: §4.5 calls this a glance, weighted 0 by §3.1. */
export function glanceSitting(words = 900): Omit<ReadingSample, "postId"> {
  return { depth: 0.9, dwellMs: 2_000, wordCount: words };
}

export async function seedFollow(followerId: string, followeeId: string): Promise<void> {
  await run(
    "INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?,?,?)",
    followerId,
    followeeId,
    ago(30 * DAY),
  );
}

export async function seedSeriesFollow(userId: string, seriesId: string): Promise<void> {
  await run(
    "INSERT INTO series_follows (user_id, series_id, created_at) VALUES (?,?,?)",
    userId,
    seriesId,
    ago(30 * DAY),
  );
}

export async function seedMute(
  userId: string,
  kind: "tag" | "author" | "series",
  value: string,
): Promise<void> {
  await run(
    "INSERT INTO mutes (user_id, kind, value, created_at) VALUES (?,?,?,?)",
    userId,
    kind,
    value,
    ago(DAY),
  );
}

export async function seedBlock(blockerId: string, blockedId: string): Promise<void> {
  await run(
    "INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)",
    blockerId,
    blockedId,
    ago(DAY),
  );
}

export async function seedFeedSeen(userId: string, postId: string, at = ago(HOUR)): Promise<void> {
  await run(
    "INSERT INTO feed_seen (user_id, post_id, seen_at) VALUES (?,?,?)",
    userId,
    postId,
    at,
  );
}

export async function seedAffinity(
  userId: string,
  dimension: "tag" | "author" | "series" | "genre",
  key: string,
  score: number,
): Promise<void> {
  await run(
    "INSERT INTO affinity (user_id, dimension, key, score, updated_at) VALUES (?,?,?,?,?)",
    userId,
    dimension,
    key,
    score,
    FIXED_NOW,
  );
}

/**
 * A `reader_profile` row, whose `signal_mass` is the only scalar §3.4 spends.
 *
 * Stated as a mass rather than derived from the seeded events on purpose: the
 * cold-start fixtures below need to pin `trust` at exactly 0, 0.5 and 1, and a
 * mass that drifted with whatever a helper happened to write would make an
 * invariant-8 fixture a test of the recompute instead.
 */
export async function seedReaderProfile(
  userId: string,
  over: {
    signalMass?: number;
    medianWords?: number;
    reads30d?: number;
    finishRate?: number;
    computedAt?: number;
  } = {},
): Promise<void> {
  await run(
    `INSERT INTO reader_profile (user_id, median_words, reads_30d, finish_rate, signal_mass,
                                 computed_at, last_processed_at)
     VALUES (?,?,?,?,?,?,?)`,
    userId,
    over.medianWords ?? 900,
    over.reads30d ?? 0,
    over.finishRate ?? 0,
    over.signalMass ?? 0,
    over.computedAt ?? FIXED_NOW,
    over.computedAt ?? FIXED_NOW,
  );
}

/** §3.1's weight for a sitting, so a fixture can state the mass it is building
    rather than guessing at one. */
export function massOf(...kinds: SignalKind[]): number {
  return kinds.reduce((sum, kind) => sum + weightOf(kind), 0);
}

/* ————— §3.8's three archetypes ————— */

/**
 * The serial-follower: nine chapters published, part 1 finished, nothing else
 * touched. §3.4 owes them part 2 and nothing else from the serial.
 */
export async function serialFollower(userId = "serial_reader"): Promise<{ seriesId: string }> {
  await seedUser(userId);
  await seedUser("nell");
  await seedSeries("se_nell", "nell", "The Long Water");
  for (let part = 1; part <= 9; part++) {
    await seedPost(`nell_${part}`, {
      author: "nell",
      seriesId: "se_nell",
      partNo: part,
      tags: ["slipstream"],
      publishedAt: ago((30 - part * 3) * DAY),
    });
    await seedStats(`nell_${part}`, { reads: 40, finishes: 30 });
  }
  await seedReading(userId, "nell_1", { ...finishedSitting(), at: ago(2 * DAY) });
  await seedAffinity(userId, "series", "se_nell", 12);
  await seedAffinity(userId, "tag", "slipstream", 12);
  await seedReaderProfile(userId, { signalMass: massOf("deep_read", "read", "bookmark") });
  return { seriesId: "se_nell" };
}

/**
 * The genre-browser: no serials, a settled taste in one tag, and a corpus that
 * disagrees with that taste often enough for the affinity term to be visible.
 */
export async function genreBrowser(userId = "browsing_reader"): Promise<{ tag: string }> {
  await seedUser(userId);
  await seedUsers("ida", "jun", "kit");
  const loved = ["ida", "jun"];
  for (let i = 0; i < 6; i++) {
    const author = loved[i % 2];
    await seedPost(`slip_${i}`, {
      author,
      tags: ["slipstream"],
      genre: "fiction",
      publishedAt: ago((i + 1) * DAY),
    });
    await seedStats(`slip_${i}`, { reads: 30, finishes: 20 });
    await seedPost(`other_${i}`, {
      author: "kit",
      tags: ["westerns"],
      genre: "fiction",
      publishedAt: ago((i + 1) * DAY),
    });
    await seedStats(`other_${i}`, { reads: 30, finishes: 20 });
  }
  await seedAffinity(userId, "tag", "slipstream", 30);
  await seedAffinity(userId, "author", "ida", 18);
  await seedReaderProfile(userId, { signalMass: 60 });
  return { tag: "slipstream" };
}

/**
 * §3.5's brand-new reader: an account, and nothing behind it. No
 * `reader_profile` row at all, which is the state `feedReader()` reads as
 * `trust = 0` rather than as an error.
 */
export async function brandNewReader(userId = "new_reader"): Promise<void> {
  await seedUser(userId);
}

/* ————— the pure side ————— */

/**
 * A `Candidate` for `rank()` directly, for the invariants that are about the
 * arithmetic rather than about the query. Defaults to ten reads and a measured
 * finish rate of zero so that a fixture isolating one term does not carry §3.5's
 * borrowed median as a hidden 0.3.
 */
export const MEASURED: PostStats = {
  reactions: 0,
  comments: 0,
  reads: 10,
  finishes: 0,
  finishRate: 0,
};

export function candidate(over: Partial<Candidate> = {}): Candidate {
  return {
    id: "p1",
    authorId: "a1",
    authorHandle: "ida",
    seriesId: null,
    partNo: null,
    genre: "",
    tags: [],
    visibility: "public",
    publishedAt: FIXED_NOW,
    pool: "affinity" as Pool,
    stats: MEASURED,
    ...over,
  };
}

export function readerProfile(over: Partial<ReaderProfile> = {}): ReaderProfile {
  return { ...blankProfile("me"), ...over };
}

/* ————— serial fiction ————— */

/** Chapter ids are derived, so a fixture can name part 11 without holding a list. */
export function chapterId(seriesId: string, part: number): string {
  return `${seriesId}_c${part}`;
}

/**
 * The three ways a serial's part numbers stop being a complete run of integers.
 *
 * `posts.part_no` is assigned once, at publication, as `MAX(part_no) + 1` over
 * the whole series — drafts included — and it is never rewritten afterwards.
 * So the number a chapter takes is spent the moment it is taken, and each of
 * these is one of the app's own Server Actions spending a number without
 * leaving a publicly listed chapter behind it:
 *
 *   · `deleted`  — `deletePost()` removed the row. Nothing carries that number.
 *   · `drafted`  — the author saved the next chapter and has not published it,
 *                  or `updatePostSettings()` put a published one back in the
 *                  drawer, which nulls `published_at`.
 *   · `unlisted` — published at its own URL and in no listing, which is what
 *                  invariant 4 requires of it.
 *
 * The remaining chapters keep their slots on the cadence: a hole is a hole in
 * the numbering and in the listing, not a gap in the publishing schedule.
 */
export type SerialHoles = {
  deleted?: readonly number[];
  drafted?: readonly number[];
  unlisted?: readonly number[];
};

export type SerialSpec = {
  id: string;
  author: string;
  chapters: number;
  /** How far apart the chapters were published, working back from `latest`. */
  cadence?: number;
  /** When the most recent chapter landed. */
  latest?: number;
  tags?: readonly string[];
  genre?: string;
  words?: number;
  title?: string;
  holes?: SerialHoles;
  /**
   * Parts filed under someone other than the serial's author, by part number.
   *
   * `posts.author_id` is per row and nothing ties it to `series.author_id`, so a
   * part can belong to a person the reader has muted, blocked, or is — while the
   * serial around it does not. That matters because §3.4's gate chooses exactly
   * one part per series and then everything is decided about *that* part: the
   * fixtures worth writing for invariants 3 and 10 are the ones where the part
   * the gate lands on is the forbidden one, and a helper whose chapters all share
   * an author cannot state them.
   */
  byOther?: Readonly<Record<number, string>>;
};

/**
 * A serial: the `series` row and its numbered chapters, published on a cadence
 * rather than all in one millisecond, because §3.4's recency multiplier and its
 * tie-break both read `published_at` and a serial whose forty chapters share an
 * instant is not a serial anyone has.
 *
 * Returns the ids it wrote, so a deleted part contributes nothing to the list.
 */
export async function seedSerial(spec: SerialSpec): Promise<string[]> {
  const cadence = spec.cadence ?? DAY;
  const latest = spec.latest ?? ago(HOUR);
  const holes = spec.holes ?? {};
  await seedSeries(spec.id, spec.author, spec.title ?? `Serial ${spec.id}`);
  const ids: string[] = [];
  for (let part = 1; part <= spec.chapters; part++) {
    if (holes.deleted?.includes(part)) continue;
    const id = chapterId(spec.id, part);
    await seedPost(id, {
      author: spec.byOther?.[part] ?? spec.author,
      seriesId: spec.id,
      partNo: part,
      tags: spec.tags,
      genre: spec.genre,
      words: spec.words,
      visibility: holes.drafted?.includes(part)
        ? "draft"
        : holes.unlisted?.includes(part)
          ? "unlisted"
          : "public",
      publishedAt: latest - (spec.chapters - part) * cadence,
    });
    ids.push(id);
  }
  return ids;
}

/**
 * One author and a great many pieces, which is what §3.4's quotas meet before
 * any of its caps do.
 *
 * Published an hour apart, because the pools order by `published_at DESC` and
 * a writer whose whole catalogue shares one instant would be ordered by nothing
 * — the quota would then fall wherever SQLite happened to walk the index, and a
 * fixture about pressure on the quotas would be a fixture about an arbitrary
 * sixty rows.
 */
export async function seedProlific(
  author: string,
  count: number,
  spec: { prefix?: string; tags?: readonly string[]; cadence?: number; reads?: number;
          finishes?: number } = {},
): Promise<string[]> {
  const prefix = spec.prefix ?? author;
  const cadence = spec.cadence ?? HOUR;
  const width = String(count - 1).length;
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = `${prefix}_${String(i).padStart(width, "0")}`;
    await seedPost(id, { author, tags: spec.tags, publishedAt: ago(i * cadence) });
    await seedStats(id, { reads: spec.reads ?? 40, finishes: spec.finishes ?? 34 });
    ids.push(id);
  }
  return ids;
}

/**
 * An unnumbered piece inside an otherwise numbered serial — an interlude, a
 * bonus chapter, a letter from the narrator.
 *
 * `posts.part_no` is nullable and the editor never insists on it, so a real
 * serial's parts are not a complete run of integers, and §3.4's rules have to
 * answer for a part that cannot say where in the book it sits. A fixture that
 * only ever built tidy 1…n serials would never ask them that question.
 */
export async function seedInterlude(
  seriesId: string,
  author: string,
  spec: { id?: string; publishedAt?: number; tags?: readonly string[] } = {},
): Promise<string> {
  const id = spec.id ?? `${seriesId}_interlude`;
  await seedPost(id, {
    author,
    seriesId,
    partNo: null,
    tags: spec.tags,
    publishedAt: spec.publishedAt ?? ago(2 * HOUR),
  });
  return id;
}

/**
 * One sitting, with `finished` derived rather than declared.
 *
 * `seedReading()` above takes the flag from its caller, which is right for a
 * fixture that wants to state a ledger directly. The serial rules are the one
 * place where that freedom is dangerous: `reading_progress.finished` is what
 * §3.4 pivots on, and `recordReading()` sets it from `classify()` — a `read` or
 * a `deep_read` and nothing else. A fixture free to mark a `partial` finished,
 * or a `deep_read` unfinished, could prove invariants 6 and 7 against a database
 * state the write path cannot produce. So this helper takes the reader's
 * behaviour — how far down, and how long relative to §3.1's expected reading
 * time — and lets the same arbiter the capture path uses decide the rest.
 */
export async function seedSitting(
  userId: string,
  postId: string,
  behaviour: { depth: number; dwellFraction: number; at?: number },
): Promise<"glance" | "partial" | "read" | "deep_read"> {
  const at = behaviour.at ?? FIXED_NOW;
  const rows = await all<{ word_count: number }>(
    "SELECT word_count FROM posts WHERE id = ?",
    postId,
  );
  if (!rows.length) throw new Error(`ledger: no post ${postId}`);
  const wordCount = rows[0].word_count;
  // §3.1 normalizes by length: expected reading time is `wordCount / 240`
  // minutes, which is 250ms per word.
  const dwellMs = Math.round(behaviour.dwellFraction * wordCount * 250);
  const kind = classify({ postId, depth: behaviour.depth, dwellMs, wordCount });
  return seedReading(userId, postId, {
    depth: behaviour.depth,
    dwellMs,
    wordCount,
    at,
    finished: kind === "read" || kind === "deep_read",
  }).then(() => kind);
}

/** A chapter read to the end. `finished = 1`, as §3.4's serial rules need. */
export const readsToTheEnd = (userId: string, postId: string, at?: number) =>
  seedSitting(userId, postId, { depth: 1, dwellFraction: 1, at });

/**
 * A chapter opened, read into, and left unfinished — §3.1's `partial`. Both
 * halves are well clear of the glance floor, so §4.5's arbiter counts the
 * sitting; what it never becomes is a finish.
 */
export const readsPartOfAndLeaves = (userId: string, postId: string, at?: number) =>
  seedSitting(userId, postId, { depth: 0.5, dwellFraction: 0.4, at });

/** The bottom of a chapter in a couple of seconds: §3.1's `glance`, weighted 0. */
export const glancesAt = (userId: string, postId: string, at?: number) =>
  seedSitting(userId, postId, { depth: 1, dwellFraction: 0.05, at });

/**
 * An evening spent reading a serial from part 1 through part `upTo`.
 *
 * The sittings are an hour apart because 0002's unique index on
 * `reading_events` buckets by the hour: a binge written inside one millisecond
 * would collapse into a single row and would be a ledger no reader produces.
 */
export async function bingesThrough(
  userId: string,
  seriesId: string,
  upTo: number,
  endingAt: number = ago(HOUR),
): Promise<void> {
  for (let part = 1; part <= upTo; part++) {
    await readsToTheEnd(userId, chapterId(seriesId, part), endingAt - (upTo - part) * HOUR);
  }
}
