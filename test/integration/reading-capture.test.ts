import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, one, run, __setNow } from "@/lib/db";
import { withTestDb } from "../helpers/db";

/**
 * The capture path end to end: `recordReading` against a real database.
 *
 * `next/headers` is the only mock with behaviour in it — the cookie jar is how a
 * test says who is signed in, and the action's authorisation runs for real from
 * there: `currentUser()` resolves the session out of the test database, and the
 * visibility and authorship checks read the rows this file inserted.
 */
const stub = vi.hoisted(() => ({ session: null as string | null }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      stub.session && name === "inscription_session" ? { name, value: stub.session } : undefined,
    set: () => {},
    delete: () => {},
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

const { recordReading } = await import("@/app/actions");

withTestDb();

/**
 * A 1,200-word piece expects 300,000ms of reading (§3.1: 250ms a word), which
 * puts the class boundaries at 60s for a partial, 150s for a read and 255s for a
 * deep read. Every sample below is written against those numbers rather than
 * against a magic duration.
 */
const WORDS = 1_200;
const EXPECTED_MS = WORDS * 250;

// The ledger is unique on (user, post, hour), so the base timestamp has to sit
// far enough inside its bucket that a few heartbeats do not tip into the next.
const BASE = 1_700_000_000_000;

/** Fixture sessions never expire during a test: the clock these files pin is
    around 2023, and `currentUser()` refuses a session whose expiry has passed. */
const FAR_FUTURE = 4_000_000_000_000;
const HOUR = 3_600_000;
const MAX_DWELL_MS = 4 * 60 * 60 * 1000;

let clock = BASE;

async function user(id: string) {
  await run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    id, id, "x", "", 1,
  );
  await run(
    // A session with no expiry is not a session (migration 0004, lib/auth.ts),
    // so a fixture has to stamp one exactly as `createSession` does.
    "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?)",
    `s_${id}`, id, 1, 1, FAR_FUTURE,
  );
}

async function post(id: string, authorId: string, visibility = "public", words = WORDS) {
  await run(
    `INSERT INTO posts (id, author_id, title, body, note, genre, visibility, comments_enabled,
                        word_count, published_at, created_at, updated_at)
     VALUES (?,?,?,?,'','fiction',?,1,?,1,1,1)`,
    id, authorId, `Post ${id}`, "words", visibility, words,
  );
}

type EventRow = {
  user_id: string;
  post_id: string;
  kind: string;
  depth: number;
  dwell_ms: number;
  word_count: number;
  created_at: number;
};

type ProgressRow = {
  user_id: string;
  post_id: string;
  depth: number;
  dwell_ms: number;
  finished: number;
  updated_at: number;
};

const events = () =>
  all<EventRow>(
    `SELECT user_id, post_id, kind, depth, dwell_ms, word_count, created_at
       FROM reading_events ORDER BY created_at, post_id`,
  );

const progress = () =>
  all<ProgressRow>(
    `SELECT user_id, post_id, depth, dwell_ms, finished, updated_at
       FROM reading_progress ORDER BY updated_at, post_id`,
  );

/** Nothing was captured at all — the assertion for every refusal below. */
async function assertNothingRecorded() {
  expect(await events()).toEqual([]);
  expect(await progress()).toEqual([]);
}

beforeEach(async () => {
  stub.session = null;
  clock = BASE;
  __setNow(() => clock);
  await user("reader");
  await user("author");
  await post("p1", "author");
});

describe("recordReading — a sitting that counts", () => {
  it("writes one ledger row and one progress row for the signed-in reader", async () => {
    stub.session = "s_reader";
    await recordReading({ postId: "p1", depth: 0.97, dwellMs: 260_000, wordCount: WORDS });

    expect(await events()).toEqual([
      {
        user_id: "reader",
        post_id: "p1",
        kind: "deep_read",
        depth: 0.97,
        dwell_ms: 260_000,
        word_count: WORDS,
        created_at: BASE,
      },
    ]);
    expect(await progress()).toEqual([
      {
        user_id: "reader",
        post_id: "p1",
        depth: 0.97,
        dwell_ms: 260_000,
        finished: 1,
        updated_at: BASE,
      },
    ]);
  });

  it("stores the class the shared arbiter chose, not one the caller asked for", async () => {
    stub.session = "s_reader";
    // Past the partial floors and short of the read floors on both axes.
    await recordReading({ postId: "p1", depth: 0.5, dwellMs: 0.3 * EXPECTED_MS, wordCount: WORDS });
    const [row] = await events();
    expect(row.kind).toBe("partial");
    // A partial is not finishing it, so the piece stays on "continue reading".
    expect((await progress())[0].finished).toBe(0);
  });

  it("keeps an unlisted piece, whose URL is the permission to read it", async () => {
    await post("u1", "author", "unlisted");
    stub.session = "s_reader";
    await recordReading({ postId: "u1", depth: 1, dwellMs: EXPECTED_MS, wordCount: WORDS });
    expect((await events()).map((e) => e.post_id)).toEqual(["u1"]);
  });

  it("ignores the word count the client sent and normalizes against the stored one", async () => {
    stub.session = "s_reader";
    // A forged `wordCount: 1` claims 250ms of expected reading, which would make
    // a one-second scroll-past a deep read of a 1,200-word piece.
    await recordReading({ postId: "p1", depth: 1, dwellMs: 1_000, wordCount: 1 });

    const [row] = await events();
    expect(row.kind).toBe("glance");
    expect(row.word_count).toBe(WORDS);
    expect((await progress())[0].finished).toBe(0);
  });

  it("holds one reader's sitting apart from another's on the same piece and hour", async () => {
    stub.session = "s_reader";
    await recordReading({ postId: "p1", depth: 1, dwellMs: EXPECTED_MS, wordCount: WORDS });
    await user("stranger");
    stub.session = "s_stranger";
    await recordReading({ postId: "p1", depth: 0.3, dwellMs: 70_000, wordCount: WORDS });

    const rows = await events();
    expect(rows.map((e) => [e.user_id, e.kind])).toEqual([
      ["reader", "deep_read"],
      ["stranger", "partial"],
    ]);
  });
});

describe("recordReading — who may leave a trace", () => {
  it("records nothing at all for a signed-out visitor", async () => {
    await recordReading({ postId: "p1", depth: 1, dwellMs: EXPECTED_MS, wordCount: WORDS });
    await assertNothingRecorded();
  });

  it("records nothing for a session cookie that names no session", async () => {
    stub.session = "s_ghost";
    await recordReading({ postId: "p1", depth: 1, dwellMs: EXPECTED_MS, wordCount: WORDS });
    await assertNothingRecorded();
  });

  // Proofreading is not taste: an author's own passes would train the feed on
  // their own back catalogue.
  it("never records an author reading their own piece", async () => {
    stub.session = "s_author";
    await recordReading({ postId: "p1", depth: 1, dwellMs: EXPECTED_MS, wordCount: WORDS });
    await assertNothingRecorded();
  });

  it("never records someone else's draft", async () => {
    await post("d1", "author", "draft");
    stub.session = "s_reader";
    await recordReading({ postId: "d1", depth: 1, dwellMs: EXPECTED_MS, wordCount: WORDS });
    await assertNothingRecorded();
  });

  it("records nothing for a piece that does not exist, or for no piece at all", async () => {
    stub.session = "s_reader";
    await recordReading({ postId: "nope", depth: 1, dwellMs: EXPECTED_MS, wordCount: WORDS });
    await recordReading({ postId: "", depth: 1, dwellMs: EXPECTED_MS, wordCount: WORDS });
    await assertNothingRecorded();
  });
});

describe("recordReading — a sample is a claim, not a measurement", () => {
  it("clamps a forged depth of 99 and a forged dwell of 10^9 before they land", async () => {
    stub.session = "s_reader";
    await recordReading({ postId: "p1", depth: 99, dwellMs: 1e9, wordCount: WORDS });

    const [event] = await events();
    expect(event.depth).toBe(1);
    expect(event.dwell_ms).toBe(MAX_DWELL_MS);
    const [row] = await progress();
    expect(row.depth).toBe(1);
    expect(row.dwell_ms).toBe(MAX_DWELL_MS);
  });

  it("gives a negative depth or dwell no credit", async () => {
    stub.session = "s_reader";
    await recordReading({ postId: "p1", depth: -5, dwellMs: -1e6, wordCount: WORDS });

    const [event] = await events();
    expect(event).toMatchObject({ kind: "glance", depth: 0, dwell_ms: 0 });
    expect((await progress())[0]).toMatchObject({ depth: 0, dwell_ms: 0, finished: 0 });
  });

  it("gives non-finite numbers no credit rather than storing them", async () => {
    stub.session = "s_reader";
    await recordReading({ postId: "p1", depth: NaN, dwellMs: Infinity, wordCount: WORDS });

    const [event] = await events();
    expect(event).toMatchObject({ kind: "glance", depth: 0, dwell_ms: 0 });
    expect((await progress())[0]).toMatchObject({ depth: 0, dwell_ms: 0 });
  });

  it("rounds a fractional dwell to the integer column it goes into", async () => {
    stub.session = "s_reader";
    await recordReading({ postId: "p1", depth: 0.5, dwellMs: 90_000.6, wordCount: WORDS });
    expect((await events())[0].dwell_ms).toBe(90_001);
  });
});

describe("recordReading — the 30s heartbeat", () => {
  /** What the beacon actually sends: cumulative depth and dwell, every 30s. */
  async function heartbeats(samples: Array<[number, number]>) {
    for (const [depth, dwellMs] of samples) {
      await recordReading({ postId: "p1", depth, dwellMs, wordCount: WORDS });
      clock += 30_000;
    }
  }

  it("keeps one ledger row for the sitting rather than one per tick", async () => {
    stub.session = "s_reader";
    await heartbeats([
      [0.2, 30_000],
      [0.45, 60_000],
      [0.7, 120_000],
      [0.85, 200_000],
      [0.97, 260_000],
    ]);

    const rows = await events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "deep_read",
      depth: 0.97,
      dwell_ms: 260_000,
      // The row carries the time of the last heartbeat, not the first.
      created_at: BASE + 4 * 30_000,
    });
    expect(await progress()).toHaveLength(1);
  });

  it("opens a new row when the reader comes back in a later hour", async () => {
    stub.session = "s_reader";
    await recordReading({ postId: "p1", depth: 0.5, dwellMs: 90_000, wordCount: WORDS });
    clock = BASE + HOUR;
    await recordReading({ postId: "p1", depth: 0.98, dwellMs: 280_000, wordCount: WORDS });

    const rows = await events();
    expect(rows.map((e) => [e.kind, e.created_at])).toEqual([
      ["partial", BASE],
      ["deep_read", BASE + HOUR],
    ]);
    // Progress is still one row per reader and piece, however many sittings.
    expect(await progress()).toHaveLength(1);
  });

  // A reader who scrolls back to the top mid-chapter emits a smaller depth. The
  // sitting's signal only ever grows, so the row must not follow it down.
  it("does not let a later, weaker sample retreat the sitting's depth or dwell", async () => {
    stub.session = "s_reader";
    await recordReading({ postId: "p1", depth: 0.97, dwellMs: 260_000, wordCount: WORDS });
    clock += 30_000;
    await recordReading({ postId: "p1", depth: 0.1, dwellMs: 1_000, wordCount: WORDS });

    const [event] = await events();
    expect(event.depth).toBe(0.97);
    expect(event.dwell_ms).toBe(260_000);
    const [row] = await progress();
    expect(row.depth).toBe(0.97);
    expect(row.dwell_ms).toBe(260_000);
  });

  it("never unsets finished once the piece has been finished", async () => {
    stub.session = "s_reader";
    await recordReading({ postId: "p1", depth: 0.97, dwellMs: 260_000, wordCount: WORDS });
    expect((await progress())[0].finished).toBe(1);

    // A glance in the same sitting, then a glance in a later hour, then a
    // reread of the opening days later. None of them is an unfinishing.
    clock += 30_000;
    await recordReading({ postId: "p1", depth: 0.05, dwellMs: 500, wordCount: WORDS });
    expect((await progress())[0].finished).toBe(1);

    clock = BASE + HOUR;
    await recordReading({ postId: "p1", depth: 0.05, dwellMs: 500, wordCount: WORDS });
    expect((await progress())[0].finished).toBe(1);

    clock = BASE + 72 * HOUR;
    await recordReading({ postId: "p1", depth: 0.3, dwellMs: 70_000, wordCount: WORDS });
    const [row] = await progress();
    expect(row.finished).toBe(1);
    expect(row.updated_at).toBe(BASE + 72 * HOUR);
  });

  it("stamps every row with the pinned clock and nothing from the sample", async () => {
    stub.session = "s_reader";
    clock = BASE + 12 * HOUR;
    await recordReading({ postId: "p1", depth: 0.5, dwellMs: 90_000, wordCount: WORDS });
    const row = await one<{ created_at: number }>("SELECT created_at FROM reading_events");
    expect(row?.created_at).toBe(BASE + 12 * HOUR);
  });
});
