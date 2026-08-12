import { describe, expect, it, vi } from "vitest";
import { all, run, __setNow } from "@/lib/db";
import { feedPage } from "@/lib/candidates";
import { withTestDb } from "../helpers/db";
import {
  FIXED_NOW,
  HOUR,
  ago,
  seedFollow,
  seedPost,
  seedReaderProfile,
  seedStats,
  seedUser,
} from "../fixtures/ledger";

/**
 * §3.7's "not interested" and "show me less", against the `feed_seen` horizon
 * `lib/candidates.ts` reads them back through.
 *
 * The action's authorisation runs for real — `currentUser()` resolves the
 * session out of the test database — so only the cookie jar is mocked.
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

const { dismissPost, moreFeed } = await import("@/app/actions");

withTestDb();

const FAR_FUTURE = 4_000_000_000_000;
const shown = (page: { items: { post: { id: string } }[] }) => page.items.map((i) => i.post.id);

async function signedInReader() {
  await seedUser("reader");
  await run(
    "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?)",
    "s_reader", "reader", 1, 1, FAR_FUTURE,
  );
  stub.session = "s_reader";
  await seedReaderProfile("reader", { signalMass: 80 });
}

describe("§3.7's dismissal, read back through `feed_seen`", () => {
  it("takes a piece off the next page", async () => {
    __setNow(() => FIXED_NOW);
    await signedInReader();
    await seedUser("writer");
    await seedFollow("reader", "writer");
    await seedPost("p1", { author: "writer", publishedAt: ago(HOUR) });
    await seedStats("p1", { reads: 40, finishes: 30 });

    expect(shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW))).toEqual(["p1"]);
    await dismissPost("p1", "none", "/");
    expect(shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW))).toEqual([]);
  });

  /**
   * The horizon is 24 hours, so a piece dismissed yesterday is offered again
   * today — that is the design, and `dismissPost` is the lighter of §3.7's two
   * controls. What is not the design is the *second* dismissal doing nothing.
   */
  it("takes it off again when the reader dismisses it a second time", async () => {
    const yesterday = FIXED_NOW - 30 * HOUR;
    __setNow(() => yesterday);
    await signedInReader();
    await seedUser("writer");
    await seedFollow("reader", "writer");
    await seedPost("p1", { author: "writer", publishedAt: ago(31 * HOUR) });
    await seedStats("p1", { reads: 40, finishes: 30 });

    await dismissPost("p1", "none", "/");
    expect(shown(await feedPage({ view: "foryou" }, "reader", yesterday))).toEqual([]);

    // A day and a bit later the horizon has passed and the piece comes back,
    // exactly as §3.2's 24-hour sweep intends.
    __setNow(() => FIXED_NOW);
    expect(shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW))).toEqual(["p1"]);

    // The reader says "not interested" a second time. It must take effect on
    // the next page, for the same reason the first one did.
    await dismissPost("p1", "none", "/");
    expect(shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW))).toEqual([]);
    // The cause, named so the failure points at it: `INSERT OR IGNORE` leaves
    // yesterday's `seen_at` in place, and `hardFilters()` reads `feed_seen`
    // with a 24-hour horizon, so the row it just wrote is already expired.
    expect(
      await all<{ seen_at: number }>("SELECT seen_at FROM feed_seen WHERE post_id = 'p1'"),
    ).toEqual([{ seen_at: FIXED_NOW }]);
  });
});

describe("§3.8 invariant 2 — a piece already shown this session does not come back", () => {
  /**
   * `moreFeed()` is the one writer of `feed_seen`, and the reason it writes
   * there rather than at render time is so that a reader who reloads is not
   * handed the rows they have already paged past. That only holds if the write
   * lands: `INSERT OR IGNORE` against a row left over from a previous sitting
   * keeps the old `seen_at`, and `hardFilters()`'s 24-hour horizon then reads
   * the row the reader just made as one that expired yesterday.
   */
  it("honours the ids the browser reports, even for a piece seen in an earlier sitting", async () => {
    const yesterday = FIXED_NOW - 30 * HOUR;
    __setNow(() => yesterday);
    await signedInReader();
    await seedUser("writer");
    await seedFollow("reader", "writer");
    for (const id of ["p1", "p2"]) {
      await seedPost(id, { author: "writer", publishedAt: ago(31 * HOUR) });
      await seedStats(id, { reads: 40, finishes: 30 });
    }

    // An earlier sitting: the browser reports p1 as shown, and `moreFeed()`
    // files it.
    await moreFeed({ view: "foryou", shown: ["p1"] });
    expect(
      (await all<{ post_id: string }>("SELECT post_id FROM feed_seen")).map((r) => r.post_id),
    ).toEqual(["p1"]);

    // Today. The horizon has passed, so p1 is offered again — correct — and
    // this sitting's first page shows it.
    __setNow(() => FIXED_NOW);
    const first = shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW));
    expect(first).toContain("p1");

    // The reader pages on. The browser names p1 as already shown, exactly as
    // `FeedStream` does, so it must not be handed back on a later render of
    // this same sitting.
    await moreFeed({ view: "foryou", shown: first });
    expect(shown(await feedPage({ view: "foryou" }, "reader", FIXED_NOW))).not.toContain("p1");
  });
});
