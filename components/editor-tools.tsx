"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { commaNumber } from "@/lib/format";
import { findMatches } from "@/lib/editing";

/**
 * The two pieces of §4.3 that are chrome rather than keystrokes: find and
 * replace, and the measurement typewriter scrolling needs.
 *
 * They are here rather than in `components/composer.tsx` for the same reason
 * `editor-safety.tsx` exists — the composer is the save engine and the document
 * tree, and everything else that grows inside it makes those harder to read.
 */

/* ————— find and replace (§4.3) ————— */

export function FindBar({
  body,
  replacing,
  onClose,
  onSelect,
  onReplaceOne,
  onReplaceAll,
}: {
  body: string;
  /** Opened with `Mod+Shift+H` rather than `Mod+F`: the replace field is the
      half that changes words, so it is not on screen until it is asked for. */
  replacing: boolean;
  onClose: () => void;
  /** Puts the match in the textarea's own selection. Nothing is drawn over the
      writing to highlight a match — the browser already has a way to show which
      run of characters is the one in question, and a second highlight painted
      on top of a textarea is a mirror that goes wrong at every wrap. */
  onSelect: (start: number, end: number) => void;
  onReplaceOne: (start: number, end: number, text: string) => void;
  onReplaceAll: (query: string, replacement: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [index, setIndex] = useState(0);
  const fieldRef = useRef<HTMLInputElement>(null);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;

  const matches = useMemo(() => findMatches(body, query), [body, query]);

  useEffect(() => {
    fieldRef.current?.focus();
  }, []);

  // A new query always starts at the first match. Deliberately keyed on the
  // query alone and not on `matches`: replacing a word rewrites the body, and
  // re-seeking to the top after every replacement would walk the writer back up
  // the chapter one word at a time.
  useEffect(() => {
    setIndex(0);
    const at = findMatches(body, query)[0];
    if (at !== undefined) selectRef.current(at, at + query.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const go = useCallback(
    (delta: number) => {
      if (matches.length === 0) return;
      const next = (index + delta + matches.length) % matches.length;
      setIndex(next);
      onSelect(matches[next], matches[next] + query.length);
    },
    [index, matches, onSelect, query.length],
  );

  const here = matches[Math.min(index, matches.length - 1)];

  return (
    <div className="editor-find" role="search">
      <input
        ref={fieldRef}
        className="field"
        aria-label="Find in this document"
        placeholder="Find"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
          if (e.key !== "Enter") return;
          e.preventDefault();
          go(e.shiftKey ? -1 : 1);
        }}
      />
      {/* Tabular figures, because this number changes under the eye as the
          writer types the query and a proportional count would jitter. */}
      <span className="meta editor-find-count">
        {query === ""
          ? ""
          : matches.length === 0
            ? "No matches"
            : `${commaNumber(Math.min(index, matches.length - 1) + 1)} of ${commaNumber(matches.length)}`}
      </span>
      <button className="ghost" aria-label="Previous match" onClick={() => go(-1)}>
        ‹
      </button>
      <button className="ghost" aria-label="Next match" onClick={() => go(1)}>
        ›
      </button>

      {replacing && (
        <>
          <input
            className="field"
            aria-label="Replace with"
            placeholder="Replace"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.stopPropagation();
              onClose();
            }}
          />
          {/* Applying an edit has to focus the textarea — that is how the text
              lands on the browser's undo stack — so both buttons take their own
              focus back afterwards, or the next replacement would be typed into
              the chapter. */}
          <button
            className="ghost"
            disabled={here === undefined}
            onClick={(e) => {
              if (here === undefined) return;
              const button = e.currentTarget;
              onReplaceOne(here, here + query.length, replacement);
              button.focus();
            }}
          >
            Replace
          </button>
          <button
            className="ghost"
            disabled={matches.length === 0}
            onClick={(e) => {
              const button = e.currentTarget;
              onReplaceAll(query, replacement);
              button.focus();
            }}
          >
            Replace all
          </button>
        </>
      )}

      <button className="ghost" style={{ marginLeft: "auto" }} onClick={onClose}>
        Close
      </button>
      {/* The rule is invisible until it surprises someone, so it is written
          down where the query is typed rather than in the shortcut sheet. */}
      <span className="meta editor-find-note">A capital letter makes the search case-sensitive.</span>
    </div>
  );
}

/* ————— typewriter scrolling (§4.3) ————— */

/** Styles the mirror has to share with the textarea for a line to wrap at the
    same word in both. */
const MIRRORED = [
  "boxSizing",
  "width",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "letterSpacing",
  "lineHeight",
  "textIndent",
  "textTransform",
  "wordSpacing",
  "whiteSpace",
  "wordBreak",
  "overflowWrap",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
] as const;

/**
 * How far down the textarea's own content the caret is sitting.
 *
 * A textarea will not tell you this, and there is no way to ask it: the caret
 * has no box in the DOM. The standard answer, and the one here, is to build a
 * throwaway copy of the element with the same metrics, put the text up to the
 * caret in it and measure where the next character lands — the copy wraps
 * identically because everything that decides wrapping was copied with it.
 *
 * It is only ever called when the writer has turned typewriter scrolling on,
 * and it lays out the whole document each time, so it bails on documents long
 * enough for that to be felt rather than quietly making every keystroke slow.
 */
export const TYPEWRITER_LIMIT = 200_000;

export function caretOffsetTop(textarea: HTMLTextAreaElement): number | null {
  if (textarea.value.length > TYPEWRITER_LIMIT) return null;
  const mirror = document.createElement("div");
  const computed = window.getComputedStyle(textarea);
  for (const property of MIRRORED) mirror.style[property] = computed[property];
  mirror.style.position = "absolute";
  mirror.style.top = "0";
  mirror.style.left = "-9999px";
  mirror.style.height = "auto";
  mirror.style.visibility = "hidden";
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.overflowWrap = "break-word";

  mirror.textContent = textarea.value.slice(0, textarea.selectionStart);
  const marker = document.createElement("span");
  // A zero-width span has no line box of its own, so it needs a character to
  // sit on; the rest of the text is what puts it on the right line.
  marker.textContent = textarea.value.slice(textarea.selectionStart) || ".";
  mirror.appendChild(marker);

  document.body.appendChild(mirror);
  const top = marker.offsetTop;
  mirror.remove();
  return top;
}

/**
 * Brings the caret into view if it is not already, and otherwise does nothing.
 *
 * Find uses this rather than typewriter scrolling: a match three lines below the
 * fold should scroll three lines, and jumping every match to the same height
 * would move the page under a writer who is only stepping through to count.
 */
export function scrollCaretIntoView(textarea: HTMLTextAreaElement) {
  const top = caretOffsetTop(textarea);
  if (top === null) return;
  const view = textarea.clientHeight;
  const above = top < textarea.scrollTop + 24;
  const below = top > textarea.scrollTop + view - 48;
  if (above || below) textarea.scrollTop = Math.max(0, top - view * 0.35);
}

/** §4.3: the caret sits at 45% of the writing area's height, not at its foot. */
export function typewriterScroll(textarea: HTMLTextAreaElement) {
  const top = caretOffsetTop(textarea);
  if (top === null) return;
  const target = top - textarea.clientHeight * 0.45;
  const next = Math.max(0, Math.min(target, textarea.scrollHeight - textarea.clientHeight));
  if (Math.abs(next - textarea.scrollTop) > 1) textarea.scrollTop = next;
}
