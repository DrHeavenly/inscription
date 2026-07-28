"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { usePrefs, THEMES, FONTS } from "@/app/prefs";

/** Applies the reader's own type settings to the story body. */
export function ReaderSurface({ children }: { children: React.ReactNode }) {
  const { prefs, fontStack } = usePrefs();
  return (
    <div
      className="reader col"
      style={{
        fontFamily: fontStack,
        fontSize: prefs.size,
        lineHeight: prefs.lh,
        color: "var(--text)",
        gap: prefs.para === "spaced" ? 18 : 0,
        textIndent: prefs.para === "indented" ? "2em" : 0,
      }}
    >
      {children}
    </div>
  );
}

export function ReaderMeasure({ children }: { children: React.ReactNode }) {
  const { prefs } = usePrefs();
  return <div style={{ width: "100%", maxWidth: `${prefs.measure}ch` }}>{children}</div>;
}

export function ReaderControls() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        Aa
      </button>
      <SettingsDrawer title="Reading" open={open} onClose={() => setOpen(false)} />
    </>
  );
}

export function SettingsDrawer({
  title,
  open,
  onClose,
  extra,
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  extra?: React.ReactNode;
}) {
  const { prefs, set } = usePrefs();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const importFont = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      alert("Imported fonts are stored in your browser. Keep them under 2 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () =>
      set({
        importedName: file.name.replace(/\.[^.]+$/, ""),
        importedData: String(reader.result),
        font: "imported",
      });
    reader.readAsDataURL(file);
  };

  if (!mounted) return null;

  // Portalled to <body>: the drawer is often triggered from inside a
  // backdrop-filtered bar, and that filter would otherwise become the
  // containing block for `position: fixed` and clip the drawer to the bar.
  return createPortal(
    <div
      className="glass fly col"
      style={{
        position: "fixed",
        top: 0,
        right: 0,
        bottom: 0,
        width: 280,
        zIndex: 40,
        padding: "18px 18px 24px",
        overflowY: "auto",
        // Only the inward corners round: rounding at the viewport edge notches
        // the page background and reads as a glitch.
        borderRadius: "12px 0 0 12px",
        borderRight: 0,
        boxShadow: `-8px 0 32px var(--shade)`,
        opacity: open ? 1 : 0,
        transform: open ? "translateX(0)" : "translateX(16px)",
        visibility: open ? "visible" : "hidden",
        gap: 22,
      }}
    >
      <div className="row">
        <div className="label">{title}</div>
        <button className="ghost" style={{ marginLeft: "auto" }} onClick={onClose}>
          Close
        </button>
      </div>

      <div className="col" style={{ gap: 8 }}>
        <div className="label">Theme</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {THEMES.map((t) => (
            <button
              key={t.id}
              className={`chip${prefs.theme === t.id ? " on" : ""}`}
              onClick={() => set({ theme: t.id })}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="col" style={{ gap: 8 }}>
        <div className="label">Font</div>
        <select className="field" value={prefs.font} onChange={(e) => set({ font: e.target.value })}>
          {FONTS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
          {prefs.importedName && <option value="imported">{prefs.importedName} (imported)</option>}
        </select>
        <label className="ghost" style={{ alignSelf: "flex-start", fontSize: 13 }}>
          Import font…
          <input
            type="file"
            accept=".woff2,.woff,.ttf,.otf"
            style={{ display: "none" }}
            onChange={(e) => importFont(e.target.files?.[0])}
          />
        </label>
        <div className="meta">
          {prefs.importedName
            ? `${prefs.importedName} (imported) · in use`
            : "System and web-safe faces only · .woff2/.woff/.ttf/.otf under 2 MB"}
        </div>
      </div>

      <div className="col" style={{ gap: 12 }}>
        <div className="label">Layout</div>
        <Slider
          name="Text size"
          value={`${prefs.size}px`}
          min={12}
          max={28}
          step={1}
          raw={prefs.size}
          onChange={(v) => set({ size: v })}
        />
        <Slider
          name="Line height"
          value={String(prefs.lh)}
          min={1.2}
          max={2.5}
          step={0.05}
          raw={prefs.lh}
          onChange={(v) => set({ lh: v })}
        />
        <Slider
          name="Line width"
          value={`${prefs.measure}ch`}
          min={40}
          max={100}
          step={1}
          raw={prefs.measure}
          onChange={(v) => set({ measure: v })}
        />
      </div>

      <div className="col" style={{ gap: 8 }}>
        <div className="label">Paragraphs</div>
        <div style={{ display: "flex", gap: 6 }}>
          <button
            className={`chip${prefs.para === "spaced" ? " on" : ""}`}
            onClick={() => set({ para: "spaced" })}
          >
            Spaced
          </button>
          <button
            className={`chip${prefs.para === "indented" ? " on" : ""}`}
            onClick={() => set({ para: "indented" })}
          >
            Indented
          </button>
        </div>
      </div>

      {extra}
    </div>,
    document.body,
  );
}

export function Slider({
  name,
  value,
  min,
  max,
  step,
  raw,
  onChange,
}: {
  name: string;
  value: string;
  min: number;
  max: number;
  step: number;
  raw: number;
  onChange: (v: number) => void;
}) {
  return (
    <div>
      <div style={{ display: "flex", fontSize: 13, color: "var(--text-dim)", marginBottom: 2 }}>
        <span>{name}</span>
        <span style={{ marginLeft: "auto" }}>{value}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={raw}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}
