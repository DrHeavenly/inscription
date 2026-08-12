"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { docRevisionBody, docRevisions, reauthenticate } from "@/app/actions";
import { commaNumber, countWords, relativeTime } from "@/lib/format";
import { useDialog } from "./dialog";

/**
 * Everything §4.2 puts in front of a writer when something has gone wrong.
 *
 * They are collected here rather than spread through `components/composer.tsx`
 * because they share one design rule, and the rule is easier to keep in one
 * file: **nothing here ever applies itself.** The recovery bar does not restore,
 * the conflict bar does not choose a side, the history list does not roll back.
 * Each one names what happened in a sentence and hands the decision to the
 * person whose words are at stake — because by the time any of these is on
 * screen, something has already been lost once, and the wrong automatic choice
 * loses it a second time with no way back.
 *
 * They are hairline bars rather than toasts or modals for the same reason.
 * `AGENTS.md` rules out toast notifications, and a modal over the text would put
 * the writer's own paragraph behind a scrim at the moment they most need to read
 * it. A bar sits above the sheet, stays until it is answered, and moves nothing.
 */

/* ————— the bars ————— */

function NoticeBar({
  message,
  detail,
  children,
}: {
  message: string;
  detail?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="editor-notice" role="status">
      <div className="editor-notice-text">
        <span>{message}</span>
        {detail && <span className="meta">{detail}</span>}
      </div>
      <div className="editor-notice-actions">{children}</div>
    </div>
  );
}

/**
 * §4.2's recovery bar. The wording is deliberately past tense and factual —
 * "was recovered", not "do you want to restore?" — because the mirror has
 * already been read and is safe; what is being asked is only which of two
 * versions goes on the screen.
 */
export function RecoveryBar({
  savedAt,
  docTitle,
  remaining,
  onKeep,
  onDiscard,
  onCompare,
}: {
  savedAt: number;
  docTitle: string;
  /** How many other documents are still waiting their turn. A crash takes the
      whole desk down, and a writer told about one recovery would reasonably
      assume there was only one. */
  remaining: number;
  onKeep: () => void;
  onDiscard: () => void;
  onCompare: () => void;
}) {
  return (
    <NoticeBar
      message={`An unsaved version of “${docTitle || "Untitled"}” from ${relativeTime(savedAt)} was recovered.`}
      detail={remaining > 0 ? `${remaining} more document${remaining === 1 ? "" : "s"} to settle.` : undefined}
    >
      <button className="ghost" onClick={onCompare}>Compare</button>
      <button className="ghost" onClick={onDiscard}>Discard</button>
      <button className="primary" onClick={onKeep}>Keep local</button>
    </NoticeBar>
  );
}

/**
 * The conflict bar: two tabs, one document, and a save that arrived on top of a
 * version this one had never seen.
 *
 * Neither button is styled as the safe one, because neither is. Both bodies
 * exist — the server's is in the database and this tab's is in the mirror — and
 * the only person who can say which is the chapter is the one who wrote both.
 */
export function ConflictBar({
  onKeepMine,
  onTakeTheirs,
  onCompare,
}: {
  onKeepMine: () => void;
  onTakeTheirs: () => void;
  onCompare: () => void;
}) {
  return (
    <NoticeBar
      message="This document was saved somewhere else while you were writing."
      detail="Nothing has been overwritten."
    >
      <button className="ghost" onClick={onCompare}>Compare</button>
      <button className="ghost" onClick={onTakeTheirs}>Use the other version</button>
      <button className="ghost" onClick={onKeepMine}>Keep mine</button>
    </NoticeBar>
  );
}

/**
 * The session went while the writer was mid-scene.
 *
 * The whole point is that this is a form and not a link: following a link to
 * `/login` unmounts the editor, and the last minutes of writing live in this
 * component tree and in `localStorage`. Signing in here leaves the text exactly
 * where it is and the caller replays the save that failed.
 */
export function ReauthBar({ onSignedIn }: { onSignedIn: () => void }) {
  const [handle, setHandle] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await reauthenticate(handle, password);
    setBusy(false);
    if (res.error) return setError(res.error);
    setPassword("");
    onSignedIn();
  };

  return (
    <form className="editor-notice" onSubmit={submit}>
      <div className="editor-notice-text">
        <span>Your session expired. Sign in to save — your writing is still here.</span>
        {error && <span className="meta">{error}</span>}
      </div>
      <div className="editor-notice-actions">
        <input
          className="field"
          aria-label="Handle"
          autoComplete="username"
          placeholder="handle"
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
        />
        <input
          className="field"
          type="password"
          aria-label="Password"
          autoComplete="current-password"
          placeholder="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <button className="primary" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </div>
    </form>
  );
}

/* ————— the overlays ————— */

function Overlay({
  open,
  onClose,
  label,
  width,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  width: number;
  children: React.ReactNode;
}) {
  const [mounted, setMounted] = useState(false);
  const panelRef = useDialog<HTMLDivElement>(open, onClose);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;

  // Portalled per AGENTS.md: the triggers sit inside `.chrome`, whose backdrop
  // filter would clip a fixed panel to the bar that opened it.
  return createPortal(
    <div
      className="chrome fly"
      onClick={onClose}
      inert={!open}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 50,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        opacity: open ? 1 : 0,
        visibility: open ? "visible" : "hidden",
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onClick={(e) => e.stopPropagation()}
        className="glass fly col"
        style={{
          width: "100%",
          maxWidth: width,
          maxHeight: "88vh",
          padding: 20,
          gap: 14,
          transform: open ? "translateY(0)" : "translateY(6px)",
        }}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Two bodies, side by side, whole.
 *
 * Not a diff. A word-level diff of two drafts of the same chapter is mostly
 * noise — a writer who moved a paragraph gets a wall of red and green and no
 * answer — and a diff that is wrong about which side is which is worse than no
 * diff at all. What the question actually needs is to read both openings and
 * recognise one. So both panes hold the plain text, in the writing face, and the
 * word counts sit above them because that is the one number that reliably says
 * which draft went further.
 */
export function CompareDialog({
  open,
  onClose,
  leftLabel,
  leftBody,
  rightLabel,
  rightBody,
}: {
  open: boolean;
  onClose: () => void;
  leftLabel: string;
  leftBody: string;
  rightLabel: string;
  rightBody: string;
}) {
  return (
    <Overlay open={open} onClose={onClose} label="Compare versions" width={900}>
      <div className="hstack">
        <div className="label">Compare</div>
        <button className="ghost" style={{ marginLeft: "auto" }} onClick={onClose}>
          Close
        </button>
      </div>
      <div className="compare-panes">
        {[
          { label: leftLabel, body: leftBody },
          { label: rightLabel, body: rightBody },
        ].map((pane) => (
          <div key={pane.label} className="compare-pane">
            <div className="eyebrow">{pane.label}</div>
            <div className="meta">{commaNumber(countWords(pane.body))} words</div>
            <pre className="compare-body">{pane.body || "(empty)"}</pre>
          </div>
        ))}
      </div>
    </Overlay>
  );
}

/* ————— revision history ————— */

type Summary = { id: string; title: string; word_count: number; created_at: number };

/**
 * §4.3's revision history, reached from the File menu — `Mod+Shift+H` is taken
 * by find-and-replace, and a history that opens on a key nobody meant to press
 * is a history that will be dismissed without being read.
 *
 * The list arrives without bodies (see `lib/revisions.ts`) and one body is
 * fetched when a row is chosen, which is why reading history is quick on a
 * document with fifty snapshots of a chapter behind it.
 */
export function RevisionHistory({
  open,
  onClose,
  docId,
  restore,
}: {
  open: boolean;
  onClose: () => void;
  docId: string;
  /** Runs the restore and applies it to the editor. Returns a sentence to show
      the writer when it could not be done, or null when it was. The composer
      owns this because a restore has to wait for any pending autosave first. */
  restore: (revisionId: string) => Promise<string | null>;
}) {
  const [list, setList] = useState<Summary[]>([]);
  const [chosen, setChosen] = useState<Summary | null>(null);
  const [body, setBody] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setChosen(null);
    setBody("");
    setNote("");
    let live = true;
    void docRevisions(docId).then((res) => {
      if (live) setList(res.ok ? res.revisions : []);
    });
    return () => {
      live = false;
    };
  }, [open, docId]);

  const choose = async (row: Summary) => {
    setChosen(row);
    setBody("");
    const res = await docRevisionBody(docId, row.id);
    setBody(res.ok ? res.body : "");
    if (!res.ok) setNote("That version could not be read.");
  };

  const onRestore = async () => {
    if (!chosen) return;
    setBusy(true);
    const problem = await restore(chosen.id);
    setBusy(false);
    if (problem) return setNote(problem);
    onClose();
  };

  return (
    <Overlay open={open} onClose={onClose} label="Revision history" width={760}>
      <div className="hstack">
        <div className="label">Revision history</div>
        <button className="ghost" style={{ marginLeft: "auto" }} onClick={onClose}>
          Close
        </button>
      </div>

      {list.length === 0 ? (
        <div className="empty-state">
          No earlier versions yet. One is kept each time a document moves more than a couple of
          sentences from the last one saved.
        </div>
      ) : (
        <div className="revision-layout">
          <div className="revision-list">
            {list.map((row) => (
              <button
                type="button"
                key={row.id}
                className={`revision-row${chosen?.id === row.id ? " is-current" : ""}`}
                onClick={() => void choose(row)}
              >
                <span className="revision-when">{relativeTime(row.created_at)}</span>
                <span className="meta">
                  {row.title || "Untitled"} · {commaNumber(row.word_count)} words
                </span>
              </button>
            ))}
          </div>
          <div className="revision-preview">
            {chosen ? (
              <>
                <pre className="compare-body">{body || "…"}</pre>
                <div className="hstack">
                  {note && <span className="meta">{note}</span>}
                  <button
                    className="primary"
                    style={{ marginLeft: "auto" }}
                    disabled={busy}
                    onClick={() => void onRestore()}
                  >
                    {busy ? "Restoring…" : "Restore this version"}
                  </button>
                </div>
                <div className="meta">
                  Restoring keeps what is on the page now as its own version, so this can be
                  undone.
                </div>
              </>
            ) : (
              <div className="meta">Choose a version to read it.</div>
            )}
          </div>
        </div>
      )}
    </Overlay>
  );
}
