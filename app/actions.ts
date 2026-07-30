"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { one, run, uid, now } from "@/lib/db";
import {
  createSession,
  createUser,
  currentUser,
  destroySession,
  hashPassword,
  requireUser,
  verifyPassword,
} from "@/lib/auth";
import { randomBytes } from "node:crypto";
import { countWords } from "@/lib/format";

export type ActionState = { error?: string; message?: string; recoveryCode?: string };

/* ————— accounts ————— */

export async function signUp(_prev: ActionState, form: FormData): Promise<ActionState> {
  const handle = String(form.get("handle") ?? "");
  const password = String(form.get("password") ?? "");
  const bio = String(form.get("bio") ?? "");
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
  const handle = String(form.get("handle") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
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
  await run("UPDATE users SET password_hash = ? WHERE id = ?", hashPassword(next), me.id);
  return { message: "Password changed." };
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
  const handle = String(form.get("handle") ?? "").trim().toLowerCase();
  const code = String(form.get("recoveryCode") ?? "").trim().toLowerCase();
  const next = String(form.get("newPassword") ?? "");
  const confirmation = String(form.get("confirmation") ?? "");
  if (!handle || !code || !next) return { error: "Enter your handle, recovery code, and new password." };
  if (next.length < 8) return { error: "Passwords need at least 8 characters." };
  if (next !== confirmation) return { error: "The new passwords don't match." };
  const user = await one<{ id: string }>("SELECT id FROM users WHERE handle = ?", handle);
  const recovery = user
    ? await one<{ recovery_hash: string }>("SELECT recovery_hash FROM account_recovery WHERE user_id = ?", user.id)
    : undefined;
  if (!user || !recovery || !verifyPassword(code, recovery.recovery_hash)) {
    return { error: "That recovery code isn't valid." };
  }
  await run("UPDATE users SET password_hash = ? WHERE id = ?", hashPassword(next), user.id);
  await run("DELETE FROM account_recovery WHERE user_id = ?", user.id);
  await run("DELETE FROM sessions WHERE user_id = ?", user.id);
  await createSession(user.id);
  redirect("/");
}

/* ————— reading ————— */

export async function toggleFollow(followeeId: string, path: string) {
  const me = await currentUser();
  if (!me || me.id === followeeId) return;
  const existing = await one(
    "SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?", me.id, followeeId,
  );
  if (existing) {
    await run("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?", me.id, followeeId);
  } else {
    await run("INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)",
      me.id, followeeId, now());
  }
  revalidatePath(path);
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
  revalidatePath(path);
}

export async function addComment(_prev: ActionState, form: FormData): Promise<ActionState> {
  const me = await currentUser();
  if (!me) return { error: "Sign in to reply." };

  const postId = String(form.get("postId") ?? "");
  const parentId = String(form.get("parentId") ?? "") || null;
  const body = String(form.get("body") ?? "").trim();
  if (!body) return { error: "Write something first." };

  const post = await one<{ author_id: string; comments_enabled: number; visibility: string }>(
    "SELECT author_id, comments_enabled, visibility FROM posts WHERE id = ?", postId,
  );
  if (!post) return { error: "That piece no longer exists." };
  if (post.visibility === "draft" && post.author_id !== me.id) {
    return { error: "That piece is not available." };
  }
  if (!post.comments_enabled) return { error: "The author has comments closed on this piece." };
  if (parentId) {
    const parent = await one("SELECT 1 FROM comments WHERE id = ? AND post_id = ?", parentId, postId);
    if (!parent) return { error: "That reply is no longer available." };
  }

  await run(
    "INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    uid(), postId, me.id, parentId, body, now(),
  );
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

  const title = String(form.get("title") ?? "").trim();
  const body = String(form.get("body") ?? "").trim();
  if (!title) return { error: "Give the piece a title." };
  if (!body) return { error: "There's nothing to publish yet." };

  const note = String(form.get("note") ?? "").trim();
  const genre = String(form.get("genre") ?? "");
  const requestedVisibility = String(form.get("visibility") ?? "public");
  const visibility = ["public", "unlisted", "draft"].includes(requestedVisibility)
    ? requestedVisibility
    : "public";
  const commentsEnabled = String(form.get("comments") ?? "on") === "on" ? 1 : 0;
  const tags = String(form.get("tags") ?? "")
    .split(",")
    .map((t) => t.trim().toLowerCase().replace(/\s+/g, "-"))
    .filter(Boolean)
    .slice(0, 8);

  // "Part of a series" either joins an existing one or starts a new one by name.
  let seriesId: string | null = null;
  let partNo: number | null = null;
  const seriesChoice = String(form.get("seriesId") ?? "");
  const newSeriesTitle = String(form.get("newSeries") ?? "").trim();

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
        comments_enabled, word_count, published_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, me.id, seriesId, partNo, title, body, note, genre, visibility,
    commentsEnabled, countWords(body), visibility === "draft" ? null : ts, ts, ts,
  );
  for (const tag of tags) {
    await run("INSERT OR IGNORE INTO post_tags (post_id, tag) VALUES (?, ?)", id, tag);
  }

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
  const note = String(form.get("note") ?? "").trim();
  await run(
    `UPDATE posts
        SET comments_enabled = ?, visibility = ?, note = ?,
            published_at = CASE
              WHEN ? = 'draft' THEN NULL
              WHEN published_at IS NULL THEN ?
              ELSE published_at
            END,
            updated_at = ?
      WHERE id = ?`,
    commentsEnabled, visibility, note, visibility, now(), now(), id,
  );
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
  revalidatePath("/");
  redirect(`/u/${me.handle}`);
}

/* ————— the text editor ————— */

export async function saveDoc(docId: string, title: string, body: string) {
  const me = await currentUser();
  if (!me) return { ok: false };
  const owns = await one(
    `SELECT 1 FROM docs d JOIN projects p ON p.id = d.project_id
      WHERE d.id = ? AND p.owner_id = ?`,
    docId, me.id,
  );
  if (!owns) return { ok: false };
  await run("UPDATE docs SET title = ?, body = ?, updated_at = ? WHERE id = ?",
    title, body, now(), docId);
  return { ok: true };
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
    title.trim() || "Untitled project", projectId, me.id);
  revalidatePath("/write");
}

export async function createProject(title: string) {
  const me = await currentUser();
  if (!me) return;
  const id = uid();
  await run("INSERT INTO projects (id, owner_id, title, created_at) VALUES (?, ?, ?, ?)",
    id, me.id, title.trim() || "Untitled project", now());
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
    String(parsed.project.title ?? "Imported project").slice(0, 200), projectId);
  await run("DELETE FROM docs WHERE project_id = ?", projectId);

  for (const [index, d] of docs.entries()) {
    await run(
      `INSERT INTO docs (id, project_id, parent_id, title, body, position, is_note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      idMap.get(sourceIds[index]),
      projectId,
      d.parent_id ? (idMap.get(String(d.parent_id)) ?? null) : null,
      String(d.title ?? "Untitled"),
      String(d.body ?? ""),
      Number(d.position ?? 0),
      d.is_note ? 1 : 0,
      now(),
      now(),
    );
  }
  revalidatePath("/write");
  return { ok: true };
}
