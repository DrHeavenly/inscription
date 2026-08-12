"use client";

import { useEffect, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { clearReadingHistory } from "@/app/actions";
import { useDialog } from "@/components/dialog";
import { plural } from "@/lib/format";

/**
 * Erasing the ledger is irreversible and there is no undo to offer afterwards,
 * so the confirmation is a real dialog rather than a second click on the same
 * button: it names what goes, names what stays, and puts the destructive verb
 * on a control the reader has to move to.
 *
 * Nothing announces success. The list emptying is the confirmation, and a toast
 * would be the wrong voice for it.
 */
export function ClearHistory({ count }: { count: number }) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [pending, start] = useTransition();
  const panelRef = useDialog<HTMLDivElement>(open, () => setOpen(false));

  useEffect(() => setMounted(true), []);

  const confirm = () =>
    start(async () => {
      await clearReadingHistory();
      setOpen(false);
    });

  return (
    <>
      <button
        type="button"
        className="ghost danger"
        disabled={count === 0}
        onClick={() => setOpen(true)}
      >
        Clear my reading history
      </button>

      {mounted &&
        open &&
        // Portalled like the site's other overlays: a fixed panel rendered
        // inside the page's own flow would sit under the header's blur.
        createPortal(
          <div
            className="chrome fly"
            onClick={() => setOpen(false)}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 50,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 24,
            }}
          >
            <div
              ref={panelRef}
              onClick={(e) => e.stopPropagation()}
              className="glass fly col"
              role="dialog"
              aria-modal="true"
              aria-labelledby="clear-history-title"
              style={{ width: "100%", maxWidth: 420, padding: 20, gap: 12 }}
            >
              <div className="label" id="clear-history-title">
                Clear your reading history?
              </div>
              {/* It names the profile as well as the ledger because it deletes
                  both (§3.7). A control that erased what the feed had learned
                  without saying so would be asking for consent to one thing and
                  performing another. */}
              <p className="dim" style={{ margin: 0, fontSize: "0.875rem", lineHeight: 1.6 }}>
                This deletes {plural(count, "reading record")}, your place in everything you have
                started, and everything your feed has learned about what you like — your For you
                feed starts again from nothing. It cannot be undone. Your bookmarks stay where
                they are.
              </p>
              <div className="hstack" style={{ gap: 8, justifyContent: "flex-end" }}>
                <button type="button" className="ghost" onClick={() => setOpen(false)}>
                  Cancel
                </button>
                <button type="button" className="ghost danger" disabled={pending} onClick={confirm}>
                  {pending ? "Clearing…" : "Clear it"}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
