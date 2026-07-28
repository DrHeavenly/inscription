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
      <button className={`ghost${open ? " on" : ""}`} onClick={() => setOpen((o) => !o)}>
        Chapters
      </button>
      <div
        className="glass fly col"
        style={{
          position: "absolute",
          top: "100%",
          right: 0,
          marginTop: 4,
          width: 260,
          maxHeight: 320,
          overflowY: "auto",
          zIndex: 30,
          padding: 6,
          borderRadius: 12,
          boxShadow: "0 4px 16px var(--shade)",
          opacity: open ? 1 : 0,
          transform: open ? "translateY(0)" : "translateY(6px)",
          visibility: open ? "visible" : "hidden",
          gap: 1,
        }}
      >
        {chapters.map((c) => (
          <Link
            key={c.id}
            href={`/s/${c.id}`}
            className={`ghost${c.id === currentId ? " on" : ""}`}
            style={{ fontSize: 13, display: "block", padding: "4px 8px" }}
          >
            {c.part_no ? `${c.part_no}. ` : ""}
            {c.title}
          </Link>
        ))}
      </div>
    </div>
  );
}
