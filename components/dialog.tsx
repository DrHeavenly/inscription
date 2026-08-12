"use client";

import { useEffect, useRef } from "react";

/** Everything an overlay owes the keyboard, in one place.
 *
 *  Both of the site's overlays are portalled to `<body>` — a fixed panel inside
 *  a backdrop-filtered bar would be clipped to the bar — which puts them at the
 *  very end of the tab order, behind the whole page they are covering. Without
 *  this, opening the reading settings from the feed meant tabbing through every
 *  story on it before reaching the first control in the panel, and Escape did
 *  nothing at all.
 *
 *  So: focus moves into the panel when it opens, stays inside it while it is
 *  open, returns to whatever opened it when it closes, and Escape closes it.
 *  Returns the ref to put on the panel element. */
export function useDialog<T extends HTMLElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  // Callers pass an inline arrow, which is a new function on every render. Held
  // in a ref, opening the panel is the only thing that re-runs the effect —
  // otherwise every keystroke inside it would pull focus back to the first
  // control.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const panel = ref.current;
    restoreRef.current = document.activeElement as HTMLElement | null;

    const focusable = () =>
      Array.from(
        panel?.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled), input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);

    // The first control rather than the panel itself: a panel that takes focus
    // announces its own name and then leaves the reader to go looking.
    focusable()[0]?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      // Wrapping by hand, because the page behind the scrim is still in the
      // document and the browser would happily tab straight into it.
      if (e.shiftKey && (active === first || !panel?.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !panel?.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      restoreRef.current?.focus();
    };
  }, [open]);

  return ref;
}
