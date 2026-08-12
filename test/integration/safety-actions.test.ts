import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, one, run, __setNow } from "@/lib/db";
import { withTestDb } from "../helpers/db";

/**
 * §2.5's mutations against a real database: blocking, muting, reporting, and
 * the moderation queue's gate.
 *
 * `next/headers` is the only mock with behaviour in it — the cookie jar is how
 * a test says who is signed in — so every authorisation check in these actions
 * runs for real: `currentUser()` resolves the session out of this database, and
 * the moderator check re-reads `users.is_moderator` from the row.
 */
const stub = vi.hoisted(() => ({ session: null as string | null }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      stub.session && name === "inscription_session" ? { name, value: stub.session } : undefined,
    set: () => {},
    delete: () => {},
  }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {}, notFound: () => {} }));

const { addComment, resolveReport, submitReport, toggleBlock, toggleFollow, toggleMute, toggleReaction } =
  await import("@/app/actions");

withTestDb();

const NOW = 1_700_000_000_000;
const FAR_FUTURE = 4_000_000_000_000;

async function user(id: string, isModerator = 0) {
  await run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at, is_moderator) VALUES (?,?,?,?,?,?)",
    id, id, "x", "", 1, isModerator,
  );
  await run(
    "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?)",
    `s_${id}`, id, 1, 1, FAR_FUTURE,
  );
}

const post = (id: string, authorId: string, visibility = "public") =>
  run(
    `INSERT INTO posts (id, author_id, title, body, note, genre, visibility, comments_enabled,
                        word_count, published_at, created_at, updated_at)
     VALUES (?,?,?,?,'','fiction',?,1,900,1,1,1)`,
    id, authorId, `Story ${id}`, "words", visibility,
  );

const comments = () => all<{ author_id: string; body: string }>("SELECT author_id, body FROM comments");
const reports = () =>
  all<{ id: string; target_type: string; target_id: string; status: string; reason: string }>(
    "SELECT id, target_type, target_id, status, reason FROM reports ORDER BY created_at",
  );

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

beforeEach(async () => {
  stub.session = null;
  __setNow(() => NOW);
  await user("reader");
  await user("writer");
  await user("mod", 1);
  await post("p1", "writer");
});

describe("blocking", () => {
  it("writes one row, and dropping it is the same control again", async () => {
    stub.session = "s_reader";
    await toggleBlock("writer", "/u/writer");
    expect(await all("SELECT * FROM blocks")).toHaveLength(1);
    await toggleBlock("writer", "/u/writer");
    expect(await all("SELECT * FROM blocks")).toHaveLength(0);
  });

  it("does nothing at all for a signed-out visitor", async () => {
    await toggleBlock("writer", "/u/writer");
    expect(await all("SELECT * FROM blocks")).toHaveLength(0);
  });

  it("refuses to block yourself, or an account that does not exist", async () => {
    stub.session = "s_reader";
    await toggleBlock("reader", "/u/reader");
    await toggleBlock("nobody", "/u/nobody");
    expect(await all("SELECT * FROM blocks")).toHaveLength(0);
  });

  it("drops any follow in either direction, and refuses a new one", async () => {
    stub.session = "s_reader";
    await toggleFollow("writer", "/u/writer");
    stub.session = "s_writer";
    await toggleFollow("reader", "/u/reader");
    expect(await all("SELECT * FROM follows")).toHaveLength(2);

    stub.session = "s_reader";
    await toggleBlock("writer", "/u/writer");
    expect(await all("SELECT * FROM follows")).toHaveLength(0);

    await toggleFollow("writer", "/u/writer");
    expect(await all("SELECT * FROM follows")).toHaveLength(0);
    // And the blocked party cannot follow their way back either.
    stub.session = "s_writer";
    await toggleFollow("reader", "/u/reader");
    expect(await all("SELECT * FROM follows")).toHaveLength(0);
  });

  it("stops the blocked person replying, whichever of them filed it", async () => {
    stub.session = "s_reader";
    await toggleBlock("writer", "/u/writer");

    stub.session = "s_writer";
    // The blocker's own piece, replied to by the person they blocked.
    await post("p2", "reader");
    const refused = await addComment({}, form({ postId: "p2", body: "hello" }));
    expect(refused.error).toBeTruthy();
    expect(await comments()).toEqual([]);

    // And the blocker cannot reply to the blocked writer's piece either.
    stub.session = "s_reader";
    const alsoRefused = await addComment({}, form({ postId: "p1", body: "hello" }));
    expect(alsoRefused.error).toBeTruthy();
    expect(await comments()).toEqual([]);
  });

  it("stops a blocked person replying under a third party's piece", async () => {
    await user("stranger");
    await post("p3", "stranger");
    stub.session = "s_reader";
    await addComment({}, form({ postId: "p3", body: "mine" }));
    const [root] = await all<{ id: string }>("SELECT id FROM comments");

    stub.session = "s_writer";
    await toggleBlock("reader", "/u/reader");
    const refused = await addComment({}, form({ postId: "p3", parentId: root.id, body: "reply" }));
    expect(refused.error).toBeTruthy();
    expect(await comments()).toHaveLength(1);

    // A remark on the same piece that answers nobody in particular is fine:
    // the block is between two people, not a ban from a thread.
    const allowed = await addComment({}, form({ postId: "p3", body: "top level" }));
    expect(allowed.error).toBeUndefined();
  });

  it("stops a reaction, which is a quieter message to the same person", async () => {
    stub.session = "s_reader";
    await toggleBlock("writer", "/u/writer");
    await toggleReaction("p1", "held", "/s/p1");
    expect(await all("SELECT * FROM reactions")).toHaveLength(0);
  });
});

describe("muting", () => {
  it("stores only the three kinds, lowercased", async () => {
    stub.session = "s_reader";
    await toggleMute("tag", "  Grimdark  ", "/s/p1");
    await toggleMute("author", "writer", "/s/p1");
    await toggleMute("everything", "writer", "/s/p1");
    const rows = await all<{ kind: string; value: string }>(
      "SELECT kind, value FROM mutes ORDER BY kind",
    );
    expect(rows).toEqual([
      { kind: "author", value: "writer" },
      { kind: "tag", value: "grimdark" },
    ]);
  });

  it("is the same control twice over", async () => {
    stub.session = "s_reader";
    await toggleMute("tag", "grimdark", "/s/p1");
    await toggleMute("tag", "grimdark", "/s/p1");
    expect(await all("SELECT * FROM mutes")).toHaveLength(0);
  });

  it("refuses to mute the reader themselves, and refuses a signed-out caller", async () => {
    stub.session = "s_reader";
    await toggleMute("author", "reader", "/s/p1");
    stub.session = null;
    await toggleMute("tag", "grimdark", "/s/p1");
    expect(await all("SELECT * FROM mutes")).toHaveLength(0);
  });
});

describe("reporting", () => {
  it("files one open report against a piece", async () => {
    stub.session = "s_reader";
    const state = await submitReport({}, form({
      targetType: "post", targetId: "p1", reason: "spam", detail: "  bought followers  ",
    }));
    expect(state.message).toBeTruthy();
    const [row] = await reports();
    expect(row).toMatchObject({ target_type: "post", target_id: "p1", status: "open", reason: "spam" });
    const detail = await one<{ detail: string }>("SELECT detail FROM reports");
    expect(detail?.detail).toBe("bought followers");
  });

  it("refuses a signed-out reporter, an unknown reason, and an unknown target type", async () => {
    await submitReport({}, form({ targetType: "post", targetId: "p1", reason: "spam" }));
    stub.session = "s_reader";
    await submitReport({}, form({ targetType: "post", targetId: "p1", reason: "because" }));
    await submitReport({}, form({ targetType: "series", targetId: "p1", reason: "spam" }));
    expect(await reports()).toEqual([]);
  });

  it("refuses a target that does not exist, or that the reporter may not read", async () => {
    await post("d1", "writer", "draft");
    stub.session = "s_reader";
    await submitReport({}, form({ targetType: "post", targetId: "ghost", reason: "spam" }));
    await submitReport({}, form({ targetType: "post", targetId: "d1", reason: "spam" }));
    await submitReport({}, form({ targetType: "comment", targetId: "ghost", reason: "spam" }));
    await submitReport({}, form({ targetType: "user", targetId: "ghost", reason: "spam" }));
    expect(await reports()).toEqual([]);
  });

  it("refuses to report your own work, or yourself", async () => {
    stub.session = "s_writer";
    await submitReport({}, form({ targetType: "post", targetId: "p1", reason: "spam" }));
    await submitReport({}, form({ targetType: "user", targetId: "writer", reason: "spam" }));
    expect(await reports()).toEqual([]);
  });

  it("keeps one open report per person per target", async () => {
    stub.session = "s_reader";
    await submitReport({}, form({ targetType: "post", targetId: "p1", reason: "spam" }));
    const second = await submitReport({}, form({ targetType: "post", targetId: "p1", reason: "hate" }));
    expect(second.message).toContain("already");
    expect(await reports()).toHaveLength(1);
  });

  it("tells the reported party nothing until a moderator acts", async () => {
    stub.session = "s_reader";
    await submitReport({}, form({ targetType: "post", targetId: "p1", reason: "spam" }));
    expect(await all("SELECT * FROM notifications")).toEqual([]);
  });
});

describe("the moderation queue", () => {
  beforeEach(async () => {
    stub.session = "s_reader";
    await submitReport({}, form({ targetType: "post", targetId: "p1", reason: "spam" }));
  });

  it("will not be closed by someone who is not a moderator", async () => {
    const [report] = await reports();
    stub.session = "s_reader";
    await resolveReport(report.id, "resolved");
    stub.session = "s_writer";
    await resolveReport(report.id, "dismissed");
    stub.session = null;
    await resolveReport(report.id, "resolved");
    expect((await reports())[0].status).toBe("open");
    expect(await all("SELECT * FROM notifications")).toEqual([]);
  });

  it("notifies the author only once action has been taken", async () => {
    const [report] = await reports();
    stub.session = "s_mod";
    await resolveReport(report.id, "resolved");

    expect((await reports())[0].status).toBe("resolved");
    const resolution = await one<{ resolver_id: string; resolved_at: number }>(
      "SELECT resolver_id, resolved_at FROM reports",
    );
    expect(resolution).toMatchObject({ resolver_id: "mod", resolved_at: NOW });
    const notes = await all<{ user_id: string; kind: string; post_id: string }>(
      "SELECT user_id, kind, post_id FROM notifications",
    );
    expect(notes).toEqual([{ user_id: "writer", kind: "moderation", post_id: "p1" }]);
  });

  it("tells nobody when a complaint is dismissed", async () => {
    const [report] = await reports();
    stub.session = "s_mod";
    await resolveReport(report.id, "dismissed");
    expect((await reports())[0].status).toBe("dismissed");
    expect(await all("SELECT * FROM notifications")).toEqual([]);
  });

  it("closes a report whose target has since been deleted", async () => {
    await run("DELETE FROM posts WHERE id = ?", "p1");
    const [report] = await reports();
    stub.session = "s_mod";
    await resolveReport(report.id, "resolved");
    // The record of the complaint outlives what it was about (migration 0003).
    expect((await reports())[0].status).toBe("resolved");
    expect(await all("SELECT * FROM notifications")).toEqual([]);
  });

  it("cannot be closed twice", async () => {
    const [report] = await reports();
    stub.session = "s_mod";
    await resolveReport(report.id, "dismissed");
    await resolveReport(report.id, "resolved");
    expect((await reports())[0].status).toBe("dismissed");
  });
});
