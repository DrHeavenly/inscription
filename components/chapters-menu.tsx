"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

export function ChaptersMenu({
  chapters,
  currentId,
}: {
  chapters: { id: string; title: string; part_no: number | null }[];
  currentId: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        className={`ghost${open ? " on" : ""}`}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        Chapters
      </button>
      {/* Anchored to the button that opened it, so the hairline and the
          translucent panel are enough to lift it off the page; the shadow and
          the radius it used to carry both belonged to the card vocabulary. */}
      <div
        className="glass fly col chapters-menu"
        style={{
          position: "absolute",
          top: "100%",
          right: 0,
          marginTop: "0.25rem",
          width: "16.25rem",
          maxHeight: "20rem",
          overflowY: "auto",
          zIndex: 30,
          padding: "0.25rem",
          gap: 1,
          opacity: open ? 1 : 0,
          transform: open ? "translateY(0)" : "translateY(6px)",
          visibility: open ? "visible" : "hidden",
        }}
      >
        {chapters.map((c) => (
          <Link
            key={c.id}
            href={`/s/${c.id}`}
            className={`ghost${c.id === currentId ? " on" : ""}`}
            aria-current={c.id === currentId ? "page" : undefined}
          >
            {c.part_no ? `${c.part_no}. ` : ""}
            {c.title}
          </Link>
        ))}
      </div>
    </div>
  );
}
