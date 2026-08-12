import { all, one } from "./db.ts";

/**
 * The one definition of what a given reader may see.
 *
 * ─── How to use this, if you are adding a surface ───────────────────────────
 *
 * Every query that returns a *list* of posts composes `postScope()` into its
 * WHERE clause and appends `scope.params` at the same position:
 *
 *     const scope = postScope(viewerId, { listing: "public" });
 *     return all<PostRow>(
 *       `${POST_SELECT} WHERE ${scope.sql} AND p.genre = ? ORDER BY …`,
 *       ...scope.params, genre,
 *     );
 *
 * Every query that returns a list of *comments* composes `commentScope()` the
 * same way. Anything else that lists people composes `notBlocked()` against
 * whichever column holds the user id.
 *
 * Two rules make this hold:
 *
 *   1. `test/unit/visibility-seam.test.ts` reads the source of every module
 *      that queries `posts` or `comments` and fails if a statement neither
 *      interpolates a scope nor carries an inline `unscoped:` annotation
 *      saying why. Forgetting is a test failure, not a code review.
 *   2. A single-row lookup by id — `postById`, the moderation queue resolving
 *      one report's target — is deliberately *not* scoped here, because a URL
 *      is not a list. Direct navigation is gated by the page: §2.5's mute is
 *      explicitly soft, and §2.5's block is enforced on the post page by
 *      `blockedBetween()` before it renders.
 *
 * ─── What the scope contains ───────────────────────────────────────────────
 *
 * Blocking is hard and symmetric in effect: neither party's work appears in a
 * list the other is reading, whichever of them filed the block. Muting is soft
 * and one-way: it removes an author, a tag or a series from the muter's lists
 * and from ranking, and does nothing at all to a URL they open on purpose.
 * Drafts stay author-only and unlisted pieces stay out of listings, exactly as
 * they did before this module existed.
 */

/** A fragment of SQL and the parameters that go with it, kept together so the
    two cannot drift apart at a call site. */
export type Clause = { sql: string; params: unknown[] };

/** The identity clause: true for everyone, and what every helper returns for a
    signed-out reader who has no blocks or mutes to apply. */
export const ALWAYS: Clause = { sql: "1", params: [] };

/** Joins clauses with AND, dropping the ones that say nothing. */
export function and(...clauses: Clause[]): Clause {
  const live = clauses.filter((c) => c.sql && c.sql !== "1");
  if (!live.length) return ALWAYS;
  // Every fragment is parenthesised on the way in, so a clause that happens to
  // contain an OR cannot be re-associated by whatever the caller ANDs onto it.
  return {
    sql: live.map((c) => `(${c.sql})`).join(" AND "),
    params: live.flatMap((c) => c.params),
  };
}

export const MUTE_KINDS = ["tag", "author", "series"] as const;
export type MuteKind = (typeof MUTE_KINDS)[number];

export function isMuteKind(value: string): value is MuteKind {
  return (MUTE_KINDS as readonly string[]).includes(value);
}

/** What a listing shows of the visibility vocabulary.
 *
 *  `public` is the feed rule: public and published, so an unlisted piece needs
 *  its URL and a draft does not exist. `readable` is the shelf rule: the
 *  reader's own library may hold unlisted pieces they were given and drafts
 *  they wrote, but never someone else's draft. */
export type Listing = "public" | "readable";

export type PostScopeOptions = {
  /** The alias `posts` carries in the query. */
  alias?: string;
  listing?: Listing;
  /** Whether mutes apply. False for a reader's own shelves — a bookmark is a
      deliberate act of saving, and muting an author later is not a request to
      empty your own library of the work you chose to keep. */
  mutes?: boolean;
};

/** Public and published: the rule every discovery surface starts from. */
export function publiclyListed(alias = "p"): Clause {
  return {
    sql: `${alias}.visibility = 'public' AND ${alias}.published_at IS NOT NULL`,
    params: [],
  };
}

/** Drafts are author-only, everywhere, forever (`AGENTS.md`). */
export function notSomeoneElsesDraft(viewerId: string | null | undefined, alias = "p"): Clause {
  if (!viewerId) return { sql: `${alias}.visibility != 'draft'`, params: [] };
  return {
    sql: `(${alias}.visibility != 'draft' OR ${alias}.author_id = ?)`,
    params: [viewerId],
  };
}

/**
 * Blocked in either direction, against whichever column names the other person.
 *
 * Two `NOT EXISTS` rather than one with an OR, because the two directions are
 * answered by two different indexes — `blocks`'s primary key for "who have I
 * blocked" and `blocks_blocked` for "who has blocked me" — and an OR across
 * both would leave the planner to choose one and scan for the rest.
 */
export function notBlocked(viewerId: string | null | undefined, userColumn: string): Clause {
  if (!viewerId) return ALWAYS;
  return {
    sql:
      `NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id = ? AND b.blocked_id = ${userColumn})` +
      ` AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocked_id = ? AND b.blocker_id = ${userColumn})`,
    params: [viewerId, viewerId],
  };
}

/**
 * The reader's mutes, all three kinds in one pass over `mutes`.
 *
 * `value` is polymorphic — a tag string, an author id or a series id — so the
 * kind is tested alongside it in every arm. A mute whose referent has been
 * deleted simply stops matching, which is why nothing cascades to this table.
 */
export function notMuted(viewerId: string | null | undefined, alias = "p"): Clause {
  if (!viewerId) return ALWAYS;
  return {
    sql:
      `NOT EXISTS (SELECT 1 FROM mutes m WHERE m.user_id = ? AND (` +
      `(m.kind = 'author' AND m.value = ${alias}.author_id) OR ` +
      `(m.kind = 'series' AND m.value = ${alias}.series_id) OR ` +
      `(m.kind = 'tag' AND m.value IN (SELECT t.tag FROM post_tags t WHERE t.post_id = ${alias}.id))))`,
    params: [viewerId],
  };
}

/**
 * Everything a list of posts owes this reader, in one clause.
 *
 * Compose it into the WHERE of any query that returns more than one post. The
 * order of `params` matches the order of the `?`s in `sql`, so it is spread at
 * the position the fragment is interpolated at and nowhere else.
 */
export function postScope(
  viewerId: string | null | undefined,
  opts: PostScopeOptions = {},
): Clause {
  const { alias = "p", listing = "public", mutes = listing === "public" } = opts;
  return and(
    listing === "public" ? publiclyListed(alias) : notSomeoneElsesDraft(viewerId, alias),
    notBlocked(viewerId, `${alias}.author_id`),
    mutes ? notMuted(viewerId, alias) : ALWAYS,
  );
}

/**
 * The same for a list of comments. Mutes do not apply: muting an author is a
 * statement about their work in a feed, not a refusal to be in a room with
 * them, and a thread with silent gaps in it reads as a broken thread. A block
 * is the control that empties the room, and it does.
 */
export function commentScope(viewerId: string | null | undefined, alias = "c"): Clause {
  return notBlocked(viewerId, `${alias}.author_id`);
}

/* ————— the runtime half: questions a mutation asks before it writes ————— */

/**
 * Whether either of these two has blocked the other. This is the guard every
 * mutation between two people calls — replying, reacting, following — because
 * a block that only filtered lists would leave the reply box working.
 *
 * Self is never blocked from self, which saves every caller a special case.
 */
export async function blockedBetween(
  a: string | null | undefined,
  b: string | null | undefined,
): Promise<boolean> {
  if (!a || !b || a === b) return false;
  const row = await one(
    `SELECT 1 FROM blocks
      WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)
      LIMIT 1`,
    a, b, b, a,
  );
  return !!row;
}

/** One direction only: whether this reader is the one holding the block. Used
    to draw the control, never to decide what is hidden. */
export async function isBlocking(blockerId: string, blockedId: string): Promise<boolean> {
  return !!(await one(
    "SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?",
    blockerId,
    blockedId,
  ));
}

export type BlockedUser = { id: string; handle: string; created_at: number };

/** The blocker's own list, for `/account`. */
export async function blockedUsers(viewerId: string): Promise<BlockedUser[]> {
  return all<BlockedUser>(
    `SELECT u.id, u.handle, b.created_at
       FROM blocks b JOIN users u ON u.id = b.blocked_id
      WHERE b.blocker_id = ?
      ORDER BY b.created_at DESC`,
    viewerId,
  );
}

export type MuteRow = { kind: string; value: string; label: string; created_at: number };

/**
 * The reader's mutes with something readable attached to each: a handle for an
 * author, a title for a series, the tag itself for a tag. The joins are LEFT
 * joins for the same reason `mutes` has no foreign key — the referent may be
 * gone, and a mute on a deleted series is stale rather than broken.
 */
export async function mutedByReader(viewerId: string): Promise<MuteRow[]> {
  return all<MuteRow>(
    `SELECT m.kind, m.value, m.created_at,
            COALESCE(u.handle, s.title, m.value) AS label
       FROM mutes m
       LEFT JOIN users  u ON m.kind = 'author' AND u.id = m.value
       LEFT JOIN series s ON m.kind = 'series' AND s.id = m.value
      WHERE m.user_id = ?
      ORDER BY m.kind, m.created_at DESC`,
    viewerId,
  );
}

/** Whether this reader has muted this exact thing. Draws the control's state. */
export async function isMuted(viewerId: string, kind: MuteKind, value: string): Promise<boolean> {
  return !!(await one(
    "SELECT 1 FROM mutes WHERE user_id = ? AND kind = ? AND value = ?",
    viewerId,
    kind,
    value,
  ));
}
