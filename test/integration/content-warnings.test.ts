import { beforeEach, describe, expect, it, vi } from "vitest";
import { one, run, __setNow } from "@/lib/db";
import { withTestDb } from "../helpers/db";

/**
 * §2.5's fiction-specific control, from the author's side: what `publishPost`
 * and `updatePostSettings` store, and what they refuse to store.
 *
 * The reader's side is a device-local preference (app/prefs.tsx) and a veil
 * over the prose (components/content-warning.tsx); the invariant it must hold —
 * the warning itself is never hidden — lives in the markup, which is why the
 * plate is rendered outside the veil rather than inside it.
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
vi.mock("next/navigation", () => ({ redirect: () => {} }));

const { publishPost, updatePostSettings } = await import("@/app/actions");

withTestDb();

const NOW = 1_700_000_000_000;
const FAR_FUTURE = 4_000_000_000_000;

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

const warningOn = (id: string) =>
  one<{ content_warning: string; cw_spoiler_safe: number }>(
    "SELECT content_warning, cw_spoiler_safe FROM posts WHERE id = ?", id,
  );

const onlyPost = () => one<{ id: string }>("SELECT id FROM posts");

beforeEach(async () => {
  stub.session = "s_writer";
  __setNow(() => NOW);
  await run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    "writer", "writer", "x", "", 1,
  );
  await run(
    "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?)",
    "s_writer", "writer", 1, 1, FAR_FUTURE,
  );
});

describe("publishing with a warning", () => {
  it("stores the author's warning and their spoiler judgement", async () => {
    await publishPost({}, form({
      title: "The Drowning", body: "words", visibility: "public",
      contentWarning: "  Drowning, at length.  ", cwSpoilerSafe: "on",
    }));
    const post = await onlyPost();
    expect(await warningOn(post!.id)).toEqual({
      content_warning: "Drowning, at length.",
      cw_spoiler_safe: 1,
    });
  });

  it("defaults to no warning, which is what every earlier piece has", async () => {
    await publishPost({}, form({ title: "Quiet", body: "words", visibility: "public" }));
    const post = await onlyPost();
    expect(await warningOn(post!.id)).toEqual({ content_warning: "", cw_spoiler_safe: 0 });
  });

  it("will not mark an absent warning spoiler-safe", async () => {
    await publishPost({}, form({
      title: "Quiet", body: "words", visibility: "public", cwSpoilerSafe: "on",
    }));
    const post = await onlyPost();
    expect(await warningOn(post!.id)).toEqual({ content_warning: "", cw_spoiler_safe: 0 });
  });

  it("caps the warning and flattens it to one line", async () => {
    await publishPost({}, form({
      title: "Long", body: "words", visibility: "public",
      contentWarning: `first line\nsecond line ${"x".repeat(300)}`,
    }));
    const post = await onlyPost();
    const stored = await warningOn(post!.id);
    expect(stored!.content_warning.length).toBe(140);
    expect(stored!.content_warning).not.toContain("\n");
    expect(stored!.content_warning.startsWith("first line second line")).toBe(true);
  });
});

describe("editing a warning afterwards", () => {
  it("lets the author add one to a piece already published", async () => {
    await publishPost({}, form({ title: "Quiet", body: "words", visibility: "public" }));
    const post = await onlyPost();
    await updatePostSettings({}, form({
      postId: post!.id, visibility: "public", comments: "on", note: "",
      contentWarning: "Suicide.", cwSpoilerSafe: "on",
    }));
    expect(await warningOn(post!.id)).toEqual({
      content_warning: "Suicide.", cw_spoiler_safe: 1,
    });
  });

  it("lets them take it off again", async () => {
    await publishPost({}, form({
      title: "Quiet", body: "words", visibility: "public", contentWarning: "Suicide.",
    }));
    const post = await onlyPost();
    await updatePostSettings({}, form({
      postId: post!.id, visibility: "public", comments: "on", note: "", contentWarning: "",
    }));
    expect(await warningOn(post!.id)).toEqual({ content_warning: "", cw_spoiler_safe: 0 });
  });

  it("is not a control anyone else has over someone else's piece", async () => {
    await publishPost({}, form({ title: "Quiet", body: "words", visibility: "public" }));
    const post = await onlyPost();
    await run(
      "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
      "meddler", "meddler", "x", "", 1,
    );
    await run(
      "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?)",
      "s_meddler", "meddler", 1, 1, FAR_FUTURE,
    );
    stub.session = "s_meddler";
    const state = await updatePostSettings({}, form({
      postId: post!.id, visibility: "public", comments: "on", note: "",
      contentWarning: "Nothing wrong here.",
    }));
    expect(state.error).toBeTruthy();
    expect((await warningOn(post!.id))!.content_warning).toBe("");
  });
});
