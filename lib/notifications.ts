import { all, one, run, uid, now } from "./db";
import { mentionHandles } from "./format";
import { and, blockedBetween, notBlocked, postScope, type Clause } from "./visibility";

/**
 * §2.4's notifications: the whole of the reader-facing half, and the only place
 * a notification row is ever written.
 *
 * ─── What may be in here at all ────────────────────────────────────────────
 *
 * Every kind below is one human addressing this specific person, or the site
 * telling them something was done to their work. A reaction is not here, a new
 * follower is not here, and no count, milestone or "you haven't written in a
 * while" can be here, because there is no kind to write it as. The vocabulary is
 * the enforcement: adding a re-engagement notification would mean adding a word
 * to this list and to the migration's comment, in front of whoever reviews it.
 *
 * ─── Where the safety rules are applied ────────────────────────────────────
 *
 * Blocks are checked twice, deliberately. `notify()` refuses to write a row
 * between a blocked pair, and `inbox()` filters the actor again on the way out,
 * because a block filed after the fact must retire the notifications that came
 * before it — the block is symmetric and removes a person from every surface,
 * and an inbox is a surface.
 *
 * Mutes are checked once, and only on the two feed-shaped kinds. A publication
 * by someone you follow is a list entry, so muting them stops it being written.
 * A reply, a mention or a moderation notice is addressed to you by name; muting
 * is the soft control (§2.5) and it does not gap a conversation, so it does not
 * touch those. Muting cannot silence your own inbox either: a reader may mute a
 * tag that happens to sit on their own piece, and filtering the inbox by mutes
 * would then hide the replies to it.
 */

export const NOTIFICATION_KINDS = [
  "comment",
  "reply",
  "mention",
  "publish",
  "series_part",
  "scheduled",
  "moderation",
] as const;

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export type NotificationRow = {
  id: string;
  kind: string;
  actor_id: string | null;
  actor_handle: string | null;
  post_id: string | null;
  post_title: string | null;
  post_handle: string | null;
  comment_id: string | null;
  comment_body: string | null;
  read_at: number | null;
  created_at: number;
};

/* ————— reading an inbox ————— */

const INBOX_FROM = `
    FROM notifications n
    LEFT JOIN users    a  ON a.id = n.actor_id
    LEFT JOIN posts    p  ON p.id = n.post_id
    LEFT JOIN users    pa ON pa.id = p.author_id
    LEFT JOIN comments c  ON c.id = n.comment_id
`;

/**
 * One reader's inbox, as it stands now rather than as it stood when the rows
 * were written.
 *
 * The post scope is the shelf's, not the feed's (`listing: "readable"`): a
 * reply to a comment on an unlisted piece belongs in its author's inbox, and so
 * does one on their own draft, but nobody else's draft ever does. Mutes are off
 * for the reason given at the top of this file.
 *
 * The two `IS NULL` arms are what keeps the join honest in both directions. A
 * notification about a piece that has been deleted has nothing left to point
 * at, so it drops out — which is what `ON DELETE CASCADE` says in the migration
 * and is therefore true whether or not the connection is enforcing it. A
 * notification that never named a piece — a moderation notice about an account
 * — is untouched by the same clause.
 */
function inbox(userId: string): Clause {
  const posts = postScope(userId, { listing: "readable", mutes: false });
  return and(
    { sql: "n.user_id = ?", params: [userId] },
    notBlocked(userId, "n.actor_id"),
    { sql: `(n.post_id IS NULL OR (p.id IS NOT NULL AND ${posts.sql}))`, params: posts.params },
    { sql: "(n.comment_id IS NULL OR c.id IS NOT NULL)", params: [] },
  );
}

/**
 * The header's number.
 *
 * It shares `inbox()` with the list below rather than counting the table, so
 * the count and the page can never disagree — a "3" that opens onto an empty
 * page is the failure this surface would be judged on, and it is exactly what a
 * second, simpler count query would produce the first time someone blocked a
 * commenter.
 */
export async function unreadCount(userId: string): Promise<number> {
  const scope = inbox(userId);
  const row = await one<{ n: number }>(
    `SELECT COUNT(*) AS n ${INBOX_FROM} WHERE n.read_at IS NULL AND ${scope.sql}`,
    ...scope.params,
  );
  return row?.n ?? 0;
}

/** The page itself: newest first, grouped into days by the page. */
export async function notificationsFor(userId: string, limit = 100): Promise<NotificationRow[]> {
  const scope = inbox(userId);
  return all<NotificationRow>(
    `SELECT n.id, n.kind, n.actor_id, n.post_id, n.comment_id, n.read_at, n.created_at,
            a.handle  AS actor_handle,
            p.title   AS post_title,
            pa.handle AS post_handle,
            c.body    AS comment_body
     ${INBOX_FROM}
      WHERE ${scope.sql}
      ORDER BY n.created_at DESC
      LIMIT ?`,
    ...scope.params,
    limit,
  );
}

/**
 * Opening the page is the acknowledgement (§2.4) — there is no per-item
 * dismissal to perform, and nothing to press.
 *
 * unscoped: this touches no post and no comment. It is keyed on the reader's
 * own id and marks rows that are already theirs, so the worst a wrong id could
 * do is mark the caller's own inbox read.
 */
export async function markAllRead(userId: string): Promise<void> {
  await run(
    "UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL",
    now(),
    userId,
  );
}

/* ————— writing one ————— */

type NotifyInput = {
  userId: string;
  kind: NotificationKind;
  actorId?: string | null;
  postId?: string | null;
  commentId?: string | null;
};

/**
 * Write one notification, or decline to.
 *
 * Three refusals, in this order: an unknown kind (nothing outside §2.4's
 * vocabulary is writable), a notification to yourself about your own act, and a
 * notification across a block. The block check is the shared guard from
 * lib/visibility.ts, the same one that refuses the reply and the reaction — a
 * blocked person cannot reach someone by mentioning them any more than they can
 * by answering them.
 */
export async function notify(input: NotifyInput): Promise<void> {
  const { userId, kind, actorId = null, postId = null, commentId = null } = input;
  if (!userId) return;
  if (!(NOTIFICATION_KINDS as readonly string[]).includes(kind)) return;
  if (actorId && actorId === userId) return;
  if (actorId && (await blockedBetween(userId, actorId))) return;
  await run(
    `INSERT INTO notifications (id, user_id, kind, actor_id, post_id, comment_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    uid(),
    userId,
    kind,
    actorId,
    postId,
    commentId,
    now(),
  );
}

export type CommentNotice = {
  commentId: string;
  postId: string;
  /** Whose piece it is, and whose remark is being answered — both established
      by `addComment` before it wrote the row, and passed in rather than read
      again so this module never has to re-derive who may reply to whom. */
  postAuthorId: string;
  parentAuthorId?: string | null;
  actorId: string;
  body: string;
};

/**
 * Everything one new remark can be worth telling someone about, at most once
 * each.
 *
 * A person appears in this map once: whoever wrote the remark being answered
 * hears "reply" rather than "comment", and someone named in a remark that was
 * already addressed to them is not told twice. The order the arms are written
 * in is that precedence, and it runs from the most specific relationship to the
 * least.
 *
 * unscoped: the two ids this reads are handed in by `addComment`, which has
 * already resolved the piece and the parent remark and checked both against the
 * blocks. The only query here is over `users`, resolving written handles to
 * real accounts.
 */
export async function notifyOnComment(notice: CommentNotice): Promise<void> {
  const { commentId, postId, postAuthorId, parentAuthorId = null, actorId, body } = notice;
  const recipients = new Map<string, NotificationKind>();

  if (parentAuthorId && parentAuthorId !== actorId) recipients.set(parentAuthorId, "reply");
  if (postAuthorId !== actorId && !recipients.has(postAuthorId)) {
    recipients.set(postAuthorId, "comment");
  }

  // The server's own parse, against real accounts. Nothing the client sent says
  // who was mentioned: a handle that does not exist stays plain text and
  // notifies nobody, and one that does exist is reached by its id, never by the
  // string in the body.
  for (const user of await resolveMentions(body)) {
    if (user.id !== actorId && !recipients.has(user.id)) recipients.set(user.id, "mention");
  }

  for (const [userId, kind] of recipients) {
    await notify({ userId, kind, actorId, postId, commentId });
  }
}

/** The accounts a body actually names. Handles are unique and lower-cased in
    `users`, so this is one indexed lookup for the whole remark. */
export async function resolveMentions(body: string): Promise<{ id: string; handle: string }[]> {
  const handles = mentionHandles(body);
  if (!handles.length) return [];
  return all<{ id: string; handle: string }>(
    `SELECT id, handle FROM users WHERE handle IN (${handles.map(() => "?").join(",")})`,
    ...handles,
  );
}

/**
 * The same question for a whole thread at once, and the renderer's half of the
 * mention rule: a handle is linked only if it came back from here.
 *
 * One query for the thread rather than one per remark, and a ceiling on how
 * many distinct handles are looked up, so a thread full of `@`s costs a
 * bounded query rather than a proportional one.
 */
export async function knownMentions(bodies: string[]): Promise<Set<string>> {
  const handles = new Set<string>();
  for (const body of bodies) {
    for (const handle of mentionHandles(body)) handles.add(handle);
  }
  if (!handles.size) return new Set();
  const asked = [...handles].slice(0, 200);
  const rows = await all<{ handle: string }>(
    `SELECT handle FROM users WHERE handle IN (${asked.map(() => "?").join(",")})`,
    ...asked,
  );
  return new Set(rows.map((r) => r.handle));
}

/**
 * §2.4's "someone you follow published" and "a series you follow has a new
 * part", which are one fan-out rather than two: a reader who follows both the
 * writer and the work hears about the chapter once, in the more specific of the
 * two voices.
 *
 * Called from `publishPost` and from `updatePostSettings`, because a draft made
 * public later is a publication too. It is idempotent for exactly that reason —
 * a piece flipped between draft and public repeatedly announces itself once,
 * and the row already in the table is what remembers that.
 *
 * unscoped: one piece, by id, read by its own author's action to decide whether
 * it is announceable at all. Nothing is listed to anyone here; who may hear
 * about it is decided below, per recipient.
 */
export async function notifyOnPublish(postId: string): Promise<void> {
  const post = await one<{
    author_id: string;
    series_id: string | null;
    visibility: string;
    published_at: number | null;
  }>("SELECT author_id, series_id, visibility, published_at FROM posts WHERE id = ?", postId);
  if (!post) return;
  // Only a public, published piece is announced. An unlisted one is reachable
  // by its URL and by nothing else, which is the entire meaning of unlisted;
  // telling every follower it exists would be publishing it.
  if (post.visibility !== "public" || post.published_at == null) return;

  const already = await one(
    "SELECT 1 FROM notifications WHERE post_id = ? AND kind IN ('publish', 'series_part') LIMIT 1",
    postId,
  );
  if (already) return;

  const recipients = new Map<string, NotificationKind>();
  const followers = await all<{ id: string }>(
    "SELECT follower_id AS id FROM follows WHERE followee_id = ?",
    post.author_id,
  );
  for (const f of followers) recipients.set(f.id, "publish");
  if (post.series_id) {
    const readers = await all<{ id: string }>(
      "SELECT user_id AS id FROM series_follows WHERE series_id = ?",
      post.series_id,
    );
    for (const r of readers) recipients.set(r.id, "series_part");
  }
  recipients.delete(post.author_id);
  if (!recipients.size) return;

  for (const muted of await mutedAgainst([...recipients.keys()], post.author_id, post.series_id, postId)) {
    recipients.delete(muted);
  }

  for (const [userId, kind] of recipients) {
    await notify({ userId, kind, actorId: post.author_id, postId });
  }
}

/**
 * Which of these readers have muted this writer, this series, or a tag on this
 * piece.
 *
 * This is `notMuted()` from lib/visibility.ts asked backwards, and that is why
 * it is written out rather than composed: there, the reader is a parameter and
 * the post is a set of columns — "what may this person see". Here the post is
 * three known values and the reader is the column — "who wants to hear about
 * this". The same three arms, the same table, the opposite unknown.
 */
async function mutedAgainst(
  userIds: string[],
  authorId: string,
  seriesId: string | null,
  postId: string,
): Promise<Set<string>> {
  const rows = await all<{ user_id: string }>(
    `SELECT DISTINCT m.user_id FROM mutes m
      WHERE m.user_id IN (${userIds.map(() => "?").join(",")})
        AND ((m.kind = 'author' AND m.value = ?)
          OR (m.kind = 'series' AND m.value = ?)
          OR (m.kind = 'tag' AND m.value IN (SELECT t.tag FROM post_tags t WHERE t.post_id = ?)))`,
    ...userIds,
    authorId,
    seriesId,
    postId,
  );
  return new Set(rows.map((r) => r.user_id));
}
