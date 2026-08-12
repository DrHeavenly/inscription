"use client";

import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { usePrefs, TEMPLATES } from "@/app/prefs";
import {
  createDoc,
  createProject,
  deleteDoc,
  deleteProject,
  importProject,
  moveDoc,
  renameProject,
  restoreDocRevision,
  saveDoc,
  toggleDocRole,
  type DocState,
} from "@/app/actions";
import { commaNumber, countWords } from "@/lib/format";
import {
  clearDraft,
  clearDraftIfMatches,
  localDraftStore,
  readDraft,
  readNote,
  recoverable,
  writeDraft,
  writeNote,
  type DraftMirror,
  type StorageLike,
} from "@/lib/draft-store";
import {
  OPEN_DOUBLE,
  dialogueLine,
  normalizePasted,
  replaceAll,
  sceneBreak,
  smartPunctuation,
  togglePrefix,
  wrapSelection,
  type Edit,
} from "@/lib/editing";
import { wikiTargets } from "@/lib/markdown";
import { ReaderSurface, SettingsDrawer } from "./reader";
import { Prose } from "./prose";
import { AuthorNote } from "./author-note";
import { PublishModal, type SeriesOption } from "./publish-modal";
import {
  CompareDialog,
  ConflictBar,
  ReauthBar,
  RecoveryBar,
  RevisionHistory,
} from "./editor-safety";
import { FindBar, scrollCaretIntoView, typewriterScroll } from "./editor-tools";
import { openShortcutSheet, registerShortcuts } from "./shortcuts";
import { Brand } from "./brand";

export type DocRecord = {
  id: string;
  parent_id: string | null;
  title: string;
  body: string;
  position: number;
  is_note: number;
  /** The optimistic-concurrency counter from migration 0006. Every save rides
      on the value the editor loaded, and a mismatch is a conflict rather than
      an overwrite. */
  version: number;
  updated_at: number;
};

type FlatNode = { doc: DocRecord; depth: number; hasKids: boolean };

/* ————— §4.2's three tiers, and the numbers that separate them ————— */

/** The mirror is close enough to the keystroke to be worth having and far
    enough from it to cost nothing: a fast typist writes it twice a second. */
const MIRROR_MS = 300;

/** Idle before the server hears about it. */
const SAVE_MS = 1_200;

/**
 * The checkpoint. Idle debouncing alone has a hole in it that only shows up in
 * the sessions that matter most: someone in flow does not pause for 1200ms, so
 * the timer is cancelled on every keystroke and an hour of writing never leaves
 * the tab. Thirty seconds of continuous typing forces a save regardless.
 */
const CHECKPOINT_MS = 30_000;

/** 1s, 2s, 4s, 8s, 16s, then every 30s for as long as it takes. */
const BACKOFF_CAP_MS = 30_000;

/**
 * How long one save may hang before the editor stops waiting on it.
 *
 * A Server Action offers nothing to abort, so this abandons the *answer* rather
 * than the request: the in-flight slot is released and the ladder takes over.
 * Long enough that a slow phone on a train is not fighting it, short enough that
 * a wedged request cannot silently own a document for the rest of a session.
 */
const SAVE_TIMEOUT_MS = 20_000;

/**
 * What the corner of the sheet is allowed to say. §4.2's rule is that it is
 * never optimistic: "Saved" appears only after the server has confirmed a write,
 * and every other state names the fact that words are sitting somewhere they
 * could still be lost from.
 *
 * `saving` covers the debounce as well as the request in flight. A writer who
 * has typed a sentence that has not reached the server yet is not looking at a
 * saved document, and a fourth word for the 1200ms in between would flicker
 * without telling anyone anything.
 */
type SaveView =
  | { kind: "saved" }
  | { kind: "saving" }
  | { kind: "retrying" }
  | { kind: "auth" }
  | { kind: "conflict" }
  | { kind: "forbidden" };

/** The prefix families `Mod+1/2/3` and `Mod+Shift+.` cycle within. */
const HEADINGS = /^#{1,6} +/;
const QUOTE = /^> ?/;

/**
 * §4.3's keys, as the shortcut sheet lists them.
 *
 * It is a module constant so the effect that registers it has nothing in its
 * dependency array — the sheet is the same table on every render — and so that
 * the list and the handlers below can be read against each other in one file.
 */
const EDITOR_KEYS: [string, string][] = [
  ["⌘/Ctrl ↵", "Scene break"],
  ["⌘/Ctrl ⇧ D", "New line of dialogue"],
  ["⌘/Ctrl B", "Bold"],
  ["⌘/Ctrl I", "Italic"],
  ["⌘/Ctrl 1 2 3", "Heading, and off again"],
  ["⌘/Ctrl ⇧ .", "Quote"],
  ["⌘/Ctrl F", "Find in this document"],
  ["⌘/Ctrl ⇧ H", "Find and replace"],
  ["⌘/Ctrl .", "Focus mode"],
  ["⌘/Ctrl ⇧ F", "Full screen"],
  ["⌘/Ctrl ⇧ P", "Preview as a reader sees it"],
  ["⌘/Ctrl S", "Save now"],
  ["⌘/Ctrl ,", "Format settings"],
  ["⌘/Ctrl /", "This sheet"],
  ["⌥ ↑ ↓", "Move a document up or down the outline"],
  ["⌥ → ←", "Nest a document, or lift it out"],
  ["[[", "Link to another document"],
];

const EDITOR_NOTE =
  "Documents save about a second after you stop typing, and at least every thirty seconds while you keep going. A copy is kept in this browser between saves, and earlier versions are under File ▸ Revision history.";

function statusWord(view: SaveView): string {
  switch (view.kind) {
    case "saved":
      return "Saved";
    case "saving":
      return "Saving…";
    case "retrying":
      return "Unsaved — retrying";
    case "auth":
      return "Unsaved — sign in below";
    case "conflict":
      return "Unsaved — changed elsewhere";
    case "forbidden":
      return "Unsaved — this document isn't yours";
  }
}

export function Composer({
  handle,
  projectId,
  projectTitle,
  projects,
  docs: initialDocs,
  series,
  tags,
}: {
  handle: string;
  projectId: string;
  projectTitle: string;
  projects: { id: string; title: string }[];
  docs: DocRecord[];
  series: SeriesOption[];
  /** The tag vocabulary already in use, for the publish modal's autocomplete.
      §2.2's fragmentation is a naming problem, and the cure is seeing that
      `slow-burn` exists before typing `slowburn`. */
  tags: string[];
}) {
  const router = useRouter();
  const { prefs, set: setPrefs, writerFontStack } = usePrefs();

  const [docs, setDocs] = useState(initialDocs);
  const [selId, setSelId] = useState(initialDocs.find((d) => !d.is_note)?.id ?? initialDocs[0]?.id ?? "");
  const [project, setProject] = useState(projectTitle);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [save, setSave] = useState<SaveView>({ kind: "saved" });
  const [mirroring, setMirroring] = useState(true);
  /**
   * Which documents the server stored short of what was sent, by id.
   *
   * A set rather than a boolean because the banner sits under whichever sheet is
   * open and speaks about *that* document. Shared, the next save of any other
   * document cleared it, retracting the one notice that this chapter's ending
   * never reached the server — and the overflow is in no revision either, since
   * a snapshot is taken of what was stored.
   */
  const [truncated, setTruncated] = useState<ReadonlySet<string>>(() => new Set());
  // A queue rather than one bar: a browser that crashed took every open
  // document down with it, and offering only the first would quietly drop the
  // rest. They are answered one at a time, oldest document first.
  const [recoveries, setRecoveries] = useState<
    // `server` is the body as it stood at mount, held rather than read back from
    // `docs` — a writer who starts typing before answering the bar would
    // otherwise see their own new keystrokes labelled "on the server".
    { docId: string; mirror: DraftMirror; server: string }[]
  >([]);
  const [conflict, setConflict] = useState<
    { docId: string; server: DocState; mine: { title: string; body: string } } | null
  >(null);
  const [compare, setCompare] = useState<
    { left: string; leftBody: string; right: string; rightBody: string } | null
  >(null);
  const [history, setHistory] = useState(false);
  const [focus, setFocus] = useState(false);
  const [barShown, setBarShown] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const [fileMenu, setFileMenu] = useState(false);
  const [preview, setPreview] = useState(false);
  /** Closed, finding, or finding and replacing. §4.3 keeps the replace field off
      the screen until `Mod+Shift+H` asks for it. */
  const [find, setFind] = useState<"off" | "find" | "replace">("off");
  const [selWords, setSelWords] = useState(0);
  const [note, setNote] = useState("");
  const [pasted, setPasted] = useState<{ words: number; simplified: boolean } | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; mode: "before" | "after" | "into" } | null>(null);
  const [wiki, setWiki] = useState<{ query: string; start: number } | null>(null);
  const [wikiIdx, setWikiIdx] = useState(0);
  const [, startTx] = useTransition();

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const mobileCloseRef = useRef<HTMLButtonElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  /** True while `applyEdit` is driving the textarea, so a substitution cannot
      re-enter the substitution rules on its own insertion. */
  const applyingRef = useRef(false);
  const pastedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrolledTo = useRef(0);

  /**
   * §4.3's session delta: how many words this sitting added, which is a
   * description of what happened rather than a target anyone owes. Captured on
   * the first render because that is when the sitting starts; a `useState`
   * initialiser would be re-run by Strict Mode's double render, and a ref set
   * once cannot be.
   */
  const sessionBase = useRef<number | null>(null);
  if (sessionBase.current === null) {
    sessionBase.current = initialDocs.reduce((n, d) => (d.is_note ? n : n + countWords(d.body)), 0);
  }

  /* ————— the machinery behind the three tiers ————— */

  // Tier 1 lives in `docs`, but every timer below fires outside React's render
  // and needs the current text at the instant it runs rather than at the instant
  // it was scheduled. `commitDocs` is the only writer of both, so the ref is
  // never a render behind the state.
  const docsRef = useRef(initialDocs);
  const storeRef = useRef<StorageLike | null>(null);
  /** `docs.version` per document, advanced by whatever the server confirms. */
  const versionsRef = useRef<Record<string, number>>({});
  /** Documents whose in-memory text is ahead of the last confirmed save. This
      is what `beforeunload` asks and what "Saved" is allowed to depend on. */
  const dirtyRef = useRef(new Set<string>());
  // Timers are per document, not per editor. A writer who types a line, switches
  // scene and types another has two documents in flight, and one shared timer
  // would cancel the first document's save on the second document's keystroke.
  const saveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const mirrorTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const inFlight = useRef(new Set<string>());
  // `scheduleSave` and `runSave` call each other, and a timer scheduled by one
  // render must reach the newest of the other. The ref is the knot, tied once.
  const runSaveRef = useRef<(docId: string) => Promise<void>>(async () => {});
  const attemptRef = useRef(0);
  /**
   * When each document was last sent, keyed by id.
   *
   * Per document rather than per editor because the checkpoint is a promise to
   * the document being typed in. Shared, a chapter whose saves keep failing kept
   * resetting the stamp, and the chapter actually under the caret was told a
   * save had just been attempted when none had — so the thirty-second checkpoint
   * never fired for it, which is exactly the hour-of-writing-never-leaves-the-tab
   * case the checkpoint exists to prevent.
   */
  const lastAttemptRef = useRef<Record<string, number>>({});
  /** The document whose save is waiting on a signed-in session, for the replay. */
  const replayRef = useRef<string | null>(null);
  const conflictRef = useRef(false);
  /** Set by Escape, cleared by the next key. While true, Tab leaves the
      textarea instead of indenting — the way out of an otherwise real keyboard
      trap, and the reason hijacking Tab here is defensible at all. */
  const tabEscapes = useRef(false);
  /** Same shape as `runSaveRef`: the key handler is registered once, and a
      function rebuilt every render would otherwise be a dependency of the effect
      that registers it — tearing the listener down on every keystroke. */
  const indentRef = useRef<(outdent: boolean) => void>(() => {});
  const sweptRef = useRef(false);

  const commitDocs = useCallback((next: DocRecord[] | ((cur: DocRecord[]) => DocRecord[])) => {
    const value = typeof next === "function" ? next(docsRef.current) : next;
    docsRef.current = value;
    setDocs(value);
  }, []);

  useEffect(() => {
    commitDocs((current) => {
      const local = new Map(current.map((doc) => [doc.id, doc]));
      // A refresh brings the tree back from the server — new order, new
      // siblings, a document someone else's tab renamed — but it must never
      // bring back the *body* of a document with unsaved keystrokes in it.
      // `moveDoc`, `toggleDocRole` and `importProject` all call
      // `router.refresh()`, and replacing the array outright rolled the writer's
      // last paragraph back to whatever the server happened to hold.
      return initialDocs.map((doc) => {
        const mine = local.get(doc.id);
        return mine && dirtyRef.current.has(doc.id)
          ? { ...doc, title: mine.title, body: mine.body }
          : doc;
      });
    });
    for (const doc of initialDocs) {
      // Only for documents this session has not seen. A refresh that lands while
      // a save is in flight carries a version older than the one the response is
      // about to confirm, and adopting it would manufacture a conflict.
      if (versionsRef.current[doc.id] === undefined) versionsRef.current[doc.id] = doc.version;
    }
    setSelId((current) =>
      initialDocs.some((doc) => doc.id === current)
        ? current
        : initialDocs.find((doc) => !doc.is_note)?.id ?? initialDocs[0]?.id ?? "",
    );
  }, [initialDocs, commitDocs]);
  useEffect(() => {
    setProject(projectTitle);
  }, [projectTitle]);

  const sel = docs.find((d) => d.id === selId) ?? docs[0];

  /** Tier 2. Synchronous, so it is safe to call from an unload path. */
  const writeMirror = useCallback((docId: string) => {
    const doc = docsRef.current.find((d) => d.id === docId);
    if (!doc) return;
    const ok = writeDraft(storeRef.current, docId, {
      body: doc.body,
      title: doc.title,
      savedAt: Date.now(),
      baseVersion: versionsRef.current[docId] ?? 0,
    });
    if (!ok) setMirroring(false);
  }, []);

  const scheduleSave = useCallback((docId: string, ms: number) => {
    const existing = saveTimers.current.get(docId);
    if (existing) clearTimeout(existing);
    saveTimers.current.set(
      docId,
      setTimeout(() => {
        saveTimers.current.delete(docId);
        void runSaveRef.current(docId);
      }, ms),
    );
  }, []);

  /**
   * Tier 3, and the only place the server is written from.
   *
   * The four outcomes are handled separately because they need four different
   * things from the writer, and every one of them keeps the local mirror. The
   * one case that clears it is a confirmed save of exactly the words the mirror
   * holds — which is the only moment at which there is genuinely nothing left to
   * recover.
   */
  const runSave = useCallback(
    async (docId: string) => {
      const doc = docsRef.current.find((d) => d.id === docId);
      if (!doc) return;
      // One request per document at a time, so two responses can never land out
      // of order against the same version counter. A second document may save
      // beside it; they touch different rows.
      if (inFlight.current.has(docId)) return scheduleSave(docId, 250);

      const pending = saveTimers.current.get(docId);
      if (pending) {
        clearTimeout(pending);
        saveTimers.current.delete(docId);
      }
      inFlight.current.add(docId);
      lastAttemptRef.current[docId] = Date.now();
      if (!conflictRef.current && !replayRef.current) setSave({ kind: "saving" });

      const sent = { title: doc.title, body: doc.body };
      const base = versionsRef.current[docId] ?? 0;
      let res: Awaited<ReturnType<typeof saveDoc>> | null = null;
      try {
        // A Server Action cannot be aborted, but the writer's editor must not
        // wait on it forever: a request that never settles used to hold `inFlight`
        // for the rest of the session, so that document could never be saved
        // again while the status line went on saying "Saving…". Racing a deadline
        // gives up on the answer, not on the words — the retry re-sends the same
        // base version, so if the lost request did commit, the retry comes back a
        // conflict whose server body matches ours and is absorbed above.
        res = await Promise.race([
          saveDoc(docId, sent.title, sent.body, base),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), SAVE_TIMEOUT_MS)),
        ]);
      } catch {
        // A dropped connection, a 500, a deploy mid-request. Indistinguishable
        // from here and all handled the same way: keep everything, climb the
        // ladder, say "retrying" rather than anything reassuring.
        res = null;
      }
      inFlight.current.delete(docId);

      if (res?.ok) {
        versionsRef.current[docId] = res.version;
        attemptRef.current = 0;
        setTruncated((prev) => {
          if (res.truncated === prev.has(docId)) return prev;
          const next = new Set(prev);
          if (res.truncated) next.add(docId);
          else next.delete(docId);
          return next;
        });
        const latest = docsRef.current.find((d) => d.id === docId);
        const moved = !latest || latest.body !== sent.body || latest.title !== sent.title;
        if (moved) {
          // The writer kept typing through the round trip. Still dirty, and the
          // mirror has to carry the new version so a crash recovers against the
          // right base.
          writeMirror(docId);
          scheduleSave(docId, SAVE_MS);
        } else if (res.truncated) {
          // The server stored less than was sent: `normalizeBody` caps a body at
          // LIMITS.body. The mirror is now the only copy of the tail, so it stays
          // and the document stays dirty. Clearing here — which is what an `ok`
          // response used to do — deleted the writer's overflow on every
          // subsequent save while the status line said "Saved".
          writeMirror(docId);
        } else {
          dirtyRef.current.delete(docId);
          // Only retires a mirror holding exactly these words. Another tab may
          // have written that key seconds ago with text no server has.
          clearDraftIfMatches(storeRef.current, docId, sent);
        }
        if (!conflictRef.current && !replayRef.current) {
          setSave(dirtyRef.current.size > 0 ? { kind: "saving" } : { kind: "saved" });
        }
        return;
      }

      writeMirror(docId);

      if (res && res.reason === "conflict") {
        // A save whose response never arrived still committed. The retry then
        // carries the base version it was born with, the server has already moved
        // past it, and it comes back as a conflict — against the writer's own
        // words. Left alone the bar offers "use the other version", and taking it
        // deletes the newer text it is confusingly showing as theirs.
        //
        // The tell is that the server's body is exactly what this client sent.
        // That is not a conflict, it is an acknowledgement that went missing, so
        // adopt the version and carry on.
        if (res.server.body === sent.body && res.server.title === sent.title) {
          versionsRef.current[docId] = res.server.version;
          attemptRef.current = 0;
          dirtyRef.current.delete(docId);
          clearDraftIfMatches(storeRef.current, docId, sent);
          if (!conflictRef.current && !replayRef.current) {
            setSave(dirtyRef.current.size > 0 ? { kind: "saving" } : { kind: "saved" });
          }
          return;
        }
        conflictRef.current = true;
        setConflict({ docId, server: res.server, mine: sent });
        setSave({ kind: "conflict" });
        return;
      }
      if (res && res.reason === "auth") {
        // No ladder here. Retrying against an expired session is a loop that
        // never terminates and never tells the writer why.
        replayRef.current = docId;
        setSave({ kind: "auth" });
        return;
      }
      if (res && res.reason === "forbidden") {
        setSave({ kind: "forbidden" });
        return;
      }

      const wait = Math.min(BACKOFF_CAP_MS, 1_000 * 2 ** attemptRef.current);
      attemptRef.current += 1;
      setSave({ kind: "retrying" });
      scheduleSave(docId, wait);
    },
    [scheduleSave, writeMirror],
  );

  runSaveRef.current = runSave;

  /** Everything the editor does on mount, in the order §4.2 states it. */
  useEffect(() => {
    if (sweptRef.current) return;
    sweptRef.current = true;
    // §4.3's first thirty seconds: the caret is already in the document. No
    // panel, no picker, nothing to dismiss before the first sentence.
    requestAnimationFrame(() => textareaRef.current?.focus());
    // On a phone the rails have already left the layout and the sheet is the
    // whole window, so focus mode is what the editor already looks like; making
    // it the state as well is what lets the chrome retract on scroll.
    if (window.matchMedia("(max-width: 900px)").matches) setFocus(true);
    const store = localDraftStore();
    storeRef.current = store;
    setMirroring(store !== null);
    if (!store) return;
    // The sweep runs exactly once, on mount, because that is the only moment at
    // which the mirror being newer than the server row can only mean a crash.
    // Once the writer starts typing the mirror is *supposed* to be ahead, and a
    // sweep that re-ran on every refresh would raise a recovery bar over text
    // the writer was in the middle of.
    const found: { docId: string; mirror: DraftMirror; server: string }[] = [];
    for (const doc of docsRef.current) {
      const mirror = recoverable(readDraft(store, doc.id), {
        body: doc.body,
        updatedAt: doc.updated_at,
      });
      if (mirror) found.push({ docId: doc.id, mirror, server: doc.body });
    }
    setRecoveries(found);
  }, []);

  /** §4.3's shortcut sheet is the site's, with a section added rather than a
      second sheet on the same key. */
  useEffect(() => registerShortcuts({ title: "Text editor", rows: EDITOR_KEYS, note: EDITOR_NOTE }), []);

  // The author's note follows the document, and lives on this device until the
  // piece is published — see lib/draft-store.ts for why it cannot live anywhere
  // better yet.
  useEffect(() => {
    setNote(readNote(storeRef.current, selId) ?? "");
  }, [selId]);

  useEffect(() => {
    const guard = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current.size === 0) return;
      e.preventDefault();
      // Browsers show their own wording and ignore anything set here; what
      // matters is that the page asked at all.
      e.returnValue = "";
    };
    // A phone discarding a background tab fires no `beforeunload`, and a frozen
    // desktop tab may not either. `visibilitychange` is the last event that is
    // reliably delivered, so the mirror is written there — synchronously, before
    // the save that may not get the chance to finish.
    const onHide = () => {
      if (document.visibilityState !== "hidden") return;
      for (const id of dirtyRef.current) {
        writeMirror(id);
        void runSaveRef.current(id);
      }
    };
    window.addEventListener("beforeunload", guard);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("beforeunload", guard);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [writeMirror]);

  useEffect(() => {
    const saves = saveTimers.current;
    const mirrors = mirrorTimers.current;
    const dirty = dirtyRef.current;
    return () => {
      for (const t of saves.values()) clearTimeout(t);
      for (const t of mirrors.values()) clearTimeout(t);
      // Unmounting cancels every pending save. The mirror is the tier that
      // survives it, so anything still dirty goes there on the way out.
      for (const id of dirty) writeMirror(id);
    };
  }, [writeMirror]);

  const selectDoc = (id: string) => {
    // Leaving a document is a commit point. What is pending goes to both the
    // mirror and the server now, under the outgoing document's own id and its
    // own version.
    if (sel && dirtyRef.current.has(sel.id)) {
      writeMirror(sel.id);
      void runSave(sel.id);
    }
    setSelId(id);
    setPreview(false);
    setMobileNav(false);
    // Both belong to the document being left: a match count from the last
    // chapter and a selection that no longer exists are two numbers describing
    // text that is not on the screen.
    setFind("off");
    setSelWords(0);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  /* ————— tree ————— */

  const content = useMemo(() => docs.filter((d) => !d.is_note), [docs]);
  const notes = useMemo(() => docs.filter((d) => d.is_note), [docs]);
  // Side statistics never need to keep pace with a keystroke. Deferring them
  // keeps the writing surface responsive as a project grows.
  const deferredDocs = useDeferredValue(docs);

  const flat = useMemo(() => {
    const byParent = new Map<string | null, DocRecord[]>();
    for (const d of content) {
      const list = byParent.get(d.parent_id) ?? [];
      list.push(d);
      byParent.set(d.parent_id, list);
    }
    for (const list of byParent.values()) list.sort((a, b) => a.position - b.position);

    const out: FlatNode[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const d of byParent.get(parent) ?? []) {
        const kids = byParent.get(d.id) ?? [];
        out.push({ doc: d, depth, hasKids: kids.length > 0 });
        if (kids.length && !collapsed[d.id]) walk(d.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [content, collapsed]);

  const wordStats = useMemo(() => {
    const byParent = new Map<string | null, string[]>();
    const own = new Map<string, number>();
    const subtree = new Map<string, number>();
    let total = 0;
    for (const doc of deferredDocs) {
      own.set(doc.id, countWords(doc.body));
      if (!doc.is_note) {
        total += own.get(doc.id) ?? 0;
        const children = byParent.get(doc.parent_id) ?? [];
        children.push(doc.id);
        byParent.set(doc.parent_id, children);
      }
    }
    const sum = (id: string): number => {
      const existing = subtree.get(id);
      if (existing !== undefined) return existing;
      const value = (own.get(id) ?? 0) + (byParent.get(id) ?? []).reduce((n, child) => n + sum(child), 0);
      subtree.set(id, value);
      return value;
    };
    for (const doc of deferredDocs) if (!doc.is_note) sum(doc.id);
    return { total, subtree };
  }, [deferredDocs]);

  const backlinks = useMemo(() => {
    if (!sel) return [];
    const target = sel.title.trim().toLowerCase();
    if (!target) return [];
    return deferredDocs
      .filter((d) => d.id !== sel.id && wikiTargets(d.body).some((t) => t.toLowerCase() === target))
      .map((d) => {
        const idx = d.body.toLowerCase().indexOf(`[[${target}`);
        const from = Math.max(0, idx - 30);
        return { id: d.id, title: d.title, snippet: `…${d.body.slice(from, from + 70).trim()}…` };
      });
  }, [deferredDocs, sel]);

  /** Reordering, for a keyboard. Dragging a row was the only way to move a
   *  document, which left the outline unreachable without a pointer. Alt with
   *  an arrow says the same four things a drag says: move above the row before
   *  me, below the row after me, inside it, or out to my parent's level. */
  const moveByKey = (e: React.KeyboardEvent, id: string, index: number) => {
    if (!e.altKey || e.metaKey || e.ctrlKey) return;
    const prev = flat[index - 1];
    const next = flat[index + 1];
    let target: { id: string; mode: "before" | "after" | "into" } | null = null;
    if (e.key === "ArrowUp" && prev) target = { id: prev.doc.id, mode: "before" };
    else if (e.key === "ArrowDown" && next) target = { id: next.doc.id, mode: "after" };
    else if (e.key === "ArrowRight" && prev) target = { id: prev.doc.id, mode: "into" };
    else if (e.key === "ArrowLeft") {
      // The nearest row above sitting one level shallower is the parent.
      const depth = flat[index].depth;
      for (let i = index - 1; i >= 0 && depth > 0; i -= 1) {
        if (flat[i].depth === depth - 1) {
          target = { id: flat[i].doc.id, mode: "after" };
          break;
        }
      }
    }
    if (!target || target.id === id) return;
    e.preventDefault();
    const move = target;
    startTx(async () => {
      await moveDoc(id, move.id, move.mode);
      router.refresh();
    });
  };

  /* ————— saving ————— */

  /**
   * The one entry point for a change to a document, and the head of all three
   * tiers: memory now, the mirror in 300ms, the server in 1200ms of quiet — or
   * immediately, if the writer has not stopped for thirty seconds.
   */
  const patchDoc = (id: string, patch: Partial<DocRecord>) => {
    commitDocs((ds) => ds.map((d) => (d.id === id ? { ...d, ...patch } : d)));
    dirtyRef.current.add(id);
    if (!conflictRef.current && !replayRef.current) setSave({ kind: "saving" });

    const mirrorTimer = mirrorTimers.current.get(id);
    if (mirrorTimer) clearTimeout(mirrorTimer);
    mirrorTimers.current.set(
      id,
      setTimeout(() => {
        mirrorTimers.current.delete(id);
        writeMirror(id);
      }, MIRROR_MS),
    );

    // A document nobody has sent yet has no stamp. Its first keystroke opens its
    // own checkpoint window rather than counting as thirty seconds overdue.
    const last = lastAttemptRef.current[id];
    if (last === undefined) lastAttemptRef.current[id] = Date.now();
    if (last !== undefined && Date.now() - last >= CHECKPOINT_MS) void runSave(id);
    else scheduleSave(id, SAVE_MS);
  };

  /* ————— applying an edit, and why it goes through execCommand ————— */

  /**
   * The one path by which anything other than typing changes the text.
   *
   * **Undo is the whole problem.** A controlled `<textarea>` whose value comes
   * back from React state has no history: setting `value` from a state update
   * replaces the node's content wholesale, and the browser — which owns the undo
   * stack and will not let anyone else write to it — throws that stack away. So
   * every helper the editor had before this was a one-way door. Bold a word,
   * press Mod+Z, and either nothing happened or the last ten minutes vanished.
   * §4.3 makes that unacceptable for smart punctuation in particular, and it is
   * the same defect for all of them.
   *
   * `document.execCommand("insertText")` is the answer, and as far as I can tell
   * the only one. It is deprecated and it is also the single remaining API that
   * inserts text into a field *as though the user had typed it*: the browser
   * pushes its own undo entry, the native `input` event fires, React's `onChange`
   * runs and the controlled value follows the DOM instead of overwriting it.
   * Because state ends up equal to what is already in the node, React's next
   * render writes nothing back and the stack survives.
   *
   * What that buys, concretely: the character a writer typed is committed first
   * and the substitution is a second entry on top of it, so one `Mod+Z` puts the
   * straight quote back rather than deleting the word — which is exactly §4.3's
   * requirement, and the reason smart punctuation can ship on by default.
   *
   * The fallback is the old behaviour rather than nothing: if `execCommand` is
   * gone or refuses, the text still lands and only undo is lost.
   */
  const applyEdit = (edit: Edit) => {
    const textarea = textareaRef.current;
    if (!textarea || !sel) return;
    textarea.focus();
    textarea.setSelectionRange(edit.start, edit.end);
    let native = false;
    applyingRef.current = true;
    try {
      native = document.execCommand("insertText", false, edit.text);
    } catch {
      native = false;
    } finally {
      applyingRef.current = false;
    }
    if (!native) {
      const value = textarea.value;
      patchDoc(sel.id, { body: value.slice(0, edit.start) + edit.text + value.slice(edit.end) });
    }
    textarea.setSelectionRange(edit.selectionStart, edit.selectionEnd);
    // The fallback's own render lands a frame later and would put the caret back
    // where the value came from; this is only for that path.
    if (!native) {
      requestAnimationFrame(() => textarea.setSelectionRange(edit.selectionStart, edit.selectionEnd));
    }
    // Guarded rather than unconditional: this runs on every curled quote, and a
    // state write per apostrophe is a render per apostrophe.
    if (toolsOpen) setToolsOpen(false);
  };

  const edit = (make: (body: string, from: number, to: number) => Edit) => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    // The textarea's own value, not `sel.body`: a keystroke that has not been
    // through a render yet is in the node and not in the state, and an edit
    // built against the older string would put its markers in the wrong place.
    applyEdit(make(textarea.value, textarea.selectionStart, textarea.selectionEnd));
  };

  /** The quote a dialogue line opens with, which is the writer's choice. */
  const openQuote = prefs.smartPunctuation ? OPEN_DOUBLE : '"';

  /**
   * Tab indents, Shift+Tab outdents, and Escape-then-Tab still leaves the field.
   *
   * A textarea that swallows Tab is a keyboard trap, which is why the escape
   * hatch is not optional: pressing Escape arms `tabEscapes`, so the very next
   * Tab moves focus the way the browser would have. The shortcut sheet says so,
   * because an escape hatch nobody knows about is not one.
   *
   * Two spaces rather than a tab character. `lib/markdown.ts` trims every line
   * before it parses, so leading whitespace carries no meaning in the rendered
   * piece at all — this is the writer's own view of their draft, and two spaces
   * are what survives a copy into anything else without becoming a code block.
   */
  const INDENT = "  ";

  const indentSelection = (outdent: boolean) =>
    edit((body, from, to) => {
      const lineStart = body.lastIndexOf("\n", from - 1) + 1;
      const spansLines = body.slice(from, to).includes("\n");

      if (!spansLines && !outdent) {
        // No selection to speak of: this is a caret asking for an indent.
        return {
          start: from,
          end: to,
          text: INDENT,
          selectionStart: from + INDENT.length,
          selectionEnd: from + INDENT.length,
        };
      }

      // A run of lines moves together, so a scene indented as a block stays one.
      const lineEnd = body.indexOf("\n", to) === -1 ? body.length : body.indexOf("\n", to);
      const block = body.slice(lineStart, lineEnd);
      const lines = block.split("\n");
      let firstDelta = 0;
      let total = 0;
      const moved = lines.map((line, i) => {
        if (outdent) {
          const cut = line.startsWith(INDENT) ? INDENT.length : line.startsWith(" ") ? 1 : 0;
          if (i === 0) firstDelta = -cut;
          total -= cut;
          return line.slice(cut);
        }
        if (i === 0) firstDelta = INDENT.length;
        total += INDENT.length;
        return INDENT + line;
      });

      return {
        start: lineStart,
        end: lineEnd,
        text: moved.join("\n"),
        selectionStart: Math.max(lineStart, from + firstDelta),
        selectionEnd: Math.max(lineStart, to + total),
      };
    });

  indentRef.current = indentSelection;

  /* ————— keyboard ————— */

  /** §4.3's full screen. A window with nothing in it but the sheet, which is
   *  what focus mode is for the page and this is for the machine. It is one
   *  `try` because a browser may refuse — iOS has no element full screen — and
   *  the writer already has `Mod+.` for the version that always works. */
  const toggleFullScreen = () => {
    try {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      else void shellRef.current?.requestFullscreen().catch(() => {});
    } catch {
      /* nothing to fall back to, and nothing worth saying about it */
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === "Escape") {
        // Arms the keyboard-trap escape hatch below, whatever else Escape closes.
        tabEscapes.current = true;
        if (wiki) return setWiki(null);
        if (toolsOpen) return setToolsOpen(false);
        if (find !== "off") return setFind("off");
        if (mobileNav) return setMobileNav(false);
        if (fileMenu) return setFileMenu(false);
        if (drawer) return setDrawer(false);
        if (preview) return setPreview(false);
        if (focus) {
          setFocus(false);
          setBarShown(true);
        }
        return;
      }

      // Tab, in the textarea and nowhere else. The wiki-link menu takes it first
      // when it is open — there Tab accepts the completion — and every other
      // control on the page keeps the browser's own behaviour.
      if (e.key === "Tab" && !mod && !wiki && e.target === textareaRef.current) {
        if (tabEscapes.current) {
          // Escape was the last key: let this Tab move focus, and re-arm nothing.
          tabEscapes.current = false;
          return;
        }
        e.preventDefault();
        indentRef.current(e.shiftKey);
        return;
      }
      if (e.key !== "Escape") tabEscapes.current = false;

      if (!mod) return;
      // Every binding below is a chord, and a chord is never a character
      // someone meant to type — so unlike the site's single-letter shortcuts
      // these stay live inside the textarea, which is where a writer is.
      const key = e.key.toLowerCase();
      if (key === ",") {
        e.preventDefault();
        setDrawer((d) => !d);
      } else if (key === "." && !e.shiftKey) {
        e.preventDefault();
        setFocus((f) => {
          setBarShown(f);
          return !f;
        });
      } else if (key === "f" && e.shiftKey) {
        e.preventDefault();
        toggleFullScreen();
      } else if (key === "f") {
        e.preventDefault();
        setFind("find");
      } else if (key === "h" && e.shiftKey) {
        e.preventDefault();
        setFind("replace");
      } else if (key === "p" && e.shiftKey) {
        e.preventDefault();
        setPreview((p) => !p);
      } else if (key === "/") {
        // `?` is how everyone else opens the sheet, and `?` inside a textarea is
        // a character. This is the same door for someone whose hands are in the
        // document.
        e.preventDefault();
        openShortcutSheet();
      } else if (key === "s" && sel) {
        e.preventDefault();
        writeMirror(sel.id);
        void runSave(sel.id);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [wiki, toolsOpen, mobileNav, fileMenu, drawer, find, preview, focus, runSave, writeMirror, sel]);

  /**
   * §4.3's typewriter scrolling, off unless the writer asked for it.
   *
   * It listens on the element rather than reacting to state because the caret
   * moves for reasons React never hears about — an arrow key, a click, a
   * selection dragged with the mouse — and one frame is coalesced per burst so
   * a fast typist measures once per paint rather than once per character.
   */
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!prefs.typewriter || preview || !textarea) return;
    let frame = 0;
    const run = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => typewriterScroll(textarea));
    };
    run();
    textarea.addEventListener("input", run);
    textarea.addEventListener("keyup", run);
    textarea.addEventListener("click", run);
    window.addEventListener("resize", run);
    return () => {
      cancelAnimationFrame(frame);
      textarea.removeEventListener("input", run);
      textarea.removeEventListener("keyup", run);
      textarea.removeEventListener("click", run);
      window.removeEventListener("resize", run);
    };
  }, [prefs.typewriter, preview, selId]);

  useEffect(() => {
    const timer = pastedTimer;
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  // Opening the drawer moves the keyboard into it; it is a panel over the page,
  // not a panel beside it, and the tab order should say so.
  useEffect(() => {
    if (mobileNav) mobileCloseRef.current?.focus();
  }, [mobileNav]);

  useEffect(() => {
    if (!fileMenu) return;
    const onDown = (e: MouseEvent) => {
      if (!footerRef.current?.contains(e.target as Node)) setFileMenu(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [fileMenu]);

  /* ————— wiki-link autocomplete ————— */

  const wikiMatches = useMemo(() => {
    if (!wiki) return [];
    const q = wiki.query.toLowerCase();
    return docs
      .filter((d) => d.id !== sel?.id && d.title.toLowerCase().includes(q))
      .slice(0, 6);
  }, [wiki, docs, sel]);

  const detectWiki = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const open = before.lastIndexOf("[[");
    if (open === -1) return setWiki(null);
    const between = before.slice(open + 2);
    if (between.includes("]]") || between.includes("\n")) return setWiki(null);
    setWiki({ query: between, start: open });
    setWikiIdx(0);
  };

  const acceptWiki = (title: string) => {
    const textarea = textareaRef.current;
    if (!wiki || !sel || !textarea) return;
    const link = `[[${title}]]`;
    const after = wiki.start + link.length;
    applyEdit({
      start: wiki.start,
      end: textarea.selectionStart,
      text: link,
      selectionStart: after,
      selectionEnd: after,
    });
    setWiki(null);
  };

  const insertMarkdown = (before: string, after = before, fallback = "text") =>
    edit((body, from, to) => wrapSelection(body, from, to, before, after, fallback));

  const prefixLines = (prefix: string, family: RegExp, fallback: string) =>
    edit((body, from, to) => togglePrefix(body, from, to, prefix, family, fallback));

  /**
   * §4.3's paste normalisation. The conversion itself is `lib/editing.ts`; what
   * belongs here is preferring the HTML flavour of the clipboard — the only one
   * that still knows which words were italic — and saying afterwards what was
   * dropped, once, in the hairline voice the save status uses.
   */
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const html = e.clipboardData.getData("text/html");
    const text = e.clipboardData.getData("text/plain");
    if (!html && !text) return;
    e.preventDefault();
    const textarea = e.currentTarget;
    const result = normalizePasted({ html, text }, { smartQuotes: prefs.smartPunctuation });
    const caret = textarea.selectionStart + result.text.length;
    applyEdit({
      start: textarea.selectionStart,
      end: textarea.selectionEnd,
      text: result.text,
      selectionStart: caret,
      selectionEnd: caret,
    });
    setPasted(result);
    if (pastedTimer.current) clearTimeout(pastedTimer.current);
    // A receipt rather than a state: it says what just happened and then stops
    // taking up a line under the sheet.
    pastedTimer.current = setTimeout(() => setPasted(null), 12_000);
  };

  /* ————— find and replace (§4.3) ————— */

  /** Puts the match in the textarea's own selection and scrolls it under the
   *  eye, without taking focus off the query the writer is still typing. */
  const showMatch = useCallback((start: number, end: number) => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.setSelectionRange(start, end);
    scrollCaretIntoView(textarea);
  }, []);

  const replaceMatch = (start: number, end: number, text: string) =>
    applyEdit({ start, end, text, selectionStart: start + text.length, selectionEnd: start + text.length });

  const replaceEverywhere = (query: string, replacement: string) => {
    const textarea = textareaRef.current;
    if (!textarea || !query) return;
    const result = replaceAll(textarea.value, query, replacement);
    if (result.count === 0) return;
    // §4.3 asks replace-all to confirm, and the confirmation names the number,
    // because the count is the part a writer can actually check before agreeing.
    const what = `${commaNumber(result.count)} ${result.count === 1 ? "match" : "matches"}`;
    if (!confirm(`Replace ${what} of “${query}” with “${replacement}”?`)) return;
    // One edit over the whole body, so one Mod+Z puts the chapter back.
    applyEdit({
      start: 0,
      end: textarea.value.length,
      text: result.body,
      selectionStart: 0,
      selectionEnd: 0,
    });
  };

  const closeFind = () => {
    setFind("off");
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  /** The selected-word half of §4.3's count. Set only when the number changes,
   *  because this runs on every caret movement and a state write per arrow key
   *  would re-render the tree for a number nobody can see change. */
  const countSelection = (textarea: HTMLTextAreaElement) => {
    const n =
      textarea.selectionEnd > textarea.selectionStart
        ? countWords(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd))
        : 0;
    setSelWords((current) => (current === n ? current : n));
  };

  /**
   * §4.3's mobile rule: the chrome gets out of the way on the way down the page
   * and comes back on the way up. Only on a narrow window, only in focus mode —
   * which on a phone is the default — and only past a threshold, so the bar does
   * not flicker under a thumb that is holding still.
   */
  const onWritingScroll = (textarea: HTMLTextAreaElement) => {
    if (!focus || !window.matchMedia("(max-width: 900px)").matches) return;
    const top = textarea.scrollTop;
    if (Math.abs(top - scrolledTo.current) < 24) return;
    const down = top > scrolledTo.current;
    scrolledTo.current = top;
    setBarShown(!down || top <= 0);
  };

  /* ————— file operations ————— */

  const exportJson = () => {
    const payload = {
      app: "inscription",
      exportVersion: 1,
      exportedAt: new Date().toISOString(),
      project: { title: project, docs },
    };
    download(`${project}.inscription.json`, JSON.stringify(payload, null, 2), "application/json");
    setFileMenu(false);
  };

  const compileMarkdown = () => {
    const lines: string[] = [`# ${project}`, ""];
    for (const { doc, depth } of flat) {
      lines.push(`${"#".repeat(Math.min(depth + 2, 6))} ${doc.title}`, "");
      if (doc.body.trim()) lines.push(doc.body.trim(), "");
    }
    download(`${project}.md`, lines.join("\n").replace(/\n{3,}/g, "\n\n"), "text/markdown");
    setFileMenu(false);
  };

  const onImportFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    const res = await importProject(projectId, text);
    if (!res.ok) alert(res.error);
    else router.refresh();
    setFileMenu(false);
  };

  /* ————— §4.2: the three decisions only the writer can make ————— */

  const recovery = recoveries[0] ?? null;
  const recoveredDoc = recovery && docs.find((d) => d.id === recovery.docId);

  const keepLocal = () => {
    if (!recovery) return;
    setSelId(recovery.docId);
    patchDoc(recovery.docId, { title: recovery.mirror.title, body: recovery.mirror.body });
    setRecoveries((rest) => rest.slice(1));
  };

  const discardLocal = () => {
    if (!recovery) return;
    clearDraft(storeRef.current, recovery.docId);
    setRecoveries((rest) => rest.slice(1));
  };

  /**
   * Keep this tab's body. The other tab's is not thrown away: the save that
   * created this conflict is the save that put it in the document's history,
   * so it is one File ▸ Revision history away for as long as retention holds.
   */
  const keepMine = () => {
    if (!conflict) return;
    versionsRef.current[conflict.docId] = conflict.server.version;
    conflictRef.current = false;
    setConflict(null);
    dirtyRef.current.add(conflict.docId);
    void runSave(conflict.docId);
  };

  /**
   * Take the server's body instead. This is the one control in the editor that
   * discards words on purpose, which is why `Compare` sits beside it and why
   * neither button is styled as the safe one — the writer has to have read both
   * before either is the right answer.
   */
  const takeTheirs = () => {
    if (!conflict) return;
    const { docId, server } = conflict;
    versionsRef.current[docId] = server.version;
    commitDocs((ds) =>
      ds.map((d) =>
        d.id === docId
          ? { ...d, title: server.title, body: server.body, version: server.version, updated_at: server.savedAt }
          : d,
      ),
    );
    dirtyRef.current.delete(docId);
    clearDraft(storeRef.current, docId);
    conflictRef.current = false;
    setConflict(null);
    setSave(dirtyRef.current.size > 0 ? { kind: "saving" } : { kind: "saved" });
  };

  /** §4.2's replay: the save that met an expired session, retried the moment
      there is a session again. Anything else left dirty goes with it. */
  const afterSignIn = () => {
    const first = replayRef.current;
    replayRef.current = null;
    setSave({ kind: "saving" });
    for (const id of new Set([first, ...dirtyRef.current].filter(Boolean) as string[])) {
      void runSave(id);
    }
  };

  /**
   * A restore has to happen against a document with nothing pending, or it
   * would replace keystrokes the history has never seen. So: flush first, and
   * refuse rather than guess if the flush did not land.
   */
  const restore = async (revisionId: string): Promise<string | null> => {
    if (!sel) return "No document is open.";
    const docId = sel.id;
    if (dirtyRef.current.has(docId)) {
      await runSave(docId);
      if (dirtyRef.current.has(docId)) {
        return "Your latest changes haven't reached the server yet, and restoring would lose them. Try again in a moment.";
      }
    }
    const res = await restoreDocRevision(docId, revisionId, versionsRef.current[docId] ?? 0);
    if (!res.ok) {
      if (res.reason === "conflict") {
        conflictRef.current = true;
        setConflict({ docId, server: res.server, mine: { title: sel.title, body: sel.body } });
        setSave({ kind: "conflict" });
        return "This document was changed somewhere else. Settle that first.";
      }
      if (res.reason === "auth") {
        replayRef.current = docId;
        setSave({ kind: "auth" });
        return "Your session expired. Sign in on the bar above and try again.";
      }
      return "That version could not be restored.";
    }
    versionsRef.current[docId] = res.version;
    commitDocs((ds) =>
      ds.map((d) =>
        d.id === docId
          ? { ...d, title: res.title, body: res.body, version: res.version, updated_at: res.savedAt }
          : d,
      ),
    );
    dirtyRef.current.delete(docId);
    clearDraft(storeRef.current, docId);
    setSave(dirtyRef.current.size > 0 ? { kind: "saving" } : { kind: "saved" });
    return null;
  };

  /* ————— layout ————— */

  const isFlow = prefs.template === "flow";
  const sheetWidth = prefs.template === "novel" ? 576 : prefs.template === "ms" ? 816 : "100%";
  const sheetPad = prefs.template === "novel" ? 72 : prefs.template === "ms" ? 96 : "48px 24px";
  const showBar = focus ? barShown : true;

  /**
   * §4.3's word count: this document, what is selected, and what the sitting has
   * added. A count and no target — there is no goal to set, no streak to keep
   * and nothing to fill in, because a number that describes the work is
   * information and a number that describes a quota is a demand (`AGENTS.md`).
   */
  const docWords = countWords(sel?.body ?? "");
  const sessionWords = wordStats.total - (sessionBase.current ?? 0);
  const wordLine = [
    `${commaNumber(docWords)} words`,
    selWords > 0 ? `${commaNumber(selWords)} selected` : "",
    sessionWords > 0 ? `+${commaNumber(sessionWords)} this session` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  if (!sel) {
    return (
      <div className="empty-state" style={{ display: "grid", placeItems: "center", gap: 12, minHeight: "100vh" }}>
        <p style={{ margin: 0 }}>This project has no documents.</p>
        <button className="ghost" onClick={() => startTx(() => createDoc(projectId, null, false))}>
          Create one
        </button>
      </div>
    );
  }

  return (
    <div ref={shellRef} className={`editor-shell${focus ? " is-focus" : ""}`}>
      {/* The drawer floats over the writing on a phone, so the page behind it
          stops taking the pointer while it is open. Escape closes it too. */}
      {mobileNav && (
        <button
          type="button"
          className="editor-scrim"
          aria-label="Close documents"
          onClick={() => setMobileNav(false)}
        />
      )}

      {/* Focus mode drops the rails — but on a phone focus mode is the default
          and the left rail is also the only way to reach another document, so
          the drawer outranks it while it is open. */}
      {(!focus || mobileNav) && (
        <aside
          className={`editor-sidebar editor-sidebar-left mobile-editor-nav${mobileNav ? " is-open" : ""}`}
        >
          <div className="editor-brand-row">
            <Brand />
            <span>Text editor</span>
            <button
              ref={mobileCloseRef}
              className="ghost mobile-nav-close"
              style={{ marginLeft: "auto" }}
              onClick={() => setMobileNav(false)}
            >
              Close
            </button>
          </div>
          <div>
            <input
              className="project-name"
              aria-label="Project name"
              value={project}
              onChange={(e) => setProject(e.target.value)}
              onBlur={() => startTx(() => renameProject(projectId, project))}
            />
            <div className="meta editor-count" style={{ padding: "0 0.25rem" }}>
              {commaNumber(wordStats.total)} words · {docs.length} document{docs.length === 1 ? "" : "s"}
            </div>
            {/* §4.3 moves the count into the drawer on a phone, where the
                toolbar has room for six formatting keys and nothing else. */}
            <div className="meta editor-count editor-drawer-count" style={{ padding: "0 0.25rem" }}>
              {wordLine}
            </div>
            {/* And everything else the toolbar gives up on a narrow window
                comes here with it. A control that leaves the bar has to arrive
                somewhere: the last time these were hidden by ordinal, Delete
                stopped existing on a phone. */}
            <div className="editor-drawer-actions">
              <button className="ghost" onClick={() => startTx(() => toggleDocRole(sel.id))}>
                {sel.is_note ? "Add to Content" : "Move to Notes"}
              </button>
              {!sel.is_note && (
                <button className="ghost" onClick={() => startTx(() => createDoc(projectId, sel.id, false))}>
                  + Subdoc
                </button>
              )}
              <button
                className="ghost"
                onClick={() => {
                  setMobileNav(false);
                  setFocus((f) => (setBarShown(f), !f));
                }}
              >
                Focus
              </button>
              <Link href={`/u/${handle}`} className="ghost">
                Profile
              </Link>
              <button
                className="ghost danger"
                onClick={() => {
                  if (docs.length <= 1) return alert("A project keeps at least one document.");
                  if (confirm(`Delete “${sel.title}”?`)) {
                    const nextId = docs.find((d) => d.id !== sel.id)?.id ?? "";
                    selectDoc(nextId);
                    startTx(() => deleteDoc(sel.id));
                  }
                }}
              >
                Delete document
              </button>
            </div>
            {projects.length > 1 && (
              <select
                className="field"
                aria-label="Project"
                style={{ marginTop: "0.5rem" }}
                value={projectId}
                onChange={(e) => router.push(`/write?project=${e.target.value}`)}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="col" style={{ gap: 6 }}>
            <div className="hstack" style={{ padding: "0 0.375rem" }}>
              <div className="eyebrow">Content</div>
              <button
                className="ghost"
                style={{ marginLeft: "auto" }}
                title="New document"
                aria-label="New document"
                onClick={() => startTx(() => createDoc(projectId, null, false))}
              >
                +
              </button>
            </div>
            <div className="doc-tree">
              {flat.map(({ doc, depth, hasKids }, index) => {
                // The drop target used to be drawn with three inset shadows; it
                // is the same three states, named, so the rule belongs to CSS.
                const dropClass =
                  over?.id === doc.id && drag !== doc.id
                    ? over.mode === "before"
                      ? " drop-before"
                      : over.mode === "after"
                        ? " drop-after"
                        : " drop-into"
                    : "";
                return (
                  <div
                    key={doc.id}
                    draggable
                    onDragStart={() => setDrag(doc.id)}
                    onDragEnd={() => {
                      setDrag(null);
                      setOver(null);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      const r = e.currentTarget.getBoundingClientRect();
                      const y = (e.clientY - r.top) / r.height;
                      const mode = y < 0.25 ? "before" : y > 0.75 ? "after" : "into";
                      if (over?.id !== doc.id || over?.mode !== mode) setOver({ id: doc.id, mode });
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const src = drag;
                      const target = over;
                      setDrag(null);
                      setOver(null);
                      if (src && target && src !== target.id) {
                        startTx(async () => {
                          await moveDoc(src, target.id, target.mode);
                          router.refresh();
                        });
                      }
                    }}
                    className={`doc-row${selId === doc.id ? " is-current" : ""}${dropClass}`}
                    style={{ "--depth": depth } as React.CSSProperties}
                  >
                    {/* The twisty used to be an aria-hidden span carrying a click
                        handler inside the row's own button: no focus, no name,
                        and invisible to assistive tech. It is a control, so it
                        is a control. */}
                    {hasKids ? (
                      <button
                        type="button"
                        className="doc-twisty"
                        aria-expanded={!collapsed[doc.id]}
                        aria-label={`${collapsed[doc.id] ? "Expand" : "Collapse"} ${doc.title || "Untitled"}`}
                        onClick={() => setCollapsed((c) => ({ ...c, [doc.id]: !c[doc.id] }))}
                      >
                        {collapsed[doc.id] ? "▸" : "▾"}
                      </button>
                    ) : (
                      <span className="doc-twisty" aria-hidden="true" />
                    )}
                    <button
                      type="button"
                      className="doc-open"
                      aria-current={selId === doc.id ? "true" : undefined}
                      onClick={() => selectDoc(doc.id)}
                      onKeyDown={(e) => moveByKey(e, doc.id, index)}
                    >
                      <span className="doc-name">{doc.title || "Untitled"}</span>
                      <span className="meta">{commaNumber(wordStats.subtree.get(doc.id) ?? 0)}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="col" style={{ gap: 6 }}>
            <div className="hstack" style={{ padding: "0 0.375rem" }}>
              <div className="eyebrow">Notes</div>
              <button
                className="ghost"
                style={{ marginLeft: "auto" }}
                title="New note"
                aria-label="New note"
                onClick={() => startTx(() => createDoc(projectId, null, true))}
              >
                +
              </button>
            </div>
            <div className="doc-tree">
              {notes.length === 0 && (
                <div className="meta" style={{ padding: "0.125rem 0.375rem" }}>
                  No notes.
                </div>
              )}
              {notes.map((d) => (
                <button
                  type="button"
                  key={d.id}
                  onClick={() => selectDoc(d.id)}
                  className={`doc-row${selId === d.id ? " is-current" : ""}`}
                  style={{ "--depth": 1 } as React.CSSProperties}
                >
                  <span className="doc-name">{d.title || "Untitled"}</span>
                </button>
              ))}
            </div>
          </div>

          <div ref={footerRef} className="editor-footer">
            <Link href="/" className="ghost">Feed</Link>
            <button className="ghost" onClick={() => setDrawer((d) => !d)} aria-expanded={drawer}>
              Format
            </button>
            {/* The editor's own key list used to be a panel that only the
                editor had. It is a section of the site's shortcut sheet now, so
                `?` answers the same way on every page. */}
            <button className="ghost" onClick={openShortcutSheet}>
              Keys
            </button>
            <button className={`ghost${fileMenu ? " on" : ""}`} onClick={() => setFileMenu((f) => !f)} aria-expanded={fileMenu}>
              File
            </button>
            <div
              className="glass fly editor-file-menu"
              style={{
                opacity: fileMenu ? 1 : 0,
                transform: fileMenu ? "translateY(0)" : "translateY(6px)",
                visibility: fileMenu ? "visible" : "hidden",
              }}
            >
              {/* §4.3 puts revision history behind the File menu rather than a
                  key: Mod+Shift+H belongs to find-and-replace. */}
              <MenuItem
                onClick={() => {
                  setHistory(true);
                  setFileMenu(false);
                }}
              >
                Revision history…
              </MenuItem>
              <div className="menu-rule" />
              <MenuItem onClick={exportJson}>Export JSON</MenuItem>
              <MenuItem onClick={() => fileInputRef.current?.click()}>Import JSON</MenuItem>
              <MenuItem onClick={compileMarkdown}>Compile to Markdown</MenuItem>
              <div className="menu-rule" />
              <MenuItem
                onClick={() => {
                  const title = prompt("New project name");
                  if (title) startTx(() => createProject(title));
                }}
              >
                New project…
              </MenuItem>
              <MenuItem
                danger
                onClick={() => {
                  if (confirm(`Delete “${project}” and everything in it?`)) {
                    startTx(() => deleteProject(projectId));
                  }
                }}
              >
                Delete project
              </MenuItem>
            </div>
            <input
              ref={fileInputRef}
              type="file"
                accept=".json,.inscription.json"
              style={{ display: "none" }}
              onChange={(e) => onImportFile(e.target.files?.[0])}
            />
          </div>
        </aside>
      )}

      <main className={`editor-main${isFlow ? " is-flow" : ""}`} id="main">
        {/* In focus mode the bar comes back when the pointer nears the top edge. */}
        <div
          aria-hidden="true"
          onMouseEnter={() => focus && setBarShown(true)}
          style={{ position: "absolute", top: 0, left: 0, right: 0, height: 14, zIndex: 6 }}
        />
        {/* A hover is not available on a phone and neither is Escape, so the
            retracted bar needs one control that is simply there. It occupies
            the corner the toolbar left and goes when the toolbar comes back. */}
        {focus && !showBar && (
          <button className="ghost focus-exit" onClick={() => setBarShown(true)}>
            Toolbar
          </button>
        )}
        <div
          className="chrome hstack fly editor-toolbar"
          style={{
            opacity: showBar ? 1 : 0,
            transform: showBar ? "translateY(0)" : "translateY(-8px)",
            visibility: showBar ? "visible" : "hidden",
          }}
        >
          <input
            className="doc-title-field"
            aria-label="Document title"
            placeholder="Untitled"
            value={sel.title}
            onChange={(e) => patchDoc(sel.id, { title: e.target.value })}
          />
          <span className="meta editor-count">{wordLine}</span>
          <span className="divider" />
          <button className="ghost editor-docs-trigger" onClick={() => setMobileNav((open) => !open)} aria-expanded={mobileNav}>
            Documents
          </button>

          {/* §4.3's phone toolbar: the six actions a fiction draft actually
              uses, in one row, in the order a hand reaches for them. On a wide
              window these same six are in the Tools menu with their keys beside
              them, and this row is not drawn at all. */}
          <div className="editor-quickbar" role="group" aria-label="Formatting">
            {/* The marks say what they do by being set the way they set text. */}
            <button className="ghost" aria-label="Bold" onClick={() => insertMarkdown("**")}>
              <strong>B</strong>
            </button>
            <button className="ghost" aria-label="Italic" onClick={() => insertMarkdown("*")}>
              <em>I</em>
            </button>
            <button className="ghost" aria-label="Scene break" onClick={() => edit(sceneBreak)}>
              ⁂
            </button>
            <button
              className="ghost"
              aria-label="Quote"
              onClick={() => prefixLines("> ", QUOTE, "A thought worth setting apart")}
            >
              ❝
            </button>
            <button
              className="ghost"
              aria-label="Heading"
              onClick={() => prefixLines("# ", HEADINGS, "Heading")}
            >
              H
            </button>
            <button
              className="ghost"
              aria-label="Link"
              onClick={() => insertMarkdown("[", "](https://)", "Link text")}
            >
              ⧉
            </button>
          </div>

          <button className="ghost editor-format-trigger" onClick={() => setDrawer((d) => !d)} aria-expanded={drawer}>
            Format
          </button>
          <ToolsMenu open={toolsOpen} onToggle={() => setToolsOpen((open) => !open)}>
            <MenuItem onClick={() => edit(sceneBreak)}>
              Scene break <span className="menu-key">⌘↵</span>
            </MenuItem>
            <MenuItem onClick={() => edit((body, from, to) => dialogueLine(body, from, to, openQuote))}>
              Dialogue line <span className="menu-key">⌘⇧D</span>
            </MenuItem>
            <div className="menu-rule" />
            <MenuItem onClick={() => insertMarkdown("**")}>Bold <span className="menu-key">⌘B</span></MenuItem>
            <MenuItem onClick={() => insertMarkdown("*")}>Italic <span className="menu-key">⌘I</span></MenuItem>
            <MenuItem onClick={() => prefixLines("# ", HEADINGS, "Heading")}>
              Heading <span className="menu-key">⌘1</span>
            </MenuItem>
            <MenuItem onClick={() => prefixLines("> ", QUOTE, "A thought worth setting apart")}>
              Quote <span className="menu-key">⌘⇧.</span>
            </MenuItem>
            <MenuItem onClick={() => prefixLines("- ", /^[-*+] +/, "List item")}>List</MenuItem>
            <MenuItem onClick={() => insertMarkdown("[", "](https://)", "Link text")}>Link</MenuItem>
            <div className="menu-rule" />
            <MenuItem onClick={() => setFind("find")}>
              Find… <span className="menu-key">⌘F</span>
            </MenuItem>
            <MenuItem onClick={() => setFind("replace")}>
              Find and replace… <span className="menu-key">⌘⇧H</span>
            </MenuItem>
          </ToolsMenu>
          <button className="ghost editor-desk-only" onClick={() => startTx(() => toggleDocRole(sel.id))}>
            {sel.is_note ? "Add to Content" : "Move to Notes"}
          </button>
          {!sel.is_note && (
            <button
              className="ghost editor-desk-only"
              onClick={() => startTx(() => createDoc(projectId, sel.id, false))}
            >
              + Subdoc
            </button>
          )}
          <button className={`ghost${preview ? " on" : ""}`} onClick={() => setPreview((p) => !p)}>
            {preview ? "Edit" : "Preview"}
          </button>
          <button className="ghost" onClick={() => setPublishing(true)}>
            Publish…
          </button>
          <button className="ghost editor-desk-only" onClick={() => setFocus((f) => (setBarShown(f), !f))}>
            Focus
          </button>
          <button
            className="ghost danger editor-desk-only"
            onClick={() => {
              if (docs.length <= 1) return alert("A project keeps at least one document.");
              if (confirm(`Delete “${sel.title}”?`)) {
                const nextId = docs.find((d) => d.id !== sel.id)?.id ?? "";
                selectDoc(nextId);
                startTx(() => deleteDoc(sel.id));
              }
            }}
          >
            Delete
          </button>
          <Link href={`/u/${handle}`} className="ghost editor-desk-only">
            Profile
          </Link>
        </div>

        {/* §4.3 says not to attempt find and replace on a phone, and the way
            that is held is by what opens it: a key chord and a Tools menu that
            is not drawn below 900px. A tablet with a keyboard attached gets it,
            which is the case the rule is not about. */}
        {find !== "off" && (
          <FindBar
            body={sel.body}
            replacing={find === "replace"}
            onClose={closeFind}
            onSelect={showMatch}
            onReplaceOne={replaceMatch}
            onReplaceAll={replaceEverywhere}
          />
        )}

        {/* Above the sheet and inside the scroll container, so a bar never sits
            over a paragraph and never scrolls away from the text it is about.
            All three are answered rather than dismissed: none of them has a
            close button, because none of them has a safe default. */}
        {(recovery || conflict || save.kind === "auth") && (
          <div className="editor-notices">
            {recovery && (
              <RecoveryBar
                savedAt={recovery.mirror.savedAt}
                docTitle={recoveredDoc?.title || recovery.mirror.title}
                remaining={recoveries.length - 1}
                onKeep={keepLocal}
                onDiscard={discardLocal}
                onCompare={() =>
                  setCompare({
                    left: "Recovered from this browser",
                    leftBody: recovery.mirror.body,
                    right: "On the server",
                    rightBody: recovery.server,
                  })
                }
              />
            )}
            {conflict && (
              <ConflictBar
                onKeepMine={keepMine}
                onTakeTheirs={takeTheirs}
                onCompare={() =>
                  setCompare({
                    left: "Yours, in this tab",
                    leftBody: conflict.mine.body,
                    right: "Saved elsewhere",
                    rightBody: conflict.server.body,
                  })
                }
              />
            )}
            {save.kind === "auth" && <ReauthBar onSignedIn={afterSignIn} />}
          </div>
        )}

        <div className="editor-canvas">
          <div className="editor-sheet" style={{ width: sheetWidth, padding: sheetPad }}>
            {preview ? (
              // §4.3: not an approximation. `ReaderSurface` and `Prose` are the
              // exact two components the post page renders a published piece
              // with, so the preview is the reader's page — the reader's type
              // settings, not the writer's, and the author's note above the
              // prose where it will actually sit. It used to be a hand-copied
              // set of inline styles that drifted from the page it predicted.
              <div
                className="col"
                style={{ maxWidth: `${prefs.measure}ch`, margin: "0 auto", paddingBottom: "40vh" }}
              >
                {note.trim() && <AuthorNote note={note} />}
                <ReaderSurface>
                  <Prose source={sel.body} />
                </ReaderSurface>
              </div>
            ) : (
              <textarea
                className="writing-area"
                ref={textareaRef}
                value={sel.body}
                spellCheck
                placeholder="Start writing…"
                onChange={(e) => {
                  const value = e.target.value;
                  const caret = e.target.selectionStart;
                  patchDoc(sel.id, { body: value });
                  detectWiki(value, caret);
                  if (!prefs.smartPunctuation || applyingRef.current) return;
                  // Only a character someone typed. Deletions, drag-drops,
                  // pastes and the substitutions this branch makes itself all
                  // arrive here too, and none of them is a keystroke to answer.
                  const input = e.nativeEvent as InputEvent;
                  if (input.inputType !== "insertText" || input.data?.length !== 1) return;
                  const substitution = smartPunctuation(value, caret, input.data);
                  if (substitution) applyEdit(substitution);
                }}
                onPaste={onPaste}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  const mod = e.metaKey || e.ctrlKey;
                  const key = e.key.toLowerCase();
                  if (mod && key === "enter") {
                    e.preventDefault();
                    edit(sceneBreak);
                    return;
                  }
                  if (mod && e.shiftKey && key === "d") {
                    e.preventDefault();
                    edit((body, from, to) => dialogueLine(body, from, to, openQuote));
                    return;
                  }
                  if (mod && key === "s") {
                    e.preventDefault();
                    writeMirror(sel.id);
                    void runSave(sel.id);
                    return;
                  }
                  if (mod && !e.shiftKey && key === "b") {
                    e.preventDefault();
                    insertMarkdown("**");
                    return;
                  }
                  if (mod && !e.shiftKey && key === "i") {
                    e.preventDefault();
                    insertMarkdown("*");
                    return;
                  }
                  // Shift+. is ">" on the layouts that have one and "." on the
                  // ones that do not; both mean the same key.
                  if (mod && e.shiftKey && (key === "." || key === ">")) {
                    e.preventDefault();
                    prefixLines("> ", QUOTE, "A thought worth setting apart");
                    return;
                  }
                  if (mod && !e.shiftKey && (key === "1" || key === "2" || key === "3")) {
                    e.preventDefault();
                    prefixLines(`${"#".repeat(Number(key))} `, HEADINGS, "Heading");
                    return;
                  }
                  if (!wiki || wikiMatches.length === 0) return;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setWikiIdx((i) => (i + 1) % wikiMatches.length);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setWikiIdx((i) => (i - 1 + wikiMatches.length) % wikiMatches.length);
                  } else if (e.key === "Enter" || e.key === "Tab") {
                    e.preventDefault();
                    acceptWiki(wikiMatches[wikiIdx].title);
                  }
                }}
                onClick={(e) => detectWiki(sel.body, e.currentTarget.selectionStart)}
                onSelect={(e) => {
                  detectWiki(sel.body, e.currentTarget.selectionStart);
                  countSelection(e.currentTarget);
                }}
                onScroll={(e) => onWritingScroll(e.currentTarget)}
                onCompositionEnd={(e) => detectWiki(e.currentTarget.value, e.currentTarget.selectionStart)}
                style={{
                  fontFamily: writerFontStack,
                  fontSize: prefs.writerSize,
                  lineHeight: prefs.writerLh,
                  maxWidth: isFlow ? `${prefs.measure}ch` : "100%",
                  // Typewriter room: the last line stays off the bottom edge of
                  // the window. In flow mode the canvas has no floor of its own,
                  // so this is the only thing holding it open.
                  paddingBottom: "40vh",
                }}
              />
            )}

            {wiki && wikiMatches.length > 0 && !preview && (
              <div className="glass wiki-menu">
                <div className="eyebrow" style={{ padding: "0.25rem 0.5rem" }}>
                  Link to
                </div>
                {wikiMatches.map((m, i) => (
                  <button
                    type="button"
                    key={m.id}
                    className={`wiki-option${i === wikiIdx ? " is-current" : ""}`}
                    // mousedown rather than click, and prevented, so the caret
                    // never leaves the textarea on the way to the suggestion.
                    onMouseDown={(e) => {
                      e.preventDefault();
                      acceptWiki(m.title);
                    }}
                  >
                    {m.title}
                  </button>
                ))}
                <div className="meta" style={{ padding: "0.25rem 0.5rem" }}>
                  ↵ to link · esc to dismiss
                </div>
              </div>
            )}

            {/* The one place in the editor that is allowed to move, and only
                between these words. §4.2: never optimistic. */}
            <div className="meta save-status" key={statusWord(save)}>
              {statusWord(save)}
            </div>
            {/* §4.2: a degradation nobody is told about is the same bug as a
                silent failure, so the second tier says when it is not there. */}
            {!mirroring && (
              <div className="meta save-status">
                This browser isn&rsquo;t keeping a local copy — saving to the server only.
              </div>
            )}
            {sel && truncated.has(sel.id) && (
              <div className="meta save-status">
                This document is at its length limit; the end was not saved. Split it in two.
              </div>
            )}
            {/* §4.3's one line about a paste. It says what was kept and what was
                not, and then it goes. */}
            {pasted && (
              <div className="meta save-status">
                Pasted {commaNumber(pasted.words)} {pasted.words === 1 ? "word" : "words"}
                {pasted.simplified ? ", formatting simplified." : "."}
              </div>
            )}
          </div>
        </div>
      </main>

      {!focus && (
        <aside className="editor-sidebar editor-sidebar-right">
          {/* §4.3: the author's note belongs in the editor and not only on the
              published page. It is a field beside the draft rather than a
              question asked once, at the end, in the publish modal — which is
              the worst moment to write the sentence that tells a reader where
              to start. What is typed here arrives in that modal already
              written, and Preview shows it where the reader meets it. */}
          <div className="col" style={{ gap: 6 }}>
            <div className="eyebrow">Author&rsquo;s note</div>
            <textarea
              className="field editor-note-field"
              aria-label="Author's note"
              rows={4}
              placeholder="Context, content notes, where to start."
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                writeNote(storeRef.current, sel.id, e.target.value);
              }}
            />
            <div className="meta">
              {mirroring
                ? "Kept in this browser until you publish, then it goes with the piece."
                : "This browser isn’t keeping notes between visits — copy it somewhere before you leave."}
            </div>
          </div>

          <div className="eyebrow">Backlinks · {backlinks.length}</div>
          <div className="col">
            {backlinks.length === 0 ? (
              <div className="meta">
                Nothing links here yet. Type <code>[[</code> in a document to link.
              </div>
            ) : (
              backlinks.map((b) => (
                <button type="button" key={b.id} className="backlink" onClick={() => selectDoc(b.id)}>
                  <span className="backlink-title">{b.title}</span>
                  <span className="meta clamp2">{b.snippet}</span>
                </button>
              ))
            )}
          </div>
        </aside>
      )}

      <SettingsDrawer
        title="Format"
        open={drawer}
        onClose={() => setDrawer(false)}
        scope="writer"
        extra={
          <div className="col" style={{ gap: 8 }}>
            <div className="label">Templates</div>
            {TEMPLATES.map((t) => {
              const on = prefs.template === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    setPrefs({
                      template: t.id,
                      writerFont: t.font,
                      writerSize: t.size,
                      writerLh: t.lh,
                    })
                  }
                  className={`template-option${on ? " is-on" : ""}`}
                >
                  <span className="template-name">
                    {t.label}
                    <span aria-hidden="true" style={{ marginLeft: "auto" }}>{on ? "✓" : ""}</span>
                  </span>
                  <span className="meta">{t.desc}</span>
                </button>
              );
            })}
            <div className="meta">
              Templates set formatting only. They never add structure to your project.
            </div>
          </div>
        }
      />

      <RevisionHistory
        open={history}
        onClose={() => setHistory(false)}
        docId={sel.id}
        restore={restore}
      />

      <CompareDialog
        open={compare !== null}
        onClose={() => setCompare(null)}
        leftLabel={compare?.left ?? ""}
        leftBody={compare?.leftBody ?? ""}
        rightLabel={compare?.right ?? ""}
        rightBody={compare?.rightBody ?? ""}
      />

      <PublishModal
        open={publishing}
        onClose={() => setPublishing(false)}
        series={series}
        tags={tags}
        initialTitle={sel.title}
        initialBody={sel.body}
        initialNote={note}
        bodyEditable={false}
      />
    </div>
  );
}

/** The formatting menu, hung off its trigger but rendered on `<body>`.
 *
 *  Below 900px the toolbar is a strip with `overflow-x: auto`, and a scroll
 *  container clips in both axes — so a menu positioned 49px down a 52px bar was
 *  cut away to nothing, and on a phone there is no ⌘B to fall back on. Per
 *  AGENTS.md a fixed overlay triggered inside `.chrome` belongs on the body, so
 *  it goes there and takes its coordinates from the button instead of from a
 *  positioned ancestor it no longer has. */
function ToolsMenu({
  open,
  onToggle,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [mounted, setMounted] = useState(false);
  const [at, setAt] = useState({ top: 0, left: 0 });

  useEffect(() => setMounted(true), []);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = buttonRef.current?.getBoundingClientRect();
      if (!r) return;
      // Held inside the window even when the trigger has been scrolled to the
      // right-hand edge of the strip.
      setAt({ top: r.bottom + 7, left: Math.max(8, Math.min(r.left, window.innerWidth - 186)) });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        className={`ghost editor-tools-trigger${open ? " on" : ""}`}
        onClick={onToggle}
        aria-expanded={open}
      >
        Tools
      </button>
      {mounted &&
        createPortal(
          <div
            className="glass fly editor-tools-menu"
            inert={!open}
            style={{
              position: "fixed",
              top: at.top,
              left: at.left,
              opacity: open ? 1 : 0,
              transform: open ? "translateY(0)" : "translateY(-5px)",
              visibility: open ? "visible" : "hidden",
            }}
          >
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}

function MenuItem({
  children,
  onClick,
  danger,
}: {
  children: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button type="button" className={`ghost${danger ? " danger" : ""}`} onClick={onClick}>
      {children}
    </button>
  );
}

function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
