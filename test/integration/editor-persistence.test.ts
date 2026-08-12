import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, one, run, __setNow } from "@/lib/db";
import { withTestDb } from "../helpers/db";

/**
 * §4.2's server half, end to end against a real database: the version check that
 * turns two tabs into a question instead of a silent overwrite, and the revision
 * history that is the last way back when it was answered wrongly.
 *
 * `next/headers` is the only mock with behaviour in it. `currentUser()` resolves
 * the session out of this file's own database, so every ownership check in every
 * action below actually runs.
 *
 * What is not reachable from here, and is named in the handoff rather than
 * quietly skipped: the client half — the 300ms mirror, the 1200ms debounce, the
 * 30s checkpoint, the backoff ladder, the recovery bar and `beforeunload` — all
 * of which need a DOM this suite does not have. The parts of that half that
 * could be made pure were, and are tested in `test/unit/draft-store.test.ts`.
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

const { docRevisionBody, docRevisions, restoreDocRevision, saveDoc, deleteDoc } = await import(
  "@/app/actions"
);
const { REVISION_MIN_DIFF, REVISION_RETAIN, REVISION_MAX_AGE_MS, pruneRevisions, snapshotDoc } =
  await import("@/lib/revisions");

withTestDb();

const BASE = 1_700_000_000_000;
const FAR_FUTURE = 4_000_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

let clock = BASE;
const tick = (ms = 1_000) => {
  clock += ms;
  return clock;
};

/** Successive drafts, each 360 characters further on than the last — well over
    the gate, so every one of them is guaranteed its own snapshot. */
const paragraph = (n: number) => "scene ".repeat(60 * (n + 1));

async function user(id: string) {
  await run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    id, id, "x", "", 1,
  );
  await run(
    "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?)",
    `s_${id}`, id, 1, 1, FAR_FUTURE,
  );
  await run("INSERT INTO projects (id, owner_id, title, created_at) VALUES (?,?,?,?)",
    `pr_${id}`, id, `${id}'s desk`, BASE);
}

async function doc(id: string, ownerId: string, body = "") {
  await run(
    `INSERT INTO docs (id, project_id, parent_id, title, body, position, is_note, created_at,
                       updated_at, version)
     VALUES (?,?,NULL,?,?,0,0,?,?,0)`,
    id, `pr_${ownerId}`, "Chapter One", body, BASE, BASE,
  );
}

const docRow = () =>
  one<{ title: string; body: string; version: number; updated_at: number }>(
    "SELECT title, body, version, updated_at FROM docs WHERE id = 'd_one'",
  );

const revisionCount = async (docId = "d_one") =>
  (await one<{ n: number }>("SELECT COUNT(*) AS n FROM doc_revisions WHERE doc_id = ?", docId))!.n;

beforeEach(async () => {
  clock = BASE;
  __setNow(() => clock);
  stub.session = "s_olive";
  await user("olive");
  await user("mallory");
  await doc("d_one", "olive");
});

describe("the version check rides the write (§4.2)", () => {
  it("advances the version by one on every clean save", async () => {
    expect(await saveDoc("d_one", "Chapter One", "first", 0)).toMatchObject({ ok: true, version: 1 });
    expect(await saveDoc("d_one", "Chapter One", "second", 1)).toMatchObject({ ok: true, version: 2 });
    expect(await docRow()).toMatchObject({ body: "second", version: 2 });
  });

  it("refuses a stale write and hands back the server's own body", async () => {
    // Two tabs on one chapter. The second holds a `baseVersion` from before the
    // first tab's save, which is the ordinary case rather than the exotic one.
    await saveDoc("d_one", "Chapter One", "what the other tab wrote", 0);
    const stale = await saveDoc("d_one", "Chapter One", "what this tab wrote", 0);

    expect(stale).toEqual({
      ok: false,
      reason: "conflict",
      server: {
        title: "Chapter One",
        body: "what the other tab wrote",
        version: 1,
        savedAt: BASE,
      },
    });
    // The refusal is the whole point: nothing was overwritten.
    expect(await docRow()).toMatchObject({ body: "what the other tab wrote", version: 1 });
  });

  it("lets the conflict be settled by re-saving against the version it was told", async () => {
    await saveDoc("d_one", "Chapter One", "theirs", 0);
    const stale = await saveDoc("d_one", "Chapter One", "mine", 0);
    expect(stale.ok).toBe(false);
    if (stale.ok || stale.reason !== "conflict") throw new Error("expected a conflict");

    expect(await saveDoc("d_one", "Chapter One", "mine", stale.server.version)).toMatchObject({
      ok: true,
      version: 2,
    });
    expect(await docRow()).toMatchObject({ body: "mine", version: 2 });
  });

  it("tells an expired session apart from a document that is not yours", async () => {
    stub.session = null;
    expect(await saveDoc("d_one", "t", "b", 0)).toEqual({ ok: false, reason: "auth" });
    stub.session = "s_mallory";
    expect(await saveDoc("d_one", "t", "b", 0)).toEqual({ ok: false, reason: "forbidden" });
    // Neither of them touched the row, and neither of them counts as a save.
    expect(await docRow()).toMatchObject({ body: "", version: 0 });
  });

  it("keeps the blank line a writer just made room with", async () => {
    // `normalizeBody(…, { trim: false })` exists for exactly this: autosave fires
    // while someone is typing, and trimming would delete the paragraph break
    // they were in the middle of making.
    await saveDoc("d_one", "Chapter One", "a line\n\n", 0);
    expect((await docRow())!.body).toBe("a line\n\n");
  });

  it("reports a body it had to cut down rather than calling it saved", async () => {
    const enormous = "x".repeat(500_001);
    const res = await saveDoc("d_one", "Chapter One", enormous, 0);
    expect(res).toMatchObject({ ok: true, truncated: true });
    expect((await docRow())!.body).toHaveLength(500_000);
  });
});

describe("revision snapshots and the 200-character gate (§4.3)", () => {
  it("snapshots the first save that carries more than the gate, and not a smaller one", async () => {
    await saveDoc("d_one", "Chapter One", "x".repeat(REVISION_MIN_DIFF), 0);
    expect(await revisionCount()).toBe(0);

    await saveDoc("d_one", "Chapter One", "x".repeat(REVISION_MIN_DIFF + 1), 1);
    expect(await revisionCount()).toBe(1);
  });

  it("measures against the newest snapshot, not the previous save", async () => {
    // The rule that makes the gate worth having. A hundred consecutive
    // fifty-character edits never cross 200 measured save-to-save, and an
    // afternoon of work would leave no history at all.
    let version = 0;
    let body = "";
    for (let i = 0; i < 6; i++) {
      body += "y".repeat(50);
      const res = await saveDoc("d_one", "Chapter One", body, version);
      if (!res.ok) throw new Error("save refused");
      version = res.version;
    }
    // 300 characters of drift from the empty base, in fifty-character steps.
    expect(await revisionCount()).toBeGreaterThan(0);
  });

  it("stores the title beside the body", async () => {
    await saveDoc("d_one", "The Cold Coast", paragraph(1), 0);
    const rows = await all<{ title: string; word_count: number }>(
      "SELECT title, word_count FROM doc_revisions WHERE doc_id = 'd_one'",
    );
    expect(rows).toHaveLength(1);
    // Restoring a body under a title renamed two days later would hand the
    // writer a scene labelled as something else.
    expect(rows[0].title).toBe("The Cold Coast");
    expect(rows[0].word_count).toBeGreaterThan(0);
  });

  it("lists a document's history newest first, without the bodies", async () => {
    for (let i = 0; i < 3; i++) {
      __setNow(() => tick(60_000));
      await saveDoc("d_one", "Chapter One", paragraph(i), i);
    }
    const res = await docRevisions("d_one");
    expect(res.ok).toBe(true);
    expect(res.revisions).toHaveLength(3);
    expect(res.revisions.map((r) => r.created_at)).toEqual(
      [...res.revisions.map((r) => r.created_at)].sort((a, b) => b - a),
    );
    expect(res.revisions[0]).not.toHaveProperty("body");

    const body = await docRevisionBody("d_one", res.revisions[0].id);
    expect(body).toMatchObject({ ok: true, body: paragraph(2) });
  });

  it("will not read a revision through the wrong document's id", async () => {
    await saveDoc("d_one", "Chapter One", paragraph(1), 0);
    const [rev] = (await docRevisions("d_one")).revisions;
    await doc("d_two", "olive");
    expect(await docRevisionBody("d_two", rev.id)).toEqual({ ok: false });
  });
});

describe("retention (§4.3)", () => {
  it("keeps the newest fifty per document and drops the rest", async () => {
    for (let i = 0; i < REVISION_RETAIN + 12; i++) {
      await snapshotDoc("d_one", "Chapter One", `body ${i}`, tick());
    }
    expect(await revisionCount()).toBe(REVISION_RETAIN);
    const kept = await all<{ body: string }>(
      "SELECT body FROM doc_revisions WHERE doc_id = 'd_one' ORDER BY created_at ASC LIMIT 1",
    );
    expect(kept[0].body).toBe(`body ${12}`);
  });

  it("counts per document rather than across the platform", async () => {
    await doc("d_two", "olive");
    for (let i = 0; i < REVISION_RETAIN + 5; i++) {
      await snapshotDoc("d_one", "Chapter One", `one ${i}`, tick());
    }
    await snapshotDoc("d_two", "Chapter Two", "two", tick());
    expect(await revisionCount("d_one")).toBe(REVISION_RETAIN);
    expect(await revisionCount("d_two")).toBe(1);
  });

  it("sweeps anything past ninety days, and leaves the document itself alone", async () => {
    await saveDoc("d_one", "Chapter One", "the current text", 0);
    // Straddling the horizon by a day either side, so the test is about the
    // ninety days rather than about a year being obviously old.
    await run(
      `INSERT INTO doc_revisions (id, doc_id, title, word_count, created_at, body)
       VALUES ('rev_old', 'd_one', 'Chapter One', 2, ?, 'past the horizon')`,
      BASE - REVISION_MAX_AGE_MS - DAY,
    );
    await run(
      `INSERT INTO doc_revisions (id, doc_id, title, word_count, created_at, body)
       VALUES ('rev_recent', 'd_one', 'Chapter One', 2, ?, 'just inside it')`,
      BASE - REVISION_MAX_AGE_MS + DAY,
    );

    await pruneRevisions("d_one", BASE);

    expect((await all<{ id: string }>("SELECT id FROM doc_revisions")).map((r) => r.id)).toEqual([
      "rev_recent",
    ]);
    // A document whose whole history aged out looks like one that was never
    // snapshotted — which is acceptable precisely because `docs.body` is
    // untouched by either prune.
    expect((await docRow())!.body).toBe("the current text");
  });

  it("takes the history with the document when the document goes", async () => {
    await snapshotDoc("d_one", "Chapter One", "something", tick());
    expect(await revisionCount()).toBe(1);
    await deleteDoc("d_one");
    expect(await revisionCount()).toBe(0);
  });
});

describe("restore is an append, never an overwrite (§4.3)", () => {
  it("puts the earlier body back and leaves the one it replaced in the history", async () => {
    const first = paragraph(1);
    const second = paragraph(2);
    __setNow(() => tick(60_000));
    await saveDoc("d_one", "Chapter One", first, 0);
    __setNow(() => tick(60_000));
    await saveDoc("d_one", "A Different Title", second, 1);

    const history = (await docRevisions("d_one")).revisions;
    const target = history.find((r) => r.title === "Chapter One")!;

    __setNow(() => tick(60_000));
    const res = await restoreDocRevision("d_one", target.id, 2);
    expect(res).toMatchObject({ ok: true, title: "Chapter One", body: first, version: 3 });
    expect(await docRow()).toMatchObject({ title: "Chapter One", body: first, version: 3 });

    // The state restored *away from* is itself a revision a moment later, which
    // is what makes the button safe to press: an accidental restore is undone by
    // restoring the row it just created.
    const after = (await docRevisions("d_one")).revisions;
    const back = await docRevisionBody("d_one", after[0].id);
    expect(back).toMatchObject({ ok: true, body: second });
  });

  it("snapshots the way back even when the difference is under the autosave gate", async () => {
    await snapshotDoc("d_one", "Chapter One", "an earlier line", tick());
    await run("UPDATE docs SET body = 'an earlier lines', version = 1 WHERE id = 'd_one'");
    const [rev] = (await docRevisions("d_one")).revisions;

    const res = await restoreDocRevision("d_one", rev.id, 1);
    expect(res.ok).toBe(true);
    const bodies = (await all<{ body: string }>("SELECT body FROM doc_revisions")).map((r) => r.body);
    expect(bodies).toContain("an earlier lines");
  });

  it("refuses a stale restore rather than clobbering, exactly as a save does", async () => {
    await saveDoc("d_one", "Chapter One", paragraph(1), 0);
    const [rev] = (await docRevisions("d_one")).revisions;
    await saveDoc("d_one", "Chapter One", "someone else's newer text", 1);

    const res = await restoreDocRevision("d_one", rev.id, 1);
    expect(res).toMatchObject({ ok: false, reason: "conflict" });
    expect((await docRow())!.body).toBe("someone else's newer text");
  });

  it("refuses a revision id that belongs to another writer's document", async () => {
    await doc("d_mal", "mallory");
    await snapshotDoc("d_mal", "Theirs", "their words", tick());
    const [rev] = await all<{ id: string }>("SELECT id FROM doc_revisions WHERE doc_id = 'd_mal'");

    expect(await restoreDocRevision("d_one", rev.id, 0)).toEqual({ ok: false, reason: "missing" });
    stub.session = "s_mallory";
    expect(await restoreDocRevision("d_one", rev.id, 0)).toEqual({ ok: false, reason: "forbidden" });
    expect((await docRow())!.version).toBe(0);
  });

  it("keeps history unreadable to anyone but its owner", async () => {
    await snapshotDoc("d_one", "Chapter One", "private words", tick());
    const [rev] = (await docRevisions("d_one")).revisions;
    stub.session = "s_mallory";
    expect(await docRevisions("d_one")).toEqual({ ok: false, revisions: [] });
    expect(await docRevisionBody("d_one", rev.id)).toEqual({ ok: false });
    stub.session = null;
    expect(await docRevisions("d_one")).toEqual({ ok: false, revisions: [] });
    expect(await docRevisionBody("d_one", rev.id)).toEqual({ ok: false });
  });
});
