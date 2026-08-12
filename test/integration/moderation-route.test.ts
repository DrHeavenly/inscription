import { beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "@/lib/db";
import { withTestDb } from "../helpers/db";

/**
 * `/studio/moderation` from the outside: who the route exists for.
 *
 * §2.5 asks for a 404 rather than a 403. A refusal confirms the route is real
 * and that there is a queue behind it, which is a fact about the site's
 * staffing that a stranger has no business learning; a 404 is the page they
 * would get for a misspelling. So the assertion is on `notFound()` — the same
 * call the rest of the site uses for a piece that isn't there.
 */
const stub = vi.hoisted(() => ({ session: null as string | null }));

const nav = vi.hoisted(() => {
  class NotFound extends Error {}
  return { NotFound };
});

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
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new nav.NotFound("not found");
  },
  redirect: () => {},
  usePathname: () => "/studio/moderation",
}));

const ModerationPage = (await import("@/app/studio/moderation/page")).default;

withTestDb();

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

beforeEach(async () => {
  stub.session = null;
  await user("reader");
  await user("mod", 1);
});

describe("/studio/moderation", () => {
  it("is not there for a signed-out visitor", async () => {
    await expect(ModerationPage()).rejects.toBeInstanceOf(nav.NotFound);
  });

  it("is not there for a signed-in reader who is not a moderator", async () => {
    stub.session = "s_reader";
    await expect(ModerationPage()).rejects.toBeInstanceOf(nav.NotFound);
  });

  it("renders for a moderator", async () => {
    stub.session = "s_mod";
    const page = await ModerationPage();
    expect(page).toBeTruthy();
  });

  it("stops being there the moment the rights are taken away", async () => {
    stub.session = "s_mod";
    await run("UPDATE users SET is_moderator = 0 WHERE id = ?", "mod");
    await expect(ModerationPage()).rejects.toBeInstanceOf(nav.NotFound);
  });
});
