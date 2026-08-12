"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, db, one, run, uid, now } from "@/lib/db";
import {
  createSession,
  createUser,
  currentUser,
  destroyAllSessions,
  destroySession,
  hashPassword,
  requireUser,
  rotateSession,
  verifyPassword,
} from "@/lib/auth";
import { randomBytes } from "node:crypto";
import { feedPage, isFeedView, type FeedPage } from "@/lib/candidates";
import { LIMITS, REPORT_REASONS, countWords, normalizeBody, normalizeLine } from "@/lib/format";
import { isFeedTab, storeFeedTab } from "@/lib/prefs";
import {
  deleteCommentFromIndex,
  deletePostFromIndex,
  indexComment,
  indexPost,
} from "@/lib/search";
import { clearHistory } from "@/lib/library";
import { markAllRead, notify, notifyOnComment, notifyOnPublish } from "@/lib/notifications";
import { classify, type ReadingSample } from "@/lib/reading-signal";
import { blockedBetween, isMuteKind } from "@/lib/visibility";
import { isListVisibility, listItems } from "@/lib/lists";
import { callerKey, check, tooManyMessage } from "@/lib/ratelimit";
import { listRevisions, readRevision, snapshotDoc, snapshotIfChanged } from "@/lib/revisions";

export type ActionState = { error?: string; message?: string; recoveryCode?: string };

/**
 * Where a control was tapped, honoured only when it is a site-relative path.
 * `revalidatePath` is cheap to call and expensive to point at the wrong route,
 * and every one of these strings arrives from a client component.
 */
function revalidateFrom(path: string | null | undefined) {
  if (path && path.startsWith("/") && !path.startsWith("//")) revalidatePath(path);
}

/* ————— accounts ————— */

export async function signUp(_prev: ActionState, form: FormData): Promise<ActionState> {
  const handle = normalizeLine(form.get("handle"), LIMITS.handle);
  const password = String(form.get("password") ?? "");
  const bio = normalizeLine(form.get("bio"), LIMITS.bio);

  // Keyed on the caller rather than the handle: there is no account yet to
  // count against, and the abuse this stops is one machine making a hundred.
  const gate = await check("signUp", await callerKey());
  if (!gate.allowed) return { error: tooManyMessage(gate) };

  let userId: string;
  try {
    const user = await createUser(handle, password, bio);
    userId = user.id;
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not create that account." };
  }
  // Every writer gets a desk to work at from the moment they join.
  const projectId = uid();
  await run("INSERT INTO projects (id, owner_id, title, created_at) VALUES (?, ?, ?, ?)",
    projectId, userId, "Untitled project", now());
  await run(
    `INSERT INTO docs (id, project_id, parent_id, title, body, position, is_note, created_at, updated_at)
     VALUES (?, ?, NULL, ?, '', 0, 0, ?, ?)`,
    uid(), projectId, "Untitled", now(), now(),
  );
  await createSession(userId);
  redirect("/");
}

export async function signIn(_prev: ActionState, form: FormData): Promise<ActionState> {
  const handle = normalizeLine(form.get("handle"), LIMITS.handle).toLowerCase();
  const password = String(form.get("password") ?? "");

  // Keyed on the handle being attempted: the attack is a password list walked
  // against one account, and it is that account's door that has to get heavier.
  // The message says nothing about whether the handle exists.
  const gate = await check("signIn", handle || (await callerKey()));
  if (!gate.allowed) return { error: tooManyMessage(gate) };

  const row = await one<{ id: string; password_hash: string }>(
    "SELECT id, password_hash FROM users WHERE handle = ?",
    handle,
  );
  if (!row || !verifyPassword(password, row.password_hash)) {
    return { error: "That handle and password don't match." };
  }
  await createSession(row.id);
  redirect("/");
}

export async function signOut() {
  await destroySession();
  redirect("/");
}

export async function changePassword(_prev: ActionState, form: FormData): Promise<ActionState> {
  const me = await currentUser();
  if (!me) return { error: "Sign in to change your password." };
  const current = String(form.get("currentPassword") ?? "");
  const next = String(form.get("newPassword") ?? "");
  const confirmation = String(form.get("confirmation") ?? "");
  if (next.length < 8) return { error: "Passwords need at least 8 characters." };
  if (next !== confirmation) return { error: "The new passwords don't match." };
  const row = await one<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = ?", me.id);
  if (!row || !verifyPassword(current, row.password_hash)) {
    return { error: "Your current password isn't correct." };
  }
  if (verifyPassword(next, row.password_hash)) return { error: "Choose a new password." };
  if (next.length > 200) return { error: "Passwords can be at most 200 characters." };
  await run("UPDATE users SET password_hash = ? WHERE id = ?", hashPassword(next), me.id);
  // §2.5's rotation on privilege change. Changing a password is how someone
  // takes an account back, so every session that existed under the old one —
  // including whoever else was holding a cookie — stops working, and this
  // browser gets a new id rather than keeping the one it arrived with.
  await rotateSession(me.id);
  return { message: "Password changed. Every other signed-in device was signed out." };
}

/**
 * §2.5's "sign out everywhere". Deliberately takes no argument: the delete is
 * keyed on the session's own user id, so it cannot be pointed at anyone else,
 * and the caller ends up signed out here too — which is the honest reading of
 * "everywhere" and the only version that helps someone who suspects a device
 * they no longer hold is still signed in.
 */
export async function signOutEverywhere() {
  const me = await currentUser();
  if (!me) redirect("/login");
  await destroyAllSessions(me.id);
  await destroySession();
  redirect("/login");
}

export async function createRecoveryCode(_prev: ActionState, _form: FormData): Promise<ActionState> {
  const me = await currentUser();
  if (!me) return { error: "Sign in to create a recovery code." };
  const code = randomBytes(12).toString("hex").match(/.{1,4}/g)?.join("-") ?? "";
  await run(
    `INSERT INTO account_recovery (user_id, recovery_hash, created_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET recovery_hash = excluded.recovery_hash, created_at = excluded.created_at`,
    me.id,
    hashPassword(code),
    now(),
  );
  return { message: "Save this code somewhere secure. It replaces any earlier code.", recoveryCode: code };
}

export async function resetPassword(_prev: ActionState, form: FormData): Promise<ActionState> {
  const handle = normalizeLine(form.get("handle"), LIMITS.handle).toLowerCase();
  const code = normalizeLine(form.get("recoveryCode"), 64).toLowerCase();
  const next = String(form.get("newPassword") ?? "");
  const confirmation = String(form.get("confirmation") ?? "");
  if (!handle || !code || !next) return { error: "Enter your handle, recovery code, and new password." };
  if (next.length < 8) return { error: "Passwords need at least 8 characters." };
  if (next.length > 200) return { error: "Passwords can be at most 200 characters." };
  if (next !== confirmation) return { error: "The new passwords don't match." };

  // A recovery code is a password that cannot be changed by the person guessing
  // it, so this bucket matters more than the sign-in one.
  const gate = await check("resetPassword", handle);
  if (!gate.allowed) return { error: tooManyMessage(gate) };

  const user = await one<{ id: string }>("SELECT id FROM users WHERE handle = ?", handle);
  const recovery = user
    ? await one<{ recovery_hash: string }>("SELECT recovery_hash FROM account_recovery WHERE user_id = ?", user.id)
    : undefined;
  if (!user || !recovery || !verifyPassword(code, recovery.recovery_hash)) {
    return { error: "That recovery code isn't valid." };
  }
  await run("UPDATE users SET password_hash = ? WHERE id = ?", hashPassword(next), user.id);
  await run("DELETE FROM account_recovery WHERE user_id = ?", user.id);
  // The same rotation as a password change, and for a stronger reason: whoever
  // is holding the account's other sessions may be exactly who this recovery is
  // being used against. The code is single-use — it was deleted above.
  await rotateSession(user.id);
  redirect("/");
}

/* ————— reading ————— */

/**
 * Four hours. A single sitting longer than that is not a measurement of
 * reading, and `dwell_ms` is only ever compared against expected reading time,
 * so the ceiling only has to bound the absurd — a forged 10^9 would classify
 * every scroll-past as a deep read and poison the ranker for that reader.
 */
const MAX_DWELL_MS = 4 * 60 * 60 * 1000;

/**
 * The reading beacon's write path (§3.6): exactly two statements, a
 * `reading_progress` upsert and a `reading_events` upsert, and no recompute.
 * There is no `revalidatePath` here on purpose — a 30s heartbeat that discarded
 * the page cache would cost more than the signal is worth, and nothing renders
 * from this ledger yet.
 *
 * When a NEW event row is warranted, and when the sitting's existing row is
 * updated instead: `reading_events_sitting` makes the ledger unique on
 * `(user_id, post_id, created_at / 3600000)` — one row per reader, per post,
 * per hour. A heartbeat therefore rewrites the row for the hour it lands in;
 * only a return to the same post in a later hour opens a new one. Depth and
 * dwell go forward with `max()` so a sample sent while the reader has scrolled
 * back up cannot demote a read to a glance. `kind` takes the newest
 * classification rather than being recomputed from the maxed values: within a
 * sitting the sample only grows, so the newest reading is also the strongest,
 * and a client that sends a weaker sample can only weaken its own row.
 */
export async function recordReading(sample: ReadingSample): Promise<void> {
  // Reading is not tracked anonymously. No session, no ledger row — there is
  // no anonymous profile for a signal to belong to.
  const me = await currentUser();
  if (!me) return;

  const postId = String(sample?.postId ?? "");
  if (!postId) return;
  const post = await one<{ author_id: string; visibility: string; word_count: number }>(
    "SELECT author_id, visibility, word_count FROM posts WHERE id = ?",
    postId,
  );
  if (!post) return;
  // Visibility first, as everywhere else: a draft is author-only, and a reader
  // who cannot see a post cannot leave a trace against it.
  if (post.visibility === "draft" && post.author_id !== me.id) return;
  // An author rereading their own work is proofreading, not taste. Recording it
  // would train the feed on the writer's own back catalogue.
  if (post.author_id === me.id) return;
  // A block removes a person from every surface, and a ledger row is a surface
  // the ranker will read from later. Nothing about a blocked pair is measured.
  if (await blockedBetween(me.id, post.author_id)) return;

  const depth = Math.min(1, Math.max(0, Number.isFinite(sample?.depth) ? sample.depth : 0));
  const dwellMs = Math.min(
    MAX_DWELL_MS,
    Math.max(0, Number.isFinite(sample?.dwellMs) ? Math.round(sample.dwellMs) : 0),
  );
  // The client sends its own word count and the server ignores it. `posts`
  // holds the number the classifier normalizes against, and a forged
  // `wordCount: 1` would make eleven seconds a deep read of a novella.
  const wordCount = post.word_count;
  const kind = classify({ postId, depth, dwellMs, wordCount });
  const finished = kind === "read" || kind === "deep_read" ? 1 : 0;
  const ts = now();

  // Progress carries forward and never retreats. `finished` in particular is
  // `max()`ed rather than assigned: a reader who finishes a chapter and comes
  // back to reread the opening has still finished it. Dwell takes the max of
  // any single sitting rather than a running sum, because the beacon reports
  // cumulative time and a heartbeat that added its own total again would count
  // the same minutes on every tick.
  await run(
    `INSERT INTO reading_progress (user_id, post_id, depth, dwell_ms, finished, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, post_id) DO UPDATE SET
       depth      = max(reading_progress.depth, excluded.depth),
       dwell_ms   = max(reading_progress.dwell_ms, excluded.dwell_ms),
       finished   = max(reading_progress.finished, excluded.finished),
       updated_at = excluded.updated_at`,
    me.id, postId, depth, dwellMs, finished, ts,
  );

  // The conflict target repeats the index expression verbatim; SQLite matches
  // partial and expression indexes by the expression, not by name.
  await run(
    `INSERT INTO reading_events (id, user_id, post_id, kind, depth, dwell_ms, word_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, post_id, created_at / 3600000) DO UPDATE SET
       kind       = excluded.kind,
       depth      = max(reading_events.depth, excluded.depth),
       dwell_ms   = max(reading_events.dwell_ms, excluded.dwell_ms),
       created_at = excluded.created_at`,
    uid(), me.id, postId, kind, depth, dwellMs, wordCount, ts,
  );
}

/**
 * §3.7's erasure control, from `/library/history`. There is no ownership check
 * beyond the session because there is no id to check: the deletes name the
 * signed-in reader and take no argument, so this action cannot be pointed at
 * anyone else's ledger. It is irreversible, which is why the page confirms
 * before calling it.
 */
export async function clearReadingHistory(): Promise<void> {
  const me = await currentUser();
  if (!me) return;
  await clearHistory(me.id);
  revalidatePath("/library");
  revalidatePath("/library/history");
  // §3.7 puts this button beside the profile it destroys, and `/account` draws
  // that profile from `affinity` — a mirror still showing the tags a reader
  // just erased is the control appearing not to have worked. `/` goes too: the
  // ranked tab is scored from the rows this just deleted.
  revalidatePath("/account");
  revalidatePath("/");
}

export async function toggleFollow(followeeId: string, path: string) {
  const me = await currentUser();
  if (!me || me.id === followeeId) return;
  // A block ends a following relationship in both directions and refuses a new
  // one. Unfollowing is left possible so a block is never a trap that keeps a
  // follow row alive; only the insert is refused.
  const blocked = await blockedBetween(me.id, followeeId);
  const existing = await one(
    "SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?", me.id, followeeId,
  );
  if (existing) {
    await run("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?", me.id, followeeId);
  } else if (!blocked) {
    await run("INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)",
      me.id, followeeId, now());
  }
  revalidateFrom(path);
}

export async function toggleReaction(postId: string, kind: string, path: string) {
  const me = await currentUser();
  if (!me) return;
  if (!["held", "beautiful", "think"].includes(kind)) return;
  const post = await one<{ author_id: string; visibility: string }>(
    "SELECT author_id, visibility FROM posts WHERE id = ?",
    postId,
  );
  if (!post || (post.visibility === "draft" && post.author_id !== me.id)) return;
  // A reaction is a message to the author, quieter than a reply but still
  // addressed to them. A block stops it for the same reason it stops a reply.
  if (await blockedBetween(me.id, post.author_id)) return;
  const existing = await one(
    "SELECT 1 FROM reactions WHERE post_id = ? AND user_id = ? AND kind = ?",
    postId, me.id, kind,
  );
  if (existing) {
    await run("DELETE FROM reactions WHERE post_id = ? AND user_id = ? AND kind = ?",
      postId, me.id, kind);
  } else {
    await run("INSERT INTO reactions (post_id, user_id, kind) VALUES (?, ?, ?)", postId, me.id, kind);
  }
  revalidateFrom(path);
}

export async function addComment(_prev: ActionState, form: FormData): Promise<ActionState> {
  const me = await currentUser();
  if (!me) return { error: "Sign in to reply." };

  const postId = String(form.get("postId") ?? "");
  const parentId = String(form.get("parentId") ?? "") || null;
  const body = normalizeBody(form.get("body"), LIMITS.comment);
  if (!body) return { error: "Write something first." };

  // Counted per person rather than per piece: twenty replies in ten minutes is
  // a busy evening in one thread, and a flood spread across twenty threads.
  const gate = await check("addComment", me.id);
  if (!gate.allowed) return { error: tooManyMessage(gate) };

  const post = await one<{ author_id: string; comments_enabled: number; visibility: string }>(
    "SELECT author_id, comments_enabled, visibility FROM posts WHERE id = ?", postId,
  );
  if (!post) return { error: "That piece no longer exists." };
  if (post.visibility === "draft" && post.author_id !== me.id) {
    return { error: "That piece is not available." };
  }
  if (!post.comments_enabled) return { error: "The author has comments closed on this piece." };
  // §2.5: a block prevents replies. Checked against the author of the piece and
  // against the author of the remark being answered, because a thread under a
  // stranger's post is the other way a blocked person reaches someone. The
  // message is the same one an unavailable piece gets: whether a block exists
  // is the blocker's business, not the blocked party's.
  if (await blockedBetween(me.id, post.author_id)) {
    return { error: "You can't reply on this piece." };
  }
  let parentAuthorId: string | null = null;
  if (parentId) {
    const parent = await one<{ author_id: string }>(
      "SELECT author_id FROM comments WHERE id = ? AND post_id = ?", parentId, postId,
    );
    if (!parent) return { error: "That reply is no longer available." };
    if (await blockedBetween(me.id, parent.author_id)) {
      return { error: "You can't reply to that remark." };
    }
    parentAuthorId = parent.author_id;
  }

  const commentId = uid();
  await run(
    "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    commentId, postId, me.id, parentId, body, now(),
  );
  await indexComment({ id: commentId, postId, body });
  // §2.4. Three of the seven notifiable things happen here — a comment on
  // someone's piece, a reply to their remark, a mention of them by name — and
  // one person is told at most once about this remark however many of the three
  // apply to them. The mentions are parsed from the body the server just stored
  // and resolved against real accounts; nothing the client sent says who was
  // named. Both authorities above have already been checked against the blocks.
  await notifyOnComment({
    commentId,
    postId,
    postAuthorId: post.author_id,
    parentAuthorId,
    actorId: me.id,
    body,
  });
  revalidatePath(`/s/${postId}`);
  revalidatePath(`/s/${postId}/comments`);
  return {};
}

export async function deleteComment(commentId: string, postId: string) {
  const me = await currentUser();
  if (!me) return;
  const row = await one<{ author_id: string }>(
    "SELECT author_id FROM comments WHERE id = ?", commentId,
  );
  if (!row || row.author_id !== me.id) return;
  await run("DELETE FROM comments WHERE id = ?", commentId);
  await deleteCommentFromIndex(commentId);
  revalidatePath(`/s/${postId}`);
  revalidatePath(`/s/${postId}/comments`);
}

/* ————— publishing ————— */

export async function publishPost(_prev: ActionState, form: FormData): Promise<ActionState> {
  let me;
  try {
    me = await requireUser();
  } catch {
    return { error: "Sign in to publish." };
  }

  const title = normalizeLine(form.get("title"), LIMITS.title);
  const body = normalizeBody(form.get("body"), LIMITS.body);
  if (!title) return { error: "Give the piece a title." };
  if (!body) return { error: "There's nothing to publish yet." };

  const note = normalizeBody(form.get("note"), LIMITS.note);
  const genre = normalizeLine(form.get("genre"), 40);
  const requestedVisibility = String(form.get("visibility") ?? "public");
  const visibility = ["public", "unlisted", "draft"].includes(requestedVisibility)
    ? requestedVisibility
    : "public";
  const commentsEnabled = String(form.get("comments") ?? "on") === "on" ? 1 : 0;
  // §2.2's scheduling. Only a draft may carry a time: the cron flips drafts, so
  // a date on anything else would sit in the column doing nothing. A time
  // already past is treated as "now" rather than rejected — the next sweep would
  // publish it within minutes anyway, and refusing the writer's own intent over
  // a few seconds of clock is worse than honouring it.
  const publishAtRaw = String(form.get("publishAt") ?? "").trim();
  const parsed = publishAtRaw ? Date.parse(publishAtRaw) : NaN;
  const publishAt =
    visibility === "draft" && Number.isFinite(parsed) ? Math.max(parsed, now()) : null;
  // §2.5's authorial courtesy, written by the author and never by a moderator.
  // Empty means no warning. `cwSpoilerSafe` is the author's own judgement that
  // the wording can be read on a feed row without giving the work away.
  const contentWarning = normalizeLine(form.get("contentWarning"), LIMITS.contentWarning);
  const cwSpoilerSafe = contentWarning && String(form.get("cwSpoilerSafe") ?? "") === "on" ? 1 : 0;
  const tags = String(form.get("tags") ?? "")
    .split(",")
    .map((t) => normalizeLine(t, LIMITS.tag).toLowerCase().replace(/\s+/g, "-"))
    .filter(Boolean)
    .slice(0, 8);

  // "Part of a series" either joins an existing one or starts a new one by name.
  let seriesId: string | null = null;
  let partNo: number | null = null;
  const seriesChoice = String(form.get("seriesId") ?? "");
  const newSeriesTitle = normalizeLine(form.get("newSeries"), LIMITS.seriesTitle);

  if (seriesChoice === "__new" && newSeriesTitle) {
    seriesId = uid();
    await run("INSERT INTO series (id, author_id, title, created_at) VALUES (?, ?, ?, ?)",
      seriesId, me.id, newSeriesTitle, now());
    partNo = 1;
  } else if (seriesChoice && seriesChoice !== "__none") {
    const owns = await one("SELECT 1 FROM series WHERE id = ? AND author_id = ?", seriesChoice, me.id);
    if (owns) {
      seriesId = seriesChoice;
      const max = await one<{ m: number | null }>(
        "SELECT MAX(part_no) AS m FROM posts WHERE series_id = ?", seriesId,
      );
      partNo = (max?.m ?? 0) + 1;
    }
  }

  const id = uid();
  const ts = now();
  await run(
    `INSERT INTO posts
       (id, author_id, series_id, part_no, title, body, note, genre, visibility,
        comments_enabled, word_count, published_at, publish_at, created_at, updated_at,
        content_warning, cw_spoiler_safe)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, me.id, seriesId, partNo, title, body, note, genre, visibility,
    commentsEnabled, countWords(body), visibility === "draft" ? null : ts, publishAt, ts, ts,
    contentWarning, cwSpoilerSafe,
  );
  for (const tag of tags) {
    await run("INSERT OR IGNORE INTO post_tags (post_id, tag) VALUES (?, ?)", id, tag);
  }
  // The index is written here rather than by a trigger; see lib/search.ts. A
  // draft is indexed too, so a writer searching their own desk finds it — the
  // reader-facing query scopes with lib/visibility.ts like every other list.
  await indexPost({ id, title, body });

  // §2.4's "someone you follow published" and "a series you follow has a new
  // part", after the tags rather than before them: a reader who muted one of
  // this piece's tags is not told about it, and the tag rows have to exist for
  // the fan-out to know that. It declines to announce anything but a public,
  // published piece, so a draft saved here tells nobody.
  await notifyOnPublish(id);

  revalidatePath("/");
  revalidatePath(`/u/${me.handle}`);
  redirect(visibility === "draft" ? `/u/${me.handle}?tab=drafts` : `/s/${id}`);
}

export async function updatePostSettings(_prev: ActionState, form: FormData): Promise<ActionState> {
  const me = await currentUser();
  if (!me) return { error: "Sign in first." };
  const id = String(form.get("postId") ?? "");
  const post = await one<{ author_id: string }>("SELECT author_id FROM posts WHERE id = ?", id);
  if (!post || post.author_id !== me.id) return { error: "That isn't yours to edit." };

  const commentsEnabled = String(form.get("comments") ?? "on") === "on" ? 1 : 0;
  const requestedVisibility = String(form.get("visibility") ?? "public");
  const visibility = ["public", "unlisted", "draft"].includes(requestedVisibility)
    ? requestedVisibility
    : "public";
  const note = normalizeBody(form.get("note"), LIMITS.note);
  const contentWarning = normalizeLine(form.get("contentWarning"), LIMITS.contentWarning);
  const cwSpoilerSafe = contentWarning && String(form.get("cwSpoilerSafe") ?? "") === "on" ? 1 : 0;
  await run(
    `UPDATE posts
        SET comments_enabled = ?, visibility = ?, note = ?,
            content_warning = ?, cw_spoiler_safe = ?,
            published_at = CASE
              WHEN ? = 'draft' THEN NULL
              WHEN published_at IS NULL THEN ?
              ELSE published_at
            END,
            updated_at = ?
      WHERE id = ?`,
    commentsEnabled, visibility, note, contentWarning, cwSpoilerSafe,
    visibility, now(), now(), id,
  );
  // A draft made public here is a publication, and the followers who would have
  // been told at `publishPost` are told now instead. `notifyOnPublish` is
  // idempotent on the piece, so flipping it back to draft and public again
  // announces it once — the row already written is what remembers that.
  await notifyOnPublish(id);
  revalidatePath(`/s/${id}`);
  revalidatePath(`/u/${me.handle}`);
  return {};
}

export async function deletePost(postId: string) {
  const me = await currentUser();
  if (!me) return;
  const post = await one<{ author_id: string }>("SELECT author_id FROM posts WHERE id = ?", postId);
  if (!post || post.author_id !== me.id) return;
  await run("DELETE FROM posts WHERE id = ?", postId);
  await deletePostFromIndex(postId);
  revalidatePath("/");
  redirect(`/u/${me.handle}`);
}

/* ————— the text editor ————— */

/**
 * What the server holds for a document right now. Sent back on a conflict and
 * on a restore, so the editor can put the two versions side by side instead of
 * guessing which one to keep.
 */
export type DocState = { title: string; body: string; version: number; savedAt: number };

/**
 * §4.2's four outcomes, told apart by name rather than by a bare `ok: false`.
 *
 * The editor does something different with each, and all three failures keep
 * the writer's text where it is: `auth` raises the inline sign-in prompt and
 * replays the save afterwards, `conflict` raises the conflict bar, `forbidden`
 * is the door being shut on a document that is not this account's. Collapsing
 * them into one falsy answer is how a session expiry ends up looking like a
 * network blip and the retry ladder spins forever against a 401.
 */
export type SaveResult =
  | { ok: true; version: number; savedAt: number; truncated: boolean }
  | { ok: false; reason: "auth" }
  | { ok: false; reason: "forbidden" }
  | { ok: false; reason: "conflict"; server: DocState };

/** The document as the caller's own, or undefined. Every editor action below
    starts here, so there is one definition of who may touch a document. */
async function ownedDoc(docId: string, ownerId: string): Promise<DocState | undefined> {
  const row = await one<{ title: string; body: string; version: number; updated_at: number }>(
    `SELECT d.title, d.body, d.version, d.updated_at FROM docs d
       JOIN projects p ON p.id = d.project_id
      WHERE d.id = ? AND p.owner_id = ?`,
    docId, ownerId,
  );
  return row && { title: row.title, body: row.body, version: row.version, savedAt: row.updated_at };
}

/**
 * The autosave write, guarded by `docs.version` (migration 0006).
 *
 * The compare and the swap ride the same statement. Reading the version first
 * and then updating is the same bug with more steps — between the two round
 * trips to Turso the writer's other tab can land its save, and the words that
 * vanish are the ones nobody was looking at. `rowsAffected` is the answer: 1 is
 * a clean save, 0 means `baseVersion` was stale and the caller gets the server's
 * text back rather than having its own written over the top.
 *
 * `trim: false` on the body is load-bearing and is why `normalizeBody` takes the
 * option at all: autosave runs *while* someone is typing, and trimming would
 * delete the blank line they just made room with every time it fired.
 */
export async function saveDoc(
  docId: string,
  title: string,
  body: string,
  baseVersion: number,
): Promise<SaveResult> {
  const me = await currentUser();
  if (!me) return { ok: false, reason: "auth" };
  const doc = await ownedDoc(docId, me.id);
  if (!doc) return { ok: false, reason: "forbidden" };

  const cleanTitle = normalizeLine(title, LIMITS.docTitle) || "Untitled";
  const cleanBody = normalizeBody(body, LIMITS.body, { trim: false });
  const at = now();
  const res = await run(
    `UPDATE docs SET title = ?, body = ?, updated_at = ?, version = version + 1
      WHERE id = ? AND version = ?`,
    cleanTitle, cleanBody, at, docId, baseVersion,
  );
  if (res.rowsAffected === 0) return { ok: false, reason: "conflict", server: doc };

  await snapshotIfChanged(docId, cleanTitle, cleanBody, at);
  // A body over the ceiling is silently shorter than what is on screen, and a
  // save reported as clean when the server kept less than it was sent is the
  // exact failure §4.2 is about. The editor says so rather than the writer
  // finding out at publish.
  return { ok: true, version: baseVersion + 1, savedAt: at, truncated: body.length > LIMITS.body };
}

/** §4.3's revision history, without the bodies — see `lib/revisions.ts`. */
export async function docRevisions(docId: string) {
  const me = await currentUser();
  if (!me) return { ok: false as const, revisions: [] };
  const doc = await ownedDoc(docId, me.id);
  if (!doc) return { ok: false as const, revisions: [] };
  return { ok: true as const, revisions: await listRevisions(docId) };
}

/** One revision's text, for the compare pane and for reading before restoring. */
export async function docRevisionBody(docId: string, revisionId: string) {
  const me = await currentUser();
  if (!me) return { ok: false as const };
  const doc = await ownedDoc(docId, me.id);
  if (!doc) return { ok: false as const };
  const revision = await readRevision(docId, revisionId);
  if (!revision) return { ok: false as const };
  return { ok: true as const, title: revision.title, body: revision.body, createdAt: revision.created_at };
}

/**
 * Restore, which is an append and never an overwrite.
 *
 * The current body is snapshotted on the way past, so the state the writer
 * restored *away from* is itself in the history a second later. That is what
 * makes the button safe to press: a restore chosen by mistake is undone by
 * restoring the row it just created. The snapshot is unconditional here — the
 * 200-character gate is for autosave, and a writer who restores a version
 * differing by forty characters is owed the way back just the same.
 */
export async function restoreDocRevision(docId: string, revisionId: string, baseVersion: number) {
  const me = await currentUser();
  if (!me) return { ok: false as const, reason: "auth" as const };
  const doc = await ownedDoc(docId, me.id);
  if (!doc) return { ok: false as const, reason: "forbidden" as const };
  const revision = await readRevision(docId, revisionId);
  if (!revision) return { ok: false as const, reason: "missing" as const };

  const at = now();
  const res = await run(
    `UPDATE docs SET title = ?, body = ?, updated_at = ?, version = version + 1
      WHERE id = ? AND version = ?`,
    revision.title || "Untitled", revision.body, at, docId, baseVersion,
  );
  if (res.rowsAffected === 0) {
    return { ok: false as const, reason: "conflict" as const, server: doc };
  }
  await snapshotDoc(docId, doc.title, doc.body, at);
  revalidatePath("/write");
  return {
    ok: true as const,
    title: revision.title || "Untitled",
    body: revision.body,
    version: baseVersion + 1,
    savedAt: at,
  };
}

/**
 * Signing in again without going anywhere — §4.2's "never redirect a writer away
 * from unsaved text".
 *
 * `signIn` ends in `redirect("/")`, which is correct for the login page and
 * catastrophic in the editor: the writer whose session expired mid-chapter would
 * be navigated off the page holding the only copy of their last ten minutes. So
 * this is the same door with no navigation behind it — same password check, same
 * `signIn` rate-limit bucket keyed on the handle, same opaque session cookie.
 *
 * It does not verify that the handle is the one that owned the session before.
 * It cannot: there is no session left to compare against, and asking the client
 * who it used to be would be asking the untrusted half. Signing in as somebody
 * else simply fails the next save with `forbidden`, which keeps the local mirror
 * exactly as `auth` does.
 */
export async function reauthenticate(handle: string, password: string): Promise<ActionState> {
  const name = normalizeLine(handle, LIMITS.handle).toLowerCase();
  const gate = await check("signIn", name || (await callerKey()));
  if (!gate.allowed) return { error: tooManyMessage(gate) };
  const row = await one<{ id: string; password_hash: string }>(
    "SELECT id, password_hash FROM users WHERE handle = ?",
    name,
  );
  if (!row || !verifyPassword(password, row.password_hash)) {
    return { error: "That handle and password don't match." };
  }
  await createSession(row.id);
  return {};
}

export async function createDoc(projectId: string, parentId: string | null, isNote: boolean) {
  const me = await currentUser();
  if (!me) return;
  const owns = await one("SELECT 1 FROM projects WHERE id = ? AND owner_id = ?", projectId, me.id);
  if (!owns) return;
  if (parentId) {
    const parent = await one(
      "SELECT 1 FROM docs WHERE id = ? AND project_id = ? AND is_note = 0",
      parentId,
      projectId,
    );
    if (!parent) return;
  }
  const max = await one<{ m: number | null }>(
    "SELECT MAX(position) AS m FROM docs WHERE project_id = ? AND is_note = ?",
    projectId, isNote ? 1 : 0,
  );
  await run(
    `INSERT INTO docs (id, project_id, parent_id, title, body, position, is_note, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', ?, ?, ?, ?)`,
    uid(), projectId, parentId, isNote ? "New note" : "Untitled",
    (max?.m ?? 0) + 1, isNote ? 1 : 0, now(), now(),
  );
  revalidatePath("/write");
}

export async function deleteDoc(docId: string) {
  const me = await currentUser();
  if (!me) return;
  const owns = await one(
    `SELECT 1 FROM docs d JOIN projects p ON p.id = d.project_id WHERE d.id = ? AND p.owner_id = ?`,
    docId, me.id,
  );
  if (!owns) return;
  // `doc_revisions.doc_id` declares ON DELETE CASCADE, but SQLite only honours
  // that with `PRAGMA foreign_keys = ON`, which this build has never set — the
  // cascades throughout migration 0001 are documentation. Deleting the history
  // by hand is what actually happens, and a history whose document is gone is
  // unreachable weight.
  await run("DELETE FROM doc_revisions WHERE doc_id = ?", docId);
  await run("DELETE FROM docs WHERE id = ?", docId);
  revalidatePath("/write");
}

/** Promotes a Note into the Content tree, or demotes a Content doc to a Note.
    Demotion adopts any children into the parent rather than orphaning them. */
export async function toggleDocRole(docId: string) {
  const me = await currentUser();
  if (!me) return;
  const doc = await one<{ is_note: number; parent_id: string | null; project_id: string }>(
    `SELECT d.is_note, d.parent_id, d.project_id FROM docs d
       JOIN projects p ON p.id = d.project_id WHERE d.id = ? AND p.owner_id = ?`,
    docId, me.id,
  );
  if (!doc) return;
  if (doc.is_note) {
    await run("UPDATE docs SET is_note = 0, parent_id = NULL, updated_at = ? WHERE id = ?",
      now(), docId);
  } else {
    await run("UPDATE docs SET parent_id = ? WHERE parent_id = ?", doc.parent_id, docId);
    await run("UPDATE docs SET is_note = 1, parent_id = NULL, updated_at = ? WHERE id = ?",
      now(), docId);
  }
  revalidatePath("/write");
}

/** Reorders/nests within the Content tree. `mode` is before | after | into. */
export async function moveDoc(docId: string, targetId: string, mode: "before" | "after" | "into") {
  const me = await currentUser();
  if (!me || docId === targetId) return;
  const doc = await one<{ project_id: string }>(
    `SELECT d.project_id FROM docs d JOIN projects p ON p.id = d.project_id
      WHERE d.id = ? AND p.owner_id = ?`,
    docId, me.id,
  );
  const target = await one<{ parent_id: string | null; position: number; project_id: string }>(
    "SELECT parent_id, position, project_id FROM docs WHERE id = ?",
    targetId,
  );
  if (!doc || !target || doc.project_id !== target.project_id) return;

  // Refuse a move that would put a document inside its own subtree.
  let cursor: string | null = targetId;
  const guard = new Set<string>();
  while (cursor && !guard.has(cursor)) {
    if (cursor === docId) return;
    guard.add(cursor);
    const parentRow: { parent_id: string | null } | undefined = await one<{
      parent_id: string | null;
    }>("SELECT parent_id FROM docs WHERE id = ?", cursor);
    cursor = parentRow?.parent_id ?? null;
  }

  if (mode === "into") {
    const max = await one<{ m: number | null }>(
      "SELECT MAX(position) AS m FROM docs WHERE parent_id IS ?", targetId,
    );
    await run("UPDATE docs SET parent_id = ?, position = ?, is_note = 0 WHERE id = ?",
      targetId, (max?.m ?? 0) + 1, docId);
  } else {
    const base = mode === "before" ? target.position : target.position + 1;
    await run(
      `UPDATE docs SET position = position + 1
        WHERE project_id = ? AND parent_id IS ? AND position >= ? AND id != ?`,
      doc.project_id, target.parent_id, base, docId,
    );
    await run("UPDATE docs SET parent_id = ?, position = ?, is_note = 0 WHERE id = ?",
      target.parent_id, base, docId);
  }
  revalidatePath("/write");
}

export async function renameProject(projectId: string, title: string) {
  const me = await currentUser();
  if (!me) return;
  await run("UPDATE projects SET title = ? WHERE id = ? AND owner_id = ?",
    normalizeLine(title, LIMITS.title) || "Untitled project", projectId, me.id);
  revalidatePath("/write");
}

export async function createProject(title: string) {
  const me = await currentUser();
  if (!me) return;
  const id = uid();
  await run("INSERT INTO projects (id, owner_id, title, created_at) VALUES (?, ?, ?, ?)",
    id, me.id, normalizeLine(title, LIMITS.title) || "Untitled project", now());
  await run(
    `INSERT INTO docs (id, project_id, parent_id, title, body, position, is_note, created_at, updated_at)
     VALUES (?, ?, NULL, ?, '', 0, 0, ?, ?)`,
    uid(), id, "Untitled", now(), now(),
  );
  redirect(`/write?project=${id}`);
}

export async function deleteProject(projectId: string) {
  const me = await currentUser();
  if (!me) return;
  await run("DELETE FROM projects WHERE id = ? AND owner_id = ?", projectId, me.id);
  redirect("/write");
}

/** Replaces a project's contents from an exported JSON bundle. */
export async function importProject(projectId: string, payload: string) {
  const me = await currentUser();
  if (!me) return { ok: false, error: "Sign in first." };
  const owns = await one("SELECT 1 FROM projects WHERE id = ? AND owner_id = ?", projectId, me.id);
  if (!owns) return { ok: false, error: "That project isn't yours." };

  let parsed: { app?: string; project?: { title?: string; docs?: unknown[] } };
  try {
    parsed = JSON.parse(payload);
  } catch {
    return { ok: false, error: "That file isn't valid JSON." };
  }
  if (
    parsed.app !== "inscription" ||
    !parsed.project ||
    !Array.isArray(parsed.project.docs)
  ) {
    return { ok: false, error: "That isn't an Inscription export file." };
  }

  // Old ids are remapped so an import can't collide with anything already stored.
  const idMap = new Map<string, string>();
  const docs = parsed.project.docs as {
    id?: string; parent_id?: string | null; title?: string;
    body?: string; position?: number; is_note?: number;
  }[];
  if (docs.length === 0) {
    docs.push({
      id: "imported-root",
      parent_id: null,
      title: "Untitled",
      body: "",
      position: 0,
      is_note: 0,
    });
  }
  const sourceIds = docs.map((d, index) => String(d.id || `__row_${index}`));
  if (new Set(sourceIds).size !== sourceIds.length) {
    return { ok: false, error: "That export contains duplicate document IDs." };
  }
  for (const sourceId of sourceIds) idMap.set(sourceId, uid());

  await run("UPDATE projects SET title = ? WHERE id = ?",
    normalizeLine(parsed.project.title, LIMITS.title) || "Imported project", projectId);
  // The same unenforced cascade as in `deleteDoc`: the replaced documents take
  // their revision history with them rather than leaving it addressed to ids
  // that no longer exist.
  await run(
    "DELETE FROM doc_revisions WHERE doc_id IN (SELECT id FROM docs WHERE project_id = ?)",
    projectId,
  );
  await run("DELETE FROM docs WHERE project_id = ?", projectId);

  for (const [index, d] of docs.entries()) {
    await run(
      `INSERT INTO docs (id, project_id, parent_id, title, body, position, is_note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      idMap.get(sourceIds[index]),
      projectId,
      d.parent_id ? (idMap.get(String(d.parent_id)) ?? null) : null,
      normalizeLine(d.title, LIMITS.docTitle) || "Untitled",
      normalizeBody(d.body, LIMITS.body, { trim: false }),
      Number(d.position ?? 0),
      d.is_note ? 1 : 0,
      now(),
      now(),
    );
  }
  revalidatePath("/write");
  return { ok: true };
}

/* ————— bookmarks ————— */

/**
 * Save or unsave a piece. Bookmarks are the reader's own list — the composite
 * primary key on `(user_id, post_id)` makes the save idempotent, and every
 * statement here is scoped to the signed-in reader's id, so a forged `postId`
 * can only ever add to or remove from the caller's own list.
 *
 * `path` is where the reader tapped, so the row they are looking at redraws.
 * It is a client-supplied string, so it is only honoured when it is a
 * site-relative path: `revalidatePath` is cheap to call and expensive to point
 * at the wrong route. `/library` is always revalidated, because that is the
 * list this changes.
 */
export async function toggleBookmark(postId: string, path: string): Promise<void> {
  const me = await currentUser();
  if (!me) return;
  // Visibility is rechecked here rather than trusted from the page that drew
  // the control: a draft is author-only, so it cannot be saved by anyone else.
  // An unlisted piece can be — its URL is the permission, and a reader holding
  // it is entitled to keep it.
  const post = await one<{ author_id: string; visibility: string }>(
    "SELECT author_id, visibility FROM posts WHERE id = ?",
    postId,
  );
  if (!post || (post.visibility === "draft" && post.author_id !== me.id)) return;

  const existing = await one(
    "SELECT 1 FROM bookmarks WHERE user_id = ? AND post_id = ?",
    me.id, postId,
  );
  if (existing) {
    await run("DELETE FROM bookmarks WHERE user_id = ? AND post_id = ?", me.id, postId);
  } else {
    // OR IGNORE rather than a plain INSERT: two taps in flight at once would
    // otherwise turn the second one into a primary key violation.
    await run("INSERT OR IGNORE INTO bookmarks (user_id, post_id, created_at) VALUES (?, ?, ?)",
      me.id, postId, now());
  }

  revalidateFrom(path);
  revalidatePath(`/s/${postId}`);
  revalidatePath("/library");
}

/* ————— safety: blocking, muting, reporting (§2.5) ————— */

/**
 * Block or unblock a person.
 *
 * Blocking is the hard control. Its effect is symmetric even though its intent
 * is not: `lib/visibility.ts` filters both directions out of every list, so
 * neither party meets the other's work again, and `blockedBetween()` refuses
 * the reply, the reaction and the follow. Blocking also drops any follow that
 * already existed, in both directions — leaving one alive would keep the person
 * you blocked in your following feed.
 *
 * Nobody is notified, ever. A block is not an argument.
 */
export async function toggleBlock(targetId: string, path: string) {
  const me = await currentUser();
  if (!me || !targetId || me.id === targetId) return;
  const target = await one("SELECT 1 FROM users WHERE id = ?", targetId);
  if (!target) return;

  const existing = await one(
    "SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?", me.id, targetId,
  );
  if (existing) {
    await run("DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?", me.id, targetId);
  } else {
    await run(
      "INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)",
      me.id, targetId, now(),
    );
    await run(
      `DELETE FROM follows
        WHERE (follower_id = ? AND followee_id = ?) OR (follower_id = ? AND followee_id = ?)`,
      me.id, targetId, targetId, me.id,
    );
  }
  revalidateFrom(path);
  revalidatePath("/");
  revalidatePath("/account");
}

/**
 * Mute or unmute a tag, an author or a series.
 *
 * The soft control (§2.5, §3.7): it takes something out of this reader's lists
 * and out of ranking, and does nothing at all to a URL they open on purpose. A
 * muted author's piece still resolves at its address, which is the whole
 * difference between this and a block.
 *
 * `value` is polymorphic — a tag string, a user id, a series id — so it is
 * checked against the kind rather than trusted, and a mute whose referent later
 * disappears simply stops matching.
 */
export async function toggleMute(kind: string, value: string, path: string) {
  const me = await currentUser();
  if (!me || !isMuteKind(kind)) return;
  const clean = normalizeLine(value, kind === "tag" ? LIMITS.tag : 64).toLowerCase();
  if (!clean) return;
  // Muting yourself would empty your own feed of your own work with no control
  // anywhere to undo it from.
  if (kind === "author" && clean === me.id.toLowerCase()) return;

  const existing = await one(
    "SELECT 1 FROM mutes WHERE user_id = ? AND kind = ? AND value = ?", me.id, kind, clean,
  );
  if (existing) {
    await run("DELETE FROM mutes WHERE user_id = ? AND kind = ? AND value = ?", me.id, kind, clean);
  } else {
    await run(
      "INSERT OR IGNORE INTO mutes (user_id, kind, value, created_at) VALUES (?, ?, ?, ?)",
      me.id, kind, clean, now(),
    );
  }
  revalidateFrom(path);
  revalidatePath("/");
  revalidatePath("/account");
}

const TARGET_TYPES = ["post", "comment", "user"] as const;

/**
 * File a report against a post, a comment or a person.
 *
 * `target_type`/`target_id` is a polymorphic reference with no foreign key
 * behind it (see migration 0003), so this action is one of the three places
 * that keeps it honest: the type comes from the fixed set above, and the target
 * row is confirmed to exist and to be visible to the reporter before anything
 * is written. A draft nobody may read cannot be reported by someone who cannot
 * read it.
 *
 * The reported party is not notified. §2.5 is explicit: notification waits for
 * a moderator to act, which is `resolveReport` below.
 */
export async function submitReport(_prev: ActionState, form: FormData): Promise<ActionState> {
  const me = await currentUser();
  if (!me) return { error: "Sign in to report." };

  const targetType = String(form.get("targetType") ?? "");
  const targetId = String(form.get("targetId") ?? "");
  const reason = String(form.get("reason") ?? "");
  const detail = normalizeBody(form.get("detail"), LIMITS.reportDetail);
  if (!(TARGET_TYPES as readonly string[]).includes(targetType)) return { error: "Nothing to report." };
  if (!REPORT_REASONS.some((r) => r.id === reason)) return { error: "Choose a reason." };

  // The report queue is itself a surface someone can weaponise: ten an hour is
  // more than any honest reader files and few enough to be read by a person.
  const gate = await check("report", me.id);
  if (!gate.allowed) return { error: tooManyMessage(gate) };

  if (targetType === "post") {
    const post = await one<{ author_id: string; visibility: string }>(
      "SELECT author_id, visibility FROM posts WHERE id = ?", targetId,
    );
    if (!post) return { error: "That piece no longer exists." };
    if (post.visibility === "draft" && post.author_id !== me.id) {
      return { error: "That piece is not available." };
    }
    if (post.author_id === me.id) return { error: "That's your own piece." };
  } else if (targetType === "comment") {
    const comment = await one<{ author_id: string }>(
      "SELECT author_id FROM comments WHERE id = ?", targetId,
    );
    if (!comment) return { error: "That remark no longer exists." };
    if (comment.author_id === me.id) return { error: "That's your own remark." };
  } else {
    if (targetId === me.id) return { error: "That's you." };
    const user = await one("SELECT 1 FROM users WHERE id = ?", targetId);
    if (!user) return { error: "There's no such account." };
  }

  // One open report per person per target. A second one adds nothing to the
  // queue and doubles the work of reading it.
  const already = await one(
    `SELECT 1 FROM reports
      WHERE reporter_id = ? AND target_type = ? AND target_id = ? AND status = 'open'`,
    me.id, targetType, targetId,
  );
  if (already) return { message: "You've already reported this. A moderator will look at it." };

  await run(
    `INSERT INTO reports (id, reporter_id, target_type, target_id, reason, detail, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`,
    uid(), me.id, targetType, targetId, reason, detail, now(),
  );
  return { message: "Reported. A moderator will look at it." };
}

/**
 * Close a report. Moderators only, and the check is a fresh read of
 * `users.is_moderator` rather than anything the page passed in.
 *
 * `resolved` means action was taken and is the one path that notifies the
 * reported party (§2.5); `dismissed` means the complaint was read and found
 * groundless, and tells nobody — being reported and cleared is not news anyone
 * needs. A report whose target has since been deleted can still be closed: the
 * record of the complaint outlives the thing complained about.
 */
export async function resolveReport(reportId: string, outcome: "resolved" | "dismissed") {
  const me = await currentUser();
  if (!me) return;
  const mod = await one<{ is_moderator: number }>(
    "SELECT is_moderator FROM users WHERE id = ?", me.id,
  );
  if (!mod?.is_moderator) return;
  if (outcome !== "resolved" && outcome !== "dismissed") return;

  const report = await one<{ target_type: string; target_id: string; status: string }>(
    "SELECT target_type, target_id, status FROM reports WHERE id = ?", reportId,
  );
  if (!report || report.status !== "open") return;

  await run(
    "UPDATE reports SET status = ?, resolved_at = ?, resolver_id = ? WHERE id = ?",
    outcome, now(), me.id, reportId,
  );

  if (outcome === "resolved") {
    const owner = await targetOwner(report.target_type, report.target_id);
    if (owner) {
      // Through the one writer in lib/notifications.ts rather than an INSERT of
      // its own: two write paths into that table would be two places to forget
      // that §2.4's vocabulary is closed. There is no actor — a moderation
      // notice is the site speaking, and naming the moderator would turn a
      // decision into a person for the reported party to answer.
      await notify({
        userId: owner,
        kind: "moderation",
        postId: report.target_type === "post" ? report.target_id : null,
        commentId: report.target_type === "comment" ? report.target_id : null,
      });
    }
  }
  revalidatePath("/studio/moderation");
}

/** Whose content a report points at, or null if it has since been deleted. */
async function targetOwner(type: string, id: string): Promise<string | null> {
  if (type === "post") {
    const row = await one<{ author_id: string }>("SELECT author_id FROM posts WHERE id = ?", id);
    return row?.author_id ?? null;
  }
  if (type === "comment") {
    const row = await one<{ author_id: string }>("SELECT author_id FROM comments WHERE id = ?", id);
    return row?.author_id ?? null;
  }
  const row = await one<{ id: string }>("SELECT id FROM users WHERE id = ?", id);
  return row?.id ?? null;
}

/* ————— series follows (§2.2) ————— */

/**
 * Follow or unfollow a series.
 *
 * Serial readers follow the work, not only whoever writes it: an author with
 * four novels going is four different commitments, and a reader who wants the
 * next chapter of one of them should not have to take the other three.
 *
 * Nobody is notified that they have been followed — §2.4 is explicit that a new
 * follower is not a notification — and the row exists so that publishing the
 * next part can reach the people who asked for it.
 *
 * A block refuses the follow and leaves the unfollow working, exactly as
 * `toggleFollow` does: a block should never be a trap that keeps a row alive
 * with no control left to remove it from.
 */
export async function toggleSeriesFollow(seriesId: string, path: string) {
  const me = await currentUser();
  if (!me || !seriesId) return;
  const series = await one<{ author_id: string }>(
    "SELECT author_id FROM series WHERE id = ?", seriesId,
  );
  // Following your own work would put your own publications in your own
  // notifications, which is the shape of an engagement loop and no use to
  // anyone. The author already knows.
  if (!series || series.author_id === me.id) return;
  const blocked = await blockedBetween(me.id, series.author_id);

  const existing = await one(
    "SELECT 1 FROM series_follows WHERE user_id = ? AND series_id = ?", me.id, seriesId,
  );
  if (existing) {
    await run("DELETE FROM series_follows WHERE user_id = ? AND series_id = ?", me.id, seriesId);
  } else if (!blocked) {
    await run(
      "INSERT OR IGNORE INTO series_follows (user_id, series_id, created_at) VALUES (?, ?, ?)",
      me.id, seriesId, now(),
    );
  }
  revalidateFrom(path);
  revalidatePath(`/series/${seriesId}`);
}

/* ————— reading lists (§2.2) ————— */

/**
 * A ceiling on one list, for the same reason every string here has one: a table
 * with no bound is a table someone will put a million rows in. It is also what
 * makes the renumbering in `moveListItem` below affordable — a reorder rewrites
 * the list's positions, and that is a cheap statement over a shelf and an
 * expensive one over a database.
 */
const MAX_LIST_ITEMS = 500;

/**
 * The ownership check every list mutation starts with. Returns the list only
 * when the signed-in reader owns it; a list nobody may edit and a list that does
 * not exist are the same answer, deliberately — a stranger poking at ids learns
 * nothing about which of them are real.
 */
async function ownedList(listId: string, userId: string) {
  return one<{ id: string; visibility: string }>(
    "SELECT id, visibility FROM reading_lists WHERE id = ? AND owner_id = ?",
    listId,
    userId,
  );
}

/** Every write to a list is also a touch of the list, so /library and the
    profile tab order by "what I was last working on" rather than by when the
    list happened to be made. */
async function touchList(listId: string) {
  await run("UPDATE reading_lists SET updated_at = ? WHERE id = ?", now(), listId);
}

export async function createList(_prev: ActionState, form: FormData): Promise<ActionState> {
  const me = await currentUser();
  if (!me) return { error: "Sign in to make a reading list." };

  const title = normalizeLine(form.get("title"), LIMITS.title);
  if (!title) return { error: "Give the list a name." };
  // A description is a sentence about a shelf, not an essay, so it takes the
  // cap a bio takes rather than a piece's.
  const description = normalizeBody(form.get("description"), LIMITS.bio);
  const asked = String(form.get("visibility") ?? "");
  // Private unless something legible says otherwise. A new list is empty and
  // unfinished, and the safe state is the one that leaks nothing when a caller
  // forgets the field.
  const visibility = isListVisibility(asked) ? asked : "private";

  const id = uid();
  const at = now();
  await run(
    `INSERT INTO reading_lists (id, owner_id, title, description, visibility, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id, me.id, title, description, visibility, at, at,
  );
  revalidatePath("/library");
  revalidatePath(`/u/${me.handle}`);
  redirect(`/list/${id}`);
}

/** Rename a list, re-describe it, or change who may see it. Owner only, and the
    ownership is read out of the database rather than taken from the form. */
export async function updateList(_prev: ActionState, form: FormData): Promise<ActionState> {
  const me = await currentUser();
  if (!me) return { error: "Sign in to edit this list." };
  const listId = String(form.get("listId") ?? "");
  const list = await ownedList(listId, me.id);
  if (!list) return { error: "That list is not yours to edit." };

  const title = normalizeLine(form.get("title"), LIMITS.title);
  if (!title) return { error: "Give the list a name." };
  const description = normalizeBody(form.get("description"), LIMITS.bio);
  const asked = String(form.get("visibility") ?? "");
  // An unrecognised value keeps whatever the list already had. Falling back to
  // the default here would quietly make a public list private on a typo.
  const visibility = isListVisibility(asked) ? asked : list.visibility;

  await run(
    "UPDATE reading_lists SET title = ?, description = ?, visibility = ?, updated_at = ? WHERE id = ?",
    title, description, visibility, now(), listId,
  );
  revalidatePath(`/list/${listId}`);
  revalidatePath("/library");
  revalidatePath(`/u/${me.handle}`);
  return { message: "Saved." };
}

/** Delete a list. The membership rows go with it through `ON DELETE CASCADE`;
    nothing happens to the pieces themselves, which were never the list's. */
export async function deleteList(listId: string) {
  const me = await currentUser();
  if (!me) return;
  const list = await ownedList(listId, me.id);
  if (!list) return;
  await run("DELETE FROM reading_lists WHERE id = ?", listId);
  revalidatePath("/library");
  revalidatePath(`/u/${me.handle}`);
  redirect("/library");
}

/**
 * Put a piece in a list.
 *
 * Two checks, and they are different questions. The list must be the caller's
 * own — a list is one person's shelf and nobody else adds to it. The piece must
 * be one the caller can actually read: a draft belongs to its author alone, so
 * it is refused for anyone else, while an unlisted piece is allowed because its
 * URL is its permission and whoever holds it is entitled to keep it. Whether
 * anyone *else* may then see that row in the list is not decided here — that is
 * `listItems()`, which scopes every row to whoever is reading.
 *
 * A blocked pair is refused outright rather than silently filtered: adding
 * someone's work to your shelf while a block stands between you is not a thing
 * to make possible and then hide.
 */
export async function addToList(listId: string, postId: string, path: string) {
  const me = await currentUser();
  if (!me) return;
  const list = await ownedList(listId, me.id);
  if (!list) return;

  const post = await one<{ author_id: string; visibility: string }>(
    "SELECT author_id, visibility FROM posts WHERE id = ?", postId,
  );
  if (!post || (post.visibility === "draft" && post.author_id !== me.id)) return;
  if (await blockedBetween(me.id, post.author_id)) return;

  const count = await one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM reading_list_items WHERE list_id = ?", listId,
  );
  // The piece may already be here, in which case this is not a new row and the
  // ceiling does not apply — the INSERT below is a no-op either way.
  if ((count?.n ?? 0) >= MAX_LIST_ITEMS) return;

  const last = await one<{ n: number }>(
    "SELECT COALESCE(MAX(position), -1) AS n FROM reading_list_items WHERE list_id = ?", listId,
  );
  // OR IGNORE says the rule the primary key already states: a list holds a
  // piece once. Two taps in flight would otherwise be a constraint violation.
  await run(
    "INSERT OR IGNORE INTO reading_list_items (list_id, post_id, position, note, added_at) VALUES (?, ?, ?, '', ?)",
    listId, postId, (last?.n ?? -1) + 1, now(),
  );
  await touchList(listId);
  revalidateFrom(path);
  revalidatePath(`/list/${listId}`);
}

export async function removeFromList(listId: string, postId: string, path: string) {
  const me = await currentUser();
  if (!me) return;
  const list = await ownedList(listId, me.id);
  if (!list) return;
  await run("DELETE FROM reading_list_items WHERE list_id = ? AND post_id = ?", listId, postId);
  await touchList(listId);
  revalidateFrom(path);
  revalidatePath(`/list/${listId}`);
}

/**
 * Move one piece one place up or down.
 *
 * "One place" means one place in the list the owner is looking at, which is not
 * the same as one row in the table. A list holds every piece ever put in it,
 * and `listItems()` shows the ones its reader may still open — a piece its
 * author has taken back to draft is a membership row with nothing to draw. The
 * page's arrows are drawn against the visible run (the first row has no "Up"),
 * so a move that stepped over the raw rows would swap the piece with something
 * nobody can see and leave the list looking exactly as it did.
 *
 * The whole list is then renumbered from the resulting order rather than two
 * rows trading `position` values. Positions can arrive tied or gapped — a row
 * inserted before this action existed carries the column's default of 0 — and a
 * swap between two ties would move nothing at all while appearing to work.
 * Renumbering is O(list) statements against a shelf that `MAX_LIST_ITEMS`
 * bounds, and it leaves the order it just wrote true rather than approximately
 * true.
 */
export async function moveListItem(listId: string, postId: string, direction: "up" | "down") {
  const me = await currentUser();
  if (!me) return;
  if (direction !== "up" && direction !== "down") return;
  const list = await ownedList(listId, me.id);
  if (!list) return;

  // Ordered exactly as `listItems()` orders it, so the reader is rearranging
  // the list they can see rather than a different one underneath it.
  const rows = await all<{ post_id: string }>(
    "SELECT post_id FROM reading_list_items WHERE list_id = ? ORDER BY position ASC, added_at ASC",
    listId,
  );
  const visible = await listItems({ id: listId, owner_id: me.id }, me.id);
  const shown = rows
    .map((row, index) => ({ postId: row.post_id, index }))
    .filter((row) => visible.some((item) => item.post_id === row.postId));

  const at = shown.findIndex((row) => row.postId === postId);
  const neighbour = direction === "up" ? at - 1 : at + 1;
  if (at < 0 || neighbour < 0 || neighbour >= shown.length) return;

  const from = shown[at].index;
  // The neighbour's own place in the table. Splicing at that index puts the
  // moved row before it when moving up, and — because removing the row first
  // shifts everything after it down one — after it when moving down, which is
  // what "one place" means in each direction.
  const to = shown[neighbour].index;
  const [moved] = rows.splice(from, 1);
  rows.splice(to, 0, moved);

  for (const [i, row] of rows.entries()) {
    await run(
      "UPDATE reading_list_items SET position = ? WHERE list_id = ? AND post_id = ?",
      i, listId, row.post_id,
    );
  }
  await touchList(listId);
  revalidatePath(`/list/${listId}`);
}

/* ————— notifications (§2.4) ————— */

/**
 * Mark this reader's inbox read. Opening `/notifications` is the whole gesture
 * (§2.4) — there is no per-item dismissal, so the page calls this once it has
 * the rows it is about to render.
 *
 * It takes no argument for the same reason `signOutEverywhere` does not: the
 * UPDATE is keyed on the session's own user id and cannot be pointed at anyone
 * else's inbox. Nothing is revalidated here — this runs while the page that
 * called it is rendering, and asking Next to invalidate a route mid-render is
 * an error rather than a refresh. The header's count is recomputed on the next
 * navigation, which is the next time it is drawn.
 */
export async function markNotificationsRead(): Promise<void> {
  const me = await currentUser();
  if (!me) return;
  await markAllRead(me.id);
}

/* ————— the feed (§3.7) ————— */

/**
 * Remember which tab this reader is reading in (§3.7).
 *
 * The tabs are links, because a tab that was a form button would lose prefetch
 * and would put a mutation between a reader and a page they only wanted to
 * look at. So the page renders whichever tab the URL asks for, and this is
 * called once afterwards, from the client, when the tab on screen is not the
 * one on record. A reader who never changes tabs never writes a row.
 *
 * Only the three tabs of §3.7 are storable. `top` is a sort someone asks for
 * by name rather than a place the feed should put them back into tomorrow.
 */
export async function setFeedTab(tab: string): Promise<void> {
  const me = await currentUser();
  if (!me || !isFeedTab(tab)) return;
  await storeFeedTab(me.id, tab);
}

/**
 * §3.7's two soft controls on a feed row: *show me less like this*, and *not
 * interested*.
 *
 * Both take the piece off this reader's ranked feed by writing `feed_seen`,
 * because §3.7 requires the control to take effect on the next page and a
 * control that visibly does nothing teaches a reader to stop using it.
 *
 * They differ in what they say about the reader, and the difference is §3.1's.
 * That table names the −6.0 weight `dismiss ("show me less")`, so that is the
 * label carrying it: a dismissal is spent by the fifteen-minute recompute
 * across the piece's author, series, genre and every one of its tags, which is
 * the control that changes what the feed is *made of*. `not interested` is the
 * lighter act — this piece, not this kind — and files no judgement about the
 * writer or the tags, because "I don't want this story" is not evidence that
 * the reader is done with slipstream.
 *
 * The ledger row is written with the same conflict target as the reading
 * beacon, since a dismissal usually lands in the same hour as the sitting that
 * provoked it. The dismissal wins that hour: it is the reader's last word about
 * the piece, and letting the earlier `read` stand would score +3.0 for a story
 * they just asked to see less of.
 */
export async function dismissPost(postId: string, mode: string, path: string): Promise<void> {
  const me = await currentUser();
  if (!me) return;
  const id = String(postId ?? "");
  if (!id) return;
  const post = await one<{ author_id: string; visibility: string; word_count: number }>(
    "SELECT author_id, visibility, word_count FROM posts WHERE id = ?",
    id,
  );
  if (!post) return;
  // The same three refusals the beacon makes, for the same reasons: a piece
  // this reader may not read leaves no trace of them, an author's own work is
  // not feed material to begin with, and nothing about a blocked pair is
  // recorded.
  if (post.visibility === "draft" && post.author_id !== me.id) return;
  if (post.author_id === me.id) return;
  if (await blockedBetween(me.id, post.author_id)) return;

  const ts = now();
  // The row is refreshed rather than ignored. `feed_seen`'s primary key is
  // (user, post) and `seen_at` is the only thing it carries, and the read side
  // applies its own 24-hour horizon to that column — so a row left over from a
  // sitting two days ago is invisible to the filter while still winning the
  // conflict, and every later dismissal of that piece would do nothing at all.
  await run(
    `INSERT INTO feed_seen (user_id, post_id, seen_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id, post_id) DO UPDATE SET seen_at = excluded.seen_at`,
    me.id, id, ts,
  );

  if (mode === "less") {
    await run(
      `INSERT INTO reading_events (id, user_id, post_id, kind, depth, dwell_ms, word_count, created_at)
       VALUES (?, ?, ?, 'dismiss', 0, 0, ?, ?)
       ON CONFLICT (user_id, post_id, created_at / 3600000) DO UPDATE SET
         kind       = 'dismiss',
         created_at = excluded.created_at`,
      uid(), me.id, id, post.word_count, ts,
    );
  }

  revalidateFrom(path);
  revalidatePath("/");
}

/**
 * §4.4's `Load more`: the next twenty rows of whichever tab the reader is in,
 * appended in place rather than replacing the page.
 *
 * There is no infinite scroll behind this (resolved decision 6) — it is asked
 * for, once per tap. `feedPage()` is the same function the page itself renders
 * from, so a continuation cannot disagree with the page it continues.
 *
 * `shown` is what the ranked tab has already handed this reader. It arrives
 * from the browser and is treated as such: capped, and only ever used to
 * *narrow* the answer. The rows it names are also written to `feed_seen` here,
 * which is the one place that table is written from — a reader who asks for
 * more has finished with what they had, whereas writing it during a render
 * would mean a reload could never show anyone the same feed twice.
 */
export async function moreFeed(request: {
  view?: string;
  genre?: string;
  tag?: string;
  length?: string;
  cursor?: { publishedAt: number; id: string } | null;
  shown?: string[];
}): Promise<FeedPage | null> {
  const me = await currentUser();
  const view = isFeedView(request?.view) ? request.view : "latest";
  // The ranked tab is the one that needs a reader. Everything else on this feed
  // is public and pages for a signed-out visitor exactly as it renders for one.
  if (view === "foryou" && !me) return null;

  const shown = Array.isArray(request?.shown)
    ? request.shown.filter((id) => typeof id === "string").slice(0, MAX_SHOWN)
    : [];
  if (me && shown.length) {
    const at = now();
    const client = await db();
    // Upserted for the same reason `dismissPost()` upserts: the dedup horizon
    // is read off `seen_at`, so a row this reader left behind in an earlier
    // sitting must be moved forward to this one rather than left to expire
    // under the page it was just reported on.
    await client.batch(
      shown.map((postId) => ({
        sql: `INSERT INTO feed_seen (user_id, post_id, seen_at) VALUES (?, ?, ?)
              ON CONFLICT(user_id, post_id) DO UPDATE SET seen_at = excluded.seen_at`,
        args: [me.id, postId, at],
      })),
    );
  }

  const cursor =
    request?.cursor &&
    Number.isFinite(request.cursor.publishedAt) &&
    typeof request.cursor.id === "string"
      ? { publishedAt: Number(request.cursor.publishedAt), id: request.cursor.id }
      : null;

  return feedPage(
    {
      view,
      genre: normalizeLine(request?.genre ?? "", LIMITS.tag) || undefined,
      tag: normalizeLine(request?.tag ?? "", LIMITS.tag) || undefined,
      length:
        request?.length === "short" || request?.length === "long" ? request.length : "any",
      cursor,
      shown,
    },
    me?.id ?? null,
    now(),
  );
}

/** A browser may name at most this many pieces as already seen. The number is
    ten pages of §4.4's twenty; past that the request is a client with a bug or
    a caller trying to write rows, and neither deserves an unbounded batch. */
const MAX_SHOWN = 200;
