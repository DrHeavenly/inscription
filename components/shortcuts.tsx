"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { useDialog } from "./dialog";

/* Speed is the fun. A reader who knows the site should be able to move through
   a stream, reach the search field and get to their own page without lifting a
   hand off the keyboard, and should be able to find out how by pressing ?.
   Nothing here is a chord: single letters, and a two-key `g` prefix for the
   destinations, which is the convention every keyboard-driven reader already
   knows. Every one of them is off while a field has focus, so typing "just"
   into a comment never navigates anywhere. */

const KEYS: [string, string][] = [
  ["j", "Next piece in the stream"],
  ["k", "Previous piece"],
  ["Enter", "Open the piece you are on"],
  ["/", "Search"],
  ["g h", "Feed"],
  ["g w", "Text editor"],
  ["?", "This sheet"],
  ["Esc", "Close whatever is open"],
];

/* ————— what a page adds to the sheet ————— */

export type ShortcutSection = {
  title: string;
  rows: [string, string][];
  /** One sentence under the table, for the thing the keys do not say. */
  note?: string;
};

/**
 * §4.3 asks for a sheet listing *every* binding, and the editor has more of
 * them than the site does. Two sheets on one page would be the wrong answer to
 * that — `?` would open whichever component happened to be listening — so a
 * page contributes its section to this one instead, and the writer presses the
 * same key readers already know.
 *
 * A module-level map rather than context, because the only consumer renders at
 * the root of the layout and the only producer is a page under it; threading a
 * provider between them would be a lot of plumbing for one table. It is read at
 * render, and the sheet renders nothing until it is open, so a section
 * registered on mount is always there by the time anyone can see it.
 */
const sections = new Map<string, ShortcutSection>();

export function registerShortcuts(section: ShortcutSection): () => void {
  sections.set(section.title, section);
  return () => {
    if (sections.get(section.title) === section) sections.delete(section.title);
  };
}

/**
 * Opens the sheet from a control rather than a key.
 *
 * The editor needs this because `?` is a character a writer types: every
 * keyboard shortcut on the site pauses inside a field, which is right, and it
 * means the one sheet that documents the editor is unreachable from the
 * textarea. So the composer offers `Mod+/` and a button, and both come through
 * here.
 */
let opener: ((open: boolean) => void) | null = null;

export function openShortcutSheet() {
  opener?.(true);
}

/** The rows in the current stream, in the order they are read. */
function rowLinks() {
  return Array.from(document.querySelectorAll<HTMLAnchorElement>(".post-row h2 a"));
}

export function Shortcuts() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const panelRef = useDialog<HTMLDivElement>(open, close);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    opener = setOpen;
    return () => {
      opener = null;
    };
  }, []);

  useEffect(() => {
    let awaitingG = false;
    let gTimer: ReturnType<typeof setTimeout> | undefined;

    const step = (delta: number) => {
      const links = rowLinks();
      if (links.length === 0) return;
      const here = links.indexOf(document.activeElement as HTMLAnchorElement);
      const next = here === -1 ? (delta > 0 ? 0 : links.length - 1) : here + delta;
      const target = links[Math.max(0, Math.min(links.length - 1, next))];
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center", behavior: "smooth" });
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      // A shortcut inside a field is a character the writer meant to type.
      if (el?.closest("input, textarea, select, [contenteditable='true']")) return;

      if (awaitingG) {
        awaitingG = false;
        clearTimeout(gTimer);
        if (e.key === "h") return void (e.preventDefault(), router.push("/"));
        if (e.key === "w") return void (e.preventDefault(), router.push("/write"));
      }

      switch (e.key) {
        case "j":
          e.preventDefault();
          return step(1);
        case "k":
          e.preventDefault();
          return step(-1);
        case "g":
          awaitingG = true;
          gTimer = setTimeout(() => {
            awaitingG = false;
          }, 900);
          return;
        case "/": {
          e.preventDefault();
          const field = document.querySelector<HTMLInputElement>('input[name="q"]');
          if (field) {
            field.focus();
            field.select();
          } else {
            router.push("/search");
          }
          return;
        }
        case "?":
          e.preventDefault();
          return setOpen((o) => !o);
        default:
      }
    };

    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(gTimer);
      document.removeEventListener("keydown", onKey);
    };
  }, [router]);

  if (!mounted || !open) return null;

  return createPortal(
    <div
      ref={panelRef}
      className="glass col shortcut-sheet"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
    >
      <div className="hstack">
        <div className="label">Keyboard</div>
        <button className="ghost" style={{ marginLeft: "auto" }} onClick={close}>
          Close
        </button>
      </div>
      {[{ title: "Everywhere", rows: KEYS } as ShortcutSection, ...sections.values()].map((section) => (
        <div key={section.title} className="col" style={{ gap: "0.375rem" }}>
          <div className="eyebrow">{section.title}</div>
          <table className="info-keys">
            <tbody>
              {section.rows.map(([key, what]) => (
                <tr key={key}>
                  <td>
                    <kbd className="key">{key}</kbd>
                  </td>
                  <td className="dim">{what}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {section.note && <div className="meta">{section.note}</div>}
        </div>
      ))}
      <div className="meta">
        Single-letter shortcuts pause while you are typing in a field; the ones with ⌘ or Ctrl
        do not.
      </div>
    </div>,
    document.body,
  );
}
