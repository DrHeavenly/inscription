"use client";

import { useState } from "react";

/** The blurb a writer attaches to a piece — set apart from the story itself. */
export function AuthorNote({ note }: { note: string }) {
  const [open, setOpen] = useState(true);
  const paras = note.split(/\n{2,}/).filter((p) => p.trim());
  return (
    <div
      style={{
        border: "1px solid var(--border)",
        borderRadius: 6,
        padding: "12px 14px",
        marginBottom: 32,
        background: "var(--bg-panel)",
      }}
    >
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          width: "100%",
          padding: 0,
          border: 0,
          background: "transparent",
          color: "var(--text-dim)",
          cursor: "pointer",
          textAlign: "left",
        }}
      >
        <span className="label">Author&rsquo;s note</span>
        <span style={{ marginLeft: "auto", fontSize: 12 }}>{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div
          className="col"
          style={{ marginTop: 10, fontSize: 13, lineHeight: 1.6, color: "var(--text-dim)", gap: 8 }}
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
