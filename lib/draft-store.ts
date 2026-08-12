/**
 * §4.2's second tier: the `localStorage` mirror that stands between the
 * writer's keystrokes and everything that can go wrong on the way to the
 * server.
 *
 * It lives in `lib/` rather than inside the composer for two reasons. It is the
 * only part of the three-tier persistence that is pure — strings in, strings out
 * — and so the only part a test can hold still without a DOM. And the store is
 * passed in rather than reached for, so a test can hand it a `Map`, a store that
 * throws on `setItem`, or nothing at all, which are three of the failure modes
 * §4.2 names.
 *
 * **Every call here is wrapped.** Safari in private browsing throws from
 * `setItem` once a small quota is spent, some hardened browsers throw from
 * reading `window.localStorage` at all, and this code runs in the keystroke
 * path. An unhandled throw there would take the whole editor down in order to
 * report that the *backup* failed, which is the failure inverted.
 */

export type DraftMirror = {
  body: string;
  title: string;
  /** Client wall-clock at the moment the mirror was written. It is compared
      against the server row's `updated_at`, so the two clocks have to be
      roughly in step; a badly skewed device is the known limitation of every
      last-write-wins recovery prompt, and the answer here is that the prompt
      never applies itself. */
  savedAt: number;
  /** The `docs.version` these keystrokes were typed on top of. */
  baseVersion: number;
};

export type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export const DRAFT_PREFIX = "inscription:draft:";

export function draftKey(docId: string): string {
  return `${DRAFT_PREFIX}${docId}`;
}

/**
 * The browser's own store, or null when there is not one to be had.
 *
 * Null is a normal answer, not an error: private windows, storage-disabled
 * profiles and server rendering all produce it. The caller's job is to say so
 * in the status line — §4.2 is explicit that a silent degradation here is the
 * same bug as a silent failure.
 */
export function localDraftStore(): StorageLike | null {
  try {
    const store = globalThis.localStorage;
    if (!store) return null;
    // Reading is not enough of a test: some browsers hand back a store that
    // reads fine and throws on the first write. A probe writes and removes one
    // key so the answer is about the operation the mirror actually performs.
    const probe = `${DRAFT_PREFIX}probe`;
    store.setItem(probe, "1");
    store.removeItem(probe);
    return store;
  } catch {
    return null;
  }
}

/** The mirror for a document, or null if there is none, it is unreadable, or it
    is not the shape this version writes. A corrupt entry is treated as absent
    rather than repaired — there is a server copy behind it, and guessing at
    half a parse is how a recovery bar offers someone nonsense. */
export function readDraft(store: StorageLike | null, docId: string): DraftMirror | null {
  if (!store) return null;
  try {
    const raw = store.getItem(draftKey(docId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const m = parsed as Record<string, unknown>;
    if (typeof m.body !== "string" || typeof m.title !== "string") return null;
    if (typeof m.savedAt !== "number" || typeof m.baseVersion !== "number") return null;
    return { body: m.body, title: m.title, savedAt: m.savedAt, baseVersion: m.baseVersion };
  } catch {
    return null;
  }
}

/**
 * Writes the mirror. `false` means this write did not land — quota spent,
 * storage blocked, or no store at all.
 *
 * A failed write leaves the PREVIOUS mirror in place. This used to delete it,
 * reasoning that a mirror silently older than the screen is worse than none;
 * that is wrong by an order of magnitude. The predecessor is at most one debounce
 * old — a few hundred milliseconds of typing — while deleting it costs the entire
 * session since the last confirmed save. The staleness is also not silent: the
 * recovery bar shows the mirror's own timestamp, so a writer is offered "from
 * 14:02" and can judge it. Keep the older copy; report the failure through the
 * return value, which is what puts "no local copy" in the status line.
 */
export function writeDraft(
  store: StorageLike | null,
  docId: string,
  mirror: DraftMirror,
): boolean {
  if (!store) return false;
  try {
    store.setItem(draftKey(docId), JSON.stringify(mirror));
    return true;
  } catch {
    return false;
  }
}

export function clearDraft(store: StorageLike | null, docId: string): void {
  if (!store) return;
  try {
    store.removeItem(draftKey(docId));
  } catch {
    /* a mirror that will not clear is stale, not lost; the next write replaces it */
  }
}

/**
 * Clears the mirror only if it still holds the words that were just saved.
 *
 * The key is `inscription:draft:<docId>` — per document, with no tab in it, and
 * two windows open on one chapter share it. Window A types a paragraph its save
 * has not yet landed; window B saves the same document; B's success then deleted
 * the key holding A's only copy, which is on no server and in no other place.
 *
 * Comparing before clearing is what makes the shared key safe: a confirmed save
 * may only retire the mirror of exactly its own text. Anything else in that slot
 * belongs to a writer who has not been saved yet, and it stays.
 */
export function clearDraftIfMatches(
  store: StorageLike | null,
  docId: string,
  saved: { body: string; title: string },
): void {
  if (!store) return;
  const mirror = readDraft(store, docId);
  if (!mirror) return;
  if (mirror.body !== saved.body || mirror.title !== saved.title) return;
  clearDraft(store, docId);
}

/* ————— the author's note, which is not a document ————— */

export const NOTE_PREFIX = "inscription:note:";

/**
 * §4.3 asks for author notes in the editor rather than only on the post page,
 * and the note has nowhere else to live yet: `posts.note` exists, `docs` has no
 * column for one, and `AGENTS.md` forbids writing a column in the deploy that
 * adds it. So a note drafted beside a chapter is held here, on this device,
 * until the piece is published and the note goes to the server with it.
 *
 * That is a real degradation and the editor says so in as many words under the
 * field, exactly as the mirror does when storage is unavailable. It is kept
 * separate from `DraftMirror` deliberately: `recoverable()` compares a mirror
 * against the server row, and a note the server has never held would make that
 * comparison meaningless.
 */
export function readNote(store: StorageLike | null, docId: string): string | null {
  if (!store) return null;
  try {
    return store.getItem(`${NOTE_PREFIX}${docId}`);
  } catch {
    return null;
  }
}

export function writeNote(store: StorageLike | null, docId: string, note: string): void {
  if (!store) return;
  try {
    if (note) store.setItem(`${NOTE_PREFIX}${docId}`, note);
    else store.removeItem(`${NOTE_PREFIX}${docId}`);
  } catch {
    /* the note is a draft of a paragraph, not the chapter; it degrades quietly */
  }
}

/**
 * Whether a mirror is worth putting in front of the writer on mount.
 *
 * The bodies must differ — offering to recover text identical to what is already
 * on screen teaches a writer to dismiss the bar without reading it, which is how
 * the bar stops working on the day it matters.
 *
 * Then the question is whether these keystrokes are ahead of the server, and the
 * answer comes from `docs.version` rather than from the clock. This used to ask
 * `mirror.savedAt > server.updatedAt`, comparing a stamp written by the browser
 * against one written by the database: a laptop a few minutes slow — which is
 * ordinary, not exotic — failed that test on every crash and was silently
 * offered no recovery at all, forever. `version` is issued by the server and
 * only ever increases, so a mirror typed on top of the version the server still
 * holds is unsaved work by definition, whatever either clock believes.
 *
 * The timestamp survives as a tie-breaker for mirrors written before versions
 * existed (`baseVersion` 0 against a server row that has moved on), and as the
 * text the bar shows the writer. Deliberately still not offered: a mirror typed
 * on a version OLDER than the server's, which is what another device saving
 * later looks like — the server has the newer text and this half of the pair
 * cannot say whether the older keystrokes were ever committed. It is not
 * offered, but neither is it deleted; nothing in this module removes a mirror on
 * the grounds of a comparison.
 */
export function recoverable(
  mirror: DraftMirror | null,
  server: { body: string; updatedAt: number; version?: number },
): DraftMirror | null {
  if (!mirror) return null;
  if (mirror.body === server.body) return null;
  if (typeof server.version === "number" && mirror.baseVersion > 0) {
    return mirror.baseVersion >= server.version ? mirror : null;
  }
  return mirror.savedAt > server.updatedAt ? mirror : null;
}
