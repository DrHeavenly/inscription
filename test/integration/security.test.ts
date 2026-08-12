import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, one, run, __setNow } from "@/lib/db";
import { withTestDb } from "../helpers/db";

/**
 * §5.2's security set: the invariants `AGENTS.md` states, each with a test that
 * fails loudly when it stops being true.
 *
 * The centre of the file is the parameterized ownership suite. It does not hold
 * a list of action names — it reads the exports of `app/actions.ts` at runtime
 * and demands a case for each, so an action added later without a case here
 * fails this suite rather than shipping unexamined. Two calls are made against
 * every case: one by nobody, one by somebody who does not own the thing being
 * pointed at. Both must be refused, and the database must be byte-for-byte what
 * it was before the call.
 *
 * A handful of actions are legitimately public (an account is made by someone
 * who has none) or self-scoped (the row they write is keyed on the session's own
 * user id and cannot be pointed anywhere else). Those carry a written reason in
 * the case table, which is what makes an exemption a decision someone made
 * rather than a line nobody wrote.
 *
 * Nothing here stubs an authorisation check. `next/headers` is a real cookie
 * jar, `currentUser()` resolves the session out of the test database, and every
 * ownership check in the action runs against the rows these fixtures inserted.
 * `redirect()` and `notFound()` throw, as they do in Next, so an action that
 * navigates away really does stop there.
 */
const jar = vi.hoisted(() => {
  const store = new Map<string, { value: string; options: Record<string, unknown> }>();
  return { store };
});

const nav = vi.hoisted(() => {
  class NotFound extends Error {}
  class Redirect extends Error {
    constructor(public readonly to: string) {
      super(`redirect ${to}`);
    }
  }
  return { NotFound, Redirect };
});

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const hit = jar.store.get(name);
      return hit ? { name, value: hit.value } : undefined;
    },
    set: (name: string, value: string, options: Record<string, unknown> = {}) => {
      jar.store.set(name, { value, options });
    },
    delete: (name: string) => {
      jar.store.delete(name);
    },
  }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new nav.NotFound("not found");
  },
  redirect: (to: string) => {
    throw new nav.Redirect(to);
  },
  usePathname: () => "/",
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}));

const actions = await import("@/app/actions");
const StoryPage = (await import("@/app/s/[id]/page")).default;
const ModerationPage = (await import("@/app/studio/moderation/page")).default;
const { discover, feed, postById, postsByAuthor } = await import("@/lib/posts");
const { createSession, hashPassword } = await import("@/lib/auth");
const { BUCKETS } = await import("@/lib/ratelimit");

withTestDb();

const COOKIE = "inscription_session";
const NOW = 1_700_000_000_000;
const FAR_FUTURE = 4_000_000_000_000;

/** Who the cookie jar says is making the next call. `null` is a stranger. */
function signedInAs(id: string | null) {
  jar.store.delete(COOKIE);
  if (id) jar.store.set(COOKIE, { value: `s_${id}`, options: {} });
}

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

async function user(id: string, isModerator = 0, password = "correct horse") {
  await run(
    `INSERT INTO users (id, handle, password_hash, bio, created_at, is_moderator)
     VALUES (?,?,?,?,?,?)`,
    id, id, hashPassword(password), "", NOW, isModerator,
  );
  await run(
    `INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, user_agent)
     VALUES (?,?,?,?,?,'')`,
    `s_${id}`, id, NOW, NOW, FAR_FUTURE,
  );
}

async function post(id: string, authorId: string, title: string, visibility = "public") {
  await run(
    `INSERT INTO posts (id, author_id, series_id, part_no, title, body, note, genre, visibility,
                        comments_enabled, word_count, published_at, created_at, updated_at,
                        content_warning, cw_spoiler_safe)
     VALUES (?,?,NULL,NULL,?,?,'','fiction',?,1,3,?,?,?,'',0)`,
    id, authorId, title, "a body of words", visibility,
    visibility === "draft" ? null : NOW, NOW, NOW,
  );
}

/**
 * Everything the ownership suite points at, all of it owned by `olive`, so that
 * every wrong-owner call below is `mallory` reaching for something of hers.
 */
beforeEach(async () => {
  jar.store.clear();
  __setNow(() => NOW);

  await user("olive");
  await user("mallory");
  await user("mod", 1);

  await post("p_open", "olive", "A Quiet Opening");
  await post("p_draft", "olive", "An Unfinished Thing", "draft");
  await post("p_unlisted", "olive", "A Quiet Door", "unlisted");
  await post("p_mal", "mallory", "Something Else");

  await run("INSERT INTO series (id, author_id, title, created_at) VALUES (?,?,?,?)",
    "se_olive", "olive", "Olive's serial", NOW);
  await run("INSERT INTO series (id, author_id, title, created_at) VALUES (?,?,?,?)",
    "se_mod", "mod", "A third party's serial", NOW);

  await run("INSERT INTO projects (id, owner_id, title, created_at) VALUES (?,?,?,?)",
    "pr_olive", "olive", "Olive's desk", NOW);
  for (const [id, position] of [["d_one", 1], ["d_two", 2]] as const) {
    await run(
      `INSERT INTO docs (id, project_id, parent_id, title, body, position, is_note, created_at, updated_at)
       VALUES (?,?,NULL,?,'text',?,0,?,?)`,
      id, "pr_olive", id, position, NOW, NOW,
    );
  }

  // A revision to point the history actions at, so their refusals are about
  // ownership rather than about a row that was never there.
  await run(
    `INSERT INTO doc_revisions (id, doc_id, title, word_count, created_at, body)
     VALUES (?,?,?,?,?,?)`,
    "rev_olive", "d_one", "d_one", 2, NOW, "older text",
  );

  await run(
    "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?,?,?,NULL,?,?)",
    "c_olive", "p_open", "olive", "a remark", NOW,
  );

  await run(
    `INSERT INTO reading_lists (id, owner_id, title, description, visibility, created_at, updated_at)
     VALUES (?,?,?,'', 'public', ?, ?)`,
    "l_olive", "olive", "Olive's shelf", NOW, NOW,
  );
  for (const [postId, position] of [["p_open", 0], ["p_mal", 1]] as const) {
    await run(
      "INSERT INTO reading_list_items (list_id, post_id, position, note, added_at) VALUES (?,?,?,'',?)",
      "l_olive", postId, position, NOW,
    );
  }

  await run(
    `INSERT INTO reports (id, reporter_id, target_type, target_id, reason, detail, status, created_at)
     VALUES (?,?,?,?,?,'', 'open', ?)`,
    "r_open", "olive", "post", "p_mal", "spam", NOW,
  );

  await run(
    `INSERT INTO notifications (id, user_id, kind, actor_id, post_id, comment_id, read_at, created_at)
     VALUES (?,?,?,?,?,NULL,NULL,?)`,
    "n_olive", "olive", "comment", "mallory", "p_open", NOW,
  );

  await run(
    `INSERT INTO reading_progress (user_id, post_id, depth, dwell_ms, finished, updated_at)
     VALUES (?,?,?,?,?,?)`,
    "olive", "p_mal", 1, 300_000, 1, NOW,
  );
  await run(
    `INSERT INTO reading_events (id, user_id, post_id, kind, depth, dwell_ms, word_count, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    "e_olive", "olive", "p_mal", "read", 1, 300_000, 3, NOW,
  );
});

/* ————— the machinery the ownership suite runs on ————— */

/**
 * Every row in every table, as one comparable string.
 *
 * Two tables are treated specially, and both exclusions are narrow on purpose.
 * `rate_limits` counts attempts, and a refused attempt is exactly the thing it
 * is supposed to count — a limiter that only counted successful calls would be
 * no limiter at all. `sessions` is projected to which sessions exist and whose
 * they are, because authenticating touches `last_seen_at` by design (§2.5's
 * idle expiry); a session appearing, vanishing or changing hands still shows up.
 */
async function snapshot(): Promise<string> {
  const tables = await all<{ name: string }>(
    `SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'rate_limits'
      ORDER BY name`,
  );
  const parts: string[] = [];
  for (const { name } of tables) {
    const columns = name === "sessions" ? "id, user_id" : "*";
    const rows = await all<Record<string, unknown>>(`SELECT ${columns} FROM ${name}`);
    parts.push(`${name}: ${rows.map((r) => JSON.stringify(r)).sort().join(" | ")}`);
  }
  return parts.join("\n");
}

type Outcome =
  | { kind: "returned"; value: unknown }
  | { kind: "redirect"; to: string }
  | { kind: "notFound" }
  | { kind: "threw"; error: unknown };

async function attempt(call: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { kind: "returned", value: await call() };
  } catch (e) {
    if (e instanceof nav.Redirect) return { kind: "redirect", to: e.to };
    if (e instanceof nav.NotFound) return { kind: "notFound" };
    return { kind: "threw", error: e };
  }
}

/**
 * What a refusal looks like from the outside.
 *
 * The database snapshot is the real assertion — most of these actions return
 * `void` and say nothing at all. This adds the one thing a caller can see: an
 * action that answers with a state object must answer with a refusal in it. An
 * empty state is what several of them return on success, so it fails here.
 */
function expectRefusal(name: string, outcome: Outcome) {
  if (outcome.kind !== "returned") return;
  const value = outcome.value;
  if (!value || typeof value !== "object") return;
  const state = value as { error?: unknown; ok?: unknown };
  if ("ok" in state) {
    expect(state.ok, `${name} reported success`).toBe(false);
    return;
  }
  expect(
    typeof state.error === "string" && state.error.length > 0,
    `${name} returned ${JSON.stringify(value)} rather than a refusal`,
  ).toBe(true);
}

type Case = {
  /** The call a signed-out stranger makes. */
  anonymous?: () => Promise<unknown>;
  /** The call `mallory` makes at something of `olive`'s. */
  wrongOwner?: () => Promise<unknown>;
  /** Why there is no anonymous case. Public actions only. */
  exemptAnonymous?: string;
  /** Why there is no wrong-owner case. Self-scoped actions only. */
  exemptWrongOwner?: string;
  /** For the one action whose wrong-owner call legitimately writes a row of the
      caller's own; the reason replaces "nothing changed" with a sharper claim. */
  wrongOwnerWrites?: { reason: string; check: () => Promise<void> };
};

const PUBLIC_SIGN_UP =
  "public by design: an account is made by someone who does not have one, so there is " +
  "no session to require and nothing yet for anyone to own. Its abuse is bounded by the " +
  "rate limiter instead — see 'rate limits actually limit' below.";

const PUBLIC_SIGN_IN =
  "public by design: signing in is how a session comes to exist. The credential it checks " +
  "is the password, verified against the stored hash, and a wrong one is refused — asserted " +
  "under 'the three public doors' below.";

const PUBLIC_RESET =
  "public by design: account recovery exists precisely for someone who cannot sign in. Its " +
  "credential is the single-use recovery code rather than a session, and a wrong code changes " +
  "nothing — asserted under 'the three public doors' below.";

const PUBLIC_REAUTH =
  "public by design, and for the same reason `signIn` is: it exists to be called when there " +
  "is no session, because §4.2's whole point is that a writer whose session expired mid-chapter " +
  "is never navigated away from the unsaved text. It is `signIn` with the redirect removed — " +
  "same password check against the stored hash, same `signIn` rate-limit bucket keyed on the " +
  "handle, same opaque cookie — and a wrong password is refused, asserted under 'signing in " +
  "again mid-write' below.";

/** A well-formed export bundle, so `importProject` is refused for the reason
    under test rather than for being unreadable. */
const IMPORT_BUNDLE = {
  app: "inscription",
  project: {
    title: "Taken",
    docs: [{ id: "x", parent_id: null, title: "Taken", body: "", position: 0, is_note: 0 }],
  },
};

const CASES: Record<string, Case> = {
  signUp: { exemptAnonymous: PUBLIC_SIGN_UP, exemptWrongOwner: PUBLIC_SIGN_UP },
  signIn: { exemptAnonymous: PUBLIC_SIGN_IN, exemptWrongOwner: PUBLIC_SIGN_IN },
  resetPassword: { exemptAnonymous: PUBLIC_RESET, exemptWrongOwner: PUBLIC_RESET },

  signOut: {
    anonymous: () => actions.signOut(),
    exemptWrongOwner:
      "self-scoped: it takes no argument and deletes the session named by the caller's own " +
      "cookie, so there is no id to point at anyone else's session.",
  },
  signOutEverywhere: {
    anonymous: () => actions.signOutEverywhere(),
    exemptWrongOwner:
      "self-scoped: the DELETE is keyed on the session's own user id (§2.5), which is why " +
      "the action takes no argument at all.",
  },
  changePassword: {
    anonymous: () =>
      actions.changePassword({}, form({
        currentPassword: "correct horse",
        newPassword: "a new password",
        confirmation: "a new password",
      })),
    exemptWrongOwner:
      "self-scoped: the UPDATE names the signed-in user's own id and the old password has " +
      "to be produced first. Nobody else's row is reachable from here.",
  },
  createRecoveryCode: {
    anonymous: () => actions.createRecoveryCode({}, form({})),
    exemptWrongOwner:
      "self-scoped: the recovery row is keyed on the caller's own user id and the code is " +
      "returned to them alone.",
  },

  recordReading: {
    anonymous: () => actions.recordReading({ postId: "p_open", depth: 1, dwellMs: 300_000, wordCount: 3 }),
    // Reading is authorised by visibility rather than by ownership, so the
    // wrong-owner case is the reader reaching at a draft that is not theirs.
    wrongOwner: () => actions.recordReading({ postId: "p_draft", depth: 1, dwellMs: 300_000, wordCount: 3 }),
  },
  clearReadingHistory: {
    anonymous: () => actions.clearReadingHistory(),
    exemptWrongOwner:
      "self-scoped: the deletes name the signed-in reader and take no argument, so this " +
      "cannot be pointed at another reader's ledger.",
  },
  toggleFollow: {
    // Every one of these three names a third party rather than `olive`, so that
    // the action's own self-follow, self-block and self-mute guards cannot stand
    // in for the missing session and make the refusal look like it was checked.
    anonymous: () => actions.toggleFollow("mod", "/"),
    exemptWrongOwner:
      "self-scoped: `follower_id` is always the caller, so the row written is the caller's " +
      "own. Who may be followed is a block question, covered by the visibility suite.",
  },
  toggleReaction: {
    anonymous: () => actions.toggleReaction("p_open", "held", "/"),
    wrongOwner: () => actions.toggleReaction("p_draft", "held", "/"),
  },
  addComment: {
    anonymous: () => actions.addComment({}, form({ postId: "p_open", body: "hello" })),
    wrongOwner: () => actions.addComment({}, form({ postId: "p_draft", body: "hello" })),
  },
  deleteComment: {
    anonymous: () => actions.deleteComment("c_olive", "p_open"),
    wrongOwner: () => actions.deleteComment("c_olive", "p_open"),
  },

  publishPost: {
    anonymous: () => actions.publishPost({}, form({ title: "Mine now", body: "words" })),
    wrongOwner: () =>
      actions.publishPost({}, form({ title: "Mine now", body: "words", seriesId: "se_olive" })),
    wrongOwnerWrites: {
      reason:
        "a publish always writes the caller's own piece, so 'no row changed' is the wrong " +
        "claim here. What must not happen is the piece joining a series belonging to someone " +
        "else, which is the only foreign id the form carries.",
      check: async () => {
        const stolen = await one(
          "SELECT 1 FROM posts WHERE author_id = 'mallory' AND series_id IS NOT NULL",
        );
        expect(stolen).toBeUndefined();
        const parts = await all("SELECT id FROM posts WHERE series_id = 'se_olive'");
        expect(parts).toEqual([]);
      },
    },
  },
  updatePostSettings: {
    anonymous: () => actions.updatePostSettings({}, form({ postId: "p_open", visibility: "draft" })),
    wrongOwner: () => actions.updatePostSettings({}, form({ postId: "p_open", visibility: "draft" })),
  },
  deletePost: {
    anonymous: () => actions.deletePost("p_open"),
    wrongOwner: () => actions.deletePost("p_open"),
  },

  saveDoc: {
    // Version 0 is what an unversioned document sits at, so a refusal here is
    // the ownership check refusing rather than the conflict check.
    anonymous: () => actions.saveDoc("d_one", "taken", "rewritten", 0),
    wrongOwner: () => actions.saveDoc("d_one", "taken", "rewritten", 0),
  },
  docRevisions: {
    anonymous: () => actions.docRevisions("d_one"),
    wrongOwner: () => actions.docRevisions("d_one"),
  },
  docRevisionBody: {
    anonymous: () => actions.docRevisionBody("d_one", "rev_olive"),
    wrongOwner: () => actions.docRevisionBody("d_one", "rev_olive"),
  },
  restoreDocRevision: {
    anonymous: () => actions.restoreDocRevision("d_one", "rev_olive", 0),
    wrongOwner: () => actions.restoreDocRevision("d_one", "rev_olive", 0),
  },
  reauthenticate: {
    exemptAnonymous: PUBLIC_REAUTH,
    exemptWrongOwner: PUBLIC_REAUTH,
  },
  createDoc: {
    anonymous: () => actions.createDoc("pr_olive", null, false),
    wrongOwner: () => actions.createDoc("pr_olive", null, false),
  },
  deleteDoc: {
    anonymous: () => actions.deleteDoc("d_one"),
    wrongOwner: () => actions.deleteDoc("d_one"),
  },
  toggleDocRole: {
    anonymous: () => actions.toggleDocRole("d_one"),
    wrongOwner: () => actions.toggleDocRole("d_one"),
  },
  moveDoc: {
    anonymous: () => actions.moveDoc("d_two", "d_one", "before"),
    wrongOwner: () => actions.moveDoc("d_two", "d_one", "before"),
  },
  renameProject: {
    anonymous: () => actions.renameProject("pr_olive", "Mallory's desk"),
    wrongOwner: () => actions.renameProject("pr_olive", "Mallory's desk"),
  },
  createProject: {
    anonymous: () => actions.createProject("A desk"),
    exemptWrongOwner:
      "self-scoped: `owner_id` is the caller's own id, taken from the session and never from " +
      "an argument.",
  },
  deleteProject: {
    anonymous: () => actions.deleteProject("pr_olive"),
    wrongOwner: () => actions.deleteProject("pr_olive"),
  },
  importProject: {
    anonymous: () => actions.importProject("pr_olive", JSON.stringify(IMPORT_BUNDLE)),
    wrongOwner: () => actions.importProject("pr_olive", JSON.stringify(IMPORT_BUNDLE)),
  },

  toggleBookmark: {
    anonymous: () => actions.toggleBookmark("p_open", "/"),
    // The shelf row is the caller's own, so the ownership question this action
    // actually faces is whether the piece may be read at all.
    wrongOwner: () => actions.toggleBookmark("p_draft", "/"),
  },

  toggleBlock: {
    anonymous: () => actions.toggleBlock("mod", "/"),
    exemptWrongOwner:
      "self-scoped: `blocker_id` is the caller, so the row is theirs. Blocking on someone " +
      "else's behalf is not expressible.",
  },
  toggleMute: {
    anonymous: () => actions.toggleMute("tag", "horror", "/"),
    exemptWrongOwner:
      "self-scoped: a mute is one reader's filter, keyed on their own user id.",
  },
  submitReport: {
    anonymous: () =>
      actions.submitReport({}, form({ targetType: "post", targetId: "p_open", reason: "spam" })),
    // A report is filed by the caller, so the ownership check that matters is
    // the target's: a draft nobody may read cannot be reported by a stranger.
    wrongOwner: () =>
      actions.submitReport({}, form({ targetType: "post", targetId: "p_draft", reason: "spam" })),
  },
  resolveReport: {
    anonymous: () => actions.resolveReport("r_open", "resolved"),
    wrongOwner: () => actions.resolveReport("r_open", "resolved"),
  },

  toggleSeriesFollow: {
    anonymous: () => actions.toggleSeriesFollow("se_mod", "/"),
    exemptWrongOwner:
      "self-scoped: the row in `series_follows` is keyed on the caller's own user id.",
  },

  createList: {
    anonymous: () => actions.createList({}, form({ title: "A shelf" })),
    exemptWrongOwner:
      "self-scoped: `owner_id` comes from the session, so a new list is always the caller's.",
  },
  updateList: {
    anonymous: () => actions.updateList({}, form({ listId: "l_olive", title: "Mallory's shelf" })),
    wrongOwner: () => actions.updateList({}, form({ listId: "l_olive", title: "Mallory's shelf" })),
  },
  deleteList: {
    anonymous: () => actions.deleteList("l_olive"),
    wrongOwner: () => actions.deleteList("l_olive"),
  },
  addToList: {
    anonymous: () => actions.addToList("l_olive", "p_mal", "/"),
    wrongOwner: () => actions.addToList("l_olive", "p_mal", "/"),
  },
  removeFromList: {
    anonymous: () => actions.removeFromList("l_olive", "p_open", "/"),
    wrongOwner: () => actions.removeFromList("l_olive", "p_open", "/"),
  },
  moveListItem: {
    anonymous: () => actions.moveListItem("l_olive", "p_open", "down"),
    wrongOwner: () => actions.moveListItem("l_olive", "p_open", "down"),
  },

  markNotificationsRead: {
    anonymous: () => actions.markNotificationsRead(),
    exemptWrongOwner:
      "self-scoped: the UPDATE is keyed on the session's own user id, which is why the " +
      "action takes no argument (§2.4).",
  },

  setFeedTab: {
    anonymous: () => actions.setFeedTab("following"),
    exemptWrongOwner:
      "self-scoped: the `prefs` row is keyed on the session's own user id and the only " +
      "argument is which of §3.7's three tabs to remember. There is no id here to aim at " +
      "anyone else's preferences.",
  },
  dismissPost: {
    anonymous: () => actions.dismissPost("p_open", "less", "/"),
    // A dismissal is the caller's own row, so the ownership question it faces is
    // the same one the beacon faces: whether the piece may be read at all.
    wrongOwner: () => actions.dismissPost("p_draft", "less", "/"),
  },
  moreFeed: {
    // The ranked tab is the half of this action that needs a session, and a
    // signed-out caller must get nothing rather than a cold page dressed up as
    // theirs — so that is the call made here.
    anonymous: () => actions.moreFeed({ view: "foryou", shown: ["p_open"] }),
    exemptWrongOwner:
      "self-scoped: it ranks the caller's own profile and marks pieces seen in the caller's " +
      "own feed. The request names pieces, never a reader, so there is no id in it that " +
      "could point the answer or the writes at anybody else. What a chronological page may " +
      "show is `postScope(viewerId)`'s question and is asserted by the visibility suite.",
  },
};

const exportedActions = Object.entries(actions)
  .filter(([, value]) => typeof value === "function")
  .map(([name]) => name)
  .sort();

describe("every Server Action is covered", () => {
  /**
   * The point of the whole suite: the list is not written down here, it is read
   * off the module. An action added to `app/actions.ts` without a case in
   * `CASES` fails this, and an exemption without a reason fails the next one.
   */
  it("has a case for each export of app/actions.ts, and no case for anything else", () => {
    expect(Object.keys(CASES).sort()).toEqual(exportedActions);
  });

  it("states a reason wherever it exempts an action from one of the two calls", () => {
    for (const [name, plan] of Object.entries(CASES)) {
      const anonymous = plan.anonymous ? "call" : plan.exemptAnonymous;
      const wrongOwner = plan.wrongOwner ? "call" : plan.exemptWrongOwner;
      expect(anonymous, `${name}: no anonymous call and no reason for its absence`).toBeTruthy();
      expect(wrongOwner, `${name}: no wrong-owner call and no reason for its absence`).toBeTruthy();
      if (plan.exemptAnonymous) expect(plan.exemptAnonymous.length).toBeGreaterThan(40);
      if (plan.exemptWrongOwner) expect(plan.exemptWrongOwner.length).toBeGreaterThan(40);
    }
  });
});

describe.each(Object.entries(CASES))("%s", (name, plan) => {
  if (plan.anonymous) {
    it("refuses a caller who is not signed in, and changes nothing", async () => {
      signedInAs(null);
      const before = await snapshot();
      const outcome = await attempt(plan.anonymous!);
      expectRefusal(name, outcome);
      expect(await snapshot()).toBe(before);
    });
  } else {
    it(`is exempt from the unauthenticated case — ${plan.exemptAnonymous}`, () => {
      expect(plan.exemptAnonymous).toBeTruthy();
    });
  }

  if (plan.wrongOwner) {
    it("refuses a caller who does not own what it points at", async () => {
      signedInAs("mallory");
      const before = await snapshot();
      const outcome = await attempt(plan.wrongOwner!);
      expectRefusal(name, outcome);
      if (plan.wrongOwnerWrites) await plan.wrongOwnerWrites.check();
      else expect(await snapshot()).toBe(before);
    });
  } else {
    it(`is exempt from the wrong-owner case — ${plan.exemptWrongOwner}`, () => {
      expect(plan.exemptWrongOwner).toBeTruthy();
    });
  }
});

/* ————— the named invariants ————— */

describe("drafts are author-only (AGENTS.md)", () => {
  it("404s at its own URL for a stranger and for a signed-out visitor", async () => {
    signedInAs(null);
    await expect(StoryPage({ params: Promise.resolve({ id: "p_draft" }) })).rejects.toBeInstanceOf(
      nav.NotFound,
    );
    signedInAs("mallory");
    await expect(StoryPage({ params: Promise.resolve({ id: "p_draft" }) })).rejects.toBeInstanceOf(
      nav.NotFound,
    );
  });

  it("opens for the author who wrote it", async () => {
    signedInAs("olive");
    expect(await StoryPage({ params: Promise.resolve({ id: "p_draft" }) })).toBeTruthy();
  });

  it("stays out of the feed, out of search, and off the public profile", async () => {
    const listed = async (viewerId: string | null) => [
      ...(await feed({ viewerId })).map((p) => p.id),
      ...(await discover("unfinished", viewerId)).map((p) => p.id),
      ...(await postsByAuthor("olive", false, viewerId)).map((p) => p.id),
    ];
    expect(await listed(null)).not.toContain("p_draft");
    expect(await listed("mallory")).not.toContain("p_draft");
    // The author's own profile is the one place it appears, and only there.
    expect((await postsByAuthor("olive", true, "olive")).map((p) => p.id)).toContain("p_draft");
  });
});

describe("an unlisted piece requires its URL (AGENTS.md)", () => {
  it("never appears in the feed or in discovery, for anyone", async () => {
    for (const viewer of [null, "mallory", "olive"]) {
      expect((await feed({ viewerId: viewer })).map((p) => p.id)).not.toContain("p_unlisted");
      expect((await discover("quiet", viewer)).map((p) => p.id)).not.toContain("p_unlisted");
    }
    // …and the search that skipped it is a working search, not an empty one.
    expect((await discover("quiet", null)).map((p) => p.id)).toEqual(["p_open"]);
  });

  it("resolves at /s/[id] for a visitor holding the link", async () => {
    expect(await postById("p_unlisted")).toMatchObject({ id: "p_unlisted", visibility: "unlisted" });
    signedInAs(null);
    expect(await StoryPage({ params: Promise.resolve({ id: "p_unlisted" }) })).toBeTruthy();
  });
});

describe("a block stops a reply (§2.5)", () => {
  beforeEach(async () => {
    await run("INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)",
      "olive", "mallory", NOW);
  });

  it("refuses the blocked person's comment and their reply to the remark", async () => {
    signedInAs("mallory");
    expect(await actions.addComment({}, form({ postId: "p_open", body: "hello" }))).toHaveProperty("error");
    expect(
      await actions.addComment({}, form({ postId: "p_open", parentId: "c_olive", body: "hello" })),
    ).toHaveProperty("error");
    expect(await all("SELECT id FROM comments WHERE author_id = 'mallory'")).toEqual([]);
  });

  it("refuses the blocker's reply too — the effect is symmetric", async () => {
    signedInAs("olive");
    expect(await actions.addComment({}, form({ postId: "p_mal", body: "hello" }))).toHaveProperty("error");
    expect(await all("SELECT id FROM comments WHERE post_id = 'p_mal'")).toEqual([]);
  });
});

describe("rate limits actually limit (§2.5)", () => {
  it("lets a person's budget of replies through and then stops writing them", async () => {
    signedInAs("mallory");
    const budget = BUCKETS.addComment.limit;
    for (let i = 0; i < budget; i++) {
      expect(await actions.addComment({}, form({ postId: "p_open", body: `remark ${i}` }))).toEqual({});
    }
    const refused = await actions.addComment({}, form({ postId: "p_open", body: "one too many" }));
    expect(refused.error).toMatch(/^Too many attempts/);
    expect(await one<{ n: number }>("SELECT COUNT(*) AS n FROM comments WHERE author_id = 'mallory'"))
      .toEqual({ n: budget });
  });

  it("counts the attempt rather than the success, so guessing costs the same as arriving", async () => {
    // Sign-in is the bucket that matters most, and a wrong password has to
    // count: a limiter that only counted correct passwords would never fire.
    const budget = BUCKETS.signIn.limit;
    for (let i = 0; i < budget; i++) {
      const wrong = await actions.signIn({}, form({ handle: "olive", password: "not it" }));
      expect(wrong.error).toBe("That handle and password don't match.");
    }
    const shut = await actions.signIn({}, form({ handle: "olive", password: "correct horse" }));
    expect(jar.store.get(COOKIE)).toBeUndefined();
    // The message says nothing about whether the account exists, or how many
    // attempts are left — only how long the door stays shut.
    expect(shut.error).toMatch(/^Too many attempts\. Try again in \d+ minutes?\.$/);
  });
});

describe("the session cookie (§2.5)", () => {
  it("is httpOnly, secure, sameSite and opaque", async () => {
    signedInAs(null);
    await createSession("olive");
    const cookie = jar.store.get(COOKIE)!;
    expect(cookie.options).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
    });
    expect(cookie.value).not.toContain("olive");
  });
});

describe("recovering an account invalidates every other session (§2.5)", () => {
  it("leaves exactly one session, and it is neither of the ones that existed", async () => {
    await run(
      `INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, user_agent)
       VALUES (?,?,?,?,?,'')`,
      "s_olive_laptop", "olive", NOW, NOW, FAR_FUTURE,
    );
    await run("INSERT INTO account_recovery (user_id, recovery_hash, created_at) VALUES (?,?,?)",
      "olive", hashPassword("secret-code"), NOW);

    signedInAs(null);
    const outcome = await attempt(() =>
      actions.resetPassword({}, form({
        handle: "olive",
        recoveryCode: "secret-code",
        newPassword: "a new password",
        confirmation: "a new password",
      })),
    );
    expect(outcome).toEqual({ kind: "redirect", to: "/" });

    const left = await all<{ id: string }>("SELECT id FROM sessions WHERE user_id = 'olive'");
    expect(left).toHaveLength(1);
    expect(["s_olive", "s_olive_laptop"]).not.toContain(left[0].id);
    // And the code cannot be spent twice.
    expect(await all("SELECT 1 FROM account_recovery WHERE user_id = 'olive'")).toEqual([]);
  });
});

describe("signing in again mid-write (§4.2)", () => {
  /**
   * The reason this action exists rather than a link to `/login`: a redirect
   * unmounts the editor, and the editor is holding the only copy of whatever
   * was typed since the session died. So the assertion is about what does *not*
   * happen — no navigation — as much as about the cookie that does.
   */
  it("issues a session and does not navigate anywhere", async () => {
    signedInAs(null);
    const outcome = await attempt(() => actions.reauthenticate("olive", "correct horse"));
    expect(outcome).toEqual({ kind: "returned", value: {} });
    const cookie = jar.store.get(COOKIE)!;
    expect(cookie).toBeDefined();
    expect(cookie.value).not.toContain("olive");
  });

  it("spends the same rate-limit budget as the front door", async () => {
    signedInAs(null);
    for (let i = 0; i < BUCKETS.signIn.limit; i++) {
      expect(await actions.reauthenticate("olive", "not it")).toEqual({
        error: "That handle and password don't match.",
      });
    }
    const shut = await actions.reauthenticate("olive", "correct horse");
    expect(shut.error).toMatch(/^Too many attempts/);
    expect(jar.store.get(COOKIE)).toBeUndefined();
  });
});

describe("/studio/moderation is not there for anyone else (§2.5)", () => {
  it("404s for a signed-out visitor and for a reader who is not a moderator", async () => {
    signedInAs(null);
    await expect(ModerationPage()).rejects.toBeInstanceOf(nav.NotFound);
    signedInAs("mallory");
    await expect(ModerationPage()).rejects.toBeInstanceOf(nav.NotFound);
  });

  it("renders for a moderator, and stops the moment the right is taken away", async () => {
    signedInAs("mod");
    expect(await ModerationPage()).toBeTruthy();
    await run("UPDATE users SET is_moderator = 0 WHERE id = 'mod'");
    await expect(ModerationPage()).rejects.toBeInstanceOf(nav.NotFound);
  });
});

describe("the three public doors still refuse a wrong credential", () => {
  it("refuses a wrong password and issues no cookie", async () => {
    signedInAs(null);
    const before = await snapshot();
    const outcome = await actions.signIn({}, form({ handle: "olive", password: "not it" }));
    expect(outcome.error).toBe("That handle and password don't match.");
    expect(jar.store.get(COOKIE)).toBeUndefined();
    expect(await snapshot()).toBe(before);
  });

  it("refuses a wrong recovery code and leaves the password alone", async () => {
    await run("INSERT INTO account_recovery (user_id, recovery_hash, created_at) VALUES (?,?,?)",
      "olive", hashPassword("secret-code"), NOW);
    signedInAs(null);
    const before = await snapshot();
    const outcome = await actions.resetPassword({}, form({
      handle: "olive",
      recoveryCode: "guessing",
      newPassword: "a new password",
      confirmation: "a new password",
    }));
    expect(outcome.error).toBe("That recovery code isn't valid.");
    expect(await snapshot()).toBe(before);
  });

  it("refuses a wrong password at the editor's own door too", async () => {
    signedInAs(null);
    const before = await snapshot();
    expect(await actions.reauthenticate("olive", "not it")).toEqual({
      error: "That handle and password don't match.",
    });
    expect(jar.store.get(COOKIE)).toBeUndefined();
    expect(await snapshot()).toBe(before);
  });

  it("refuses a handle that is already taken", async () => {
    signedInAs(null);
    const before = await snapshot();
    const outcome = await actions.signUp({}, form({ handle: "olive", password: "a password" }));
    expect(outcome.error).toBe("That handle is taken.");
    expect(await snapshot()).toBe(before);
  });
});
