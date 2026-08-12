"use client";

import { useState } from "react";

/** The blurb a writer attaches to a piece — set apart from the story itself. */
export function AuthorNote({ note }: { note: string }) {
  const [open, setOpen] = useState(true);
  const paras = note.split(/\n{2,}/).filter((p) => p.trim());
  return (
    // It was a rounded, tinted card sitting on top of the piece. It is a plate
    // now, which on this page means one hairline and nothing else: the note is
    // beside the story rather than above it.
    <div className="plate" style={{ padding: "0.875rem 1rem", marginBottom: "2rem" }}>
      <button
        className="hstack"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        style={{
          width: "100%",
          padding: 0,
          border: 0,
          background: "transparent",
          textAlign: "left",
        }}
      >
        <span className="eyebrow">Author&rsquo;s note</span>
        {/* The glyph repeats what `aria-expanded` already says, so it is taken
            out of the accessibility tree rather than announced twice. */}
        <span className="meta" style={{ marginLeft: "auto" }} aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
      </button>
      {open && (
        // A note is the writer speaking, so it is prose and takes the serif —
        // at the size and colour a comment takes, one step back from the piece.
        <div
          className="col serif dim"
          style={{ gap: "0.5rem", marginTop: "0.625rem", fontSize: "0.9375rem", lineHeight: 1.7 }}
        >
          {paras.map((p, i) => (
            <p key={i} style={{ margin: 0 }}>
              {p}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
