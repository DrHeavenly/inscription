"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePrefs, THEMES, FONTS, type TypeScope } from "@/app/prefs";
import { useDialog } from "./dialog";

/** Applies the reader's own type settings to the story body. */
export function ReaderSurface({ children }: { children: React.ReactNode }) {
  const { prefs, fontStack } = usePrefs();
  return (
    // `.prose` is §1.6's primitive and carries the size, the hanging punctuation
    // and the wrap guard; `.reader` adds what belongs to this surface alone.
    // They used to be the same three rules typed out twice.
    <div
      className="reader prose col"
      style={
        {
          fontFamily: fontStack,
          lineHeight: prefs.lh,
          // The stored size is a point size, but the surface is set in rem, so it
          // arrives as a ratio against the root instead of as a length. That is
          // what `--text-zoom` is for, and the prose is the only thing it reaches:
          // the page around it keeps the interface's measurements whatever the
          // reader has chosen, and a reader who has raised their browser's own
          // text size is scaled with rather than overridden.
          "--text-zoom": prefs.size / 16,
          // Spaced paragraphs take the surface's own gap. Indented ones close it,
          // because an indent and a blank line say the same thing twice. The gap
          // is set as the variable the headings and quotes measure against, so
          // closing it does not also halve the space around them.
          ...(prefs.para === "indented"
            ? ({ "--prose-gap": "0rem", textIndent: "2em" } as React.CSSProperties)
            : null),
        } as React.CSSProperties
      }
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
      {/* "Aa" is a mark rather than a word, so the button carries its name. */}
      <button
        className="ghost"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label="Reading settings"
      >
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
  scope = "reader",
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  extra?: React.ReactNode;
  /** Which pair of type settings this drawer edits. The reading drawer and the
   *  editor's format drawer are the same panel over two different numbers. */
  scope?: TypeScope;
}) {
  const { prefs, set } = usePrefs();
  const [mounted, setMounted] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const panelRef = useDialog<HTMLDivElement>(open, onClose);
  useEffect(() => setMounted(true), []);

  const writing = scope === "writer";
  const font = writing ? prefs.writerFont : prefs.font;
  const size = writing ? prefs.writerSize : prefs.size;
  const lh = writing ? prefs.writerLh : prefs.lh;
  const setFont = (v: string) => set(writing ? { writerFont: v } : { font: v });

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
        ...(writing ? { writerFont: "imported" } : { font: "imported" }),
      });
    reader.readAsDataURL(file);
  };

  if (!mounted) return null;

  // Portalled to <body>: the drawer is often triggered from inside a
  // backdrop-filtered bar, and that filter would otherwise become the
  // containing block for `position: fixed` and clip the drawer to the bar.
  return createPortal(
    <div
      ref={panelRef}
      className="glass fly col"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      // Hidden means hidden: a panel that is off means nothing is behind the
      // page waiting to be tabbed into.
      inert={!open}
      style={{
        position: "fixed",
        top: 0,
        right: 0,
        bottom: 0,
        width: "17.5rem",
        zIndex: 40,
        padding: "1.125rem 1.125rem 1.5rem",
        overflowY: "auto",
        // Pinned to the window rather than floating in it, so it closes with a
        // hairline on the edge it meets the page on and carries no shadow. A
        // radius at the viewport edge would notch the ground behind it.
        border: 0,
        borderLeft: "1px solid var(--rule-strong)",
        opacity: open ? 1 : 0,
        transform: open ? "translateX(0)" : "translateX(16px)",
        visibility: open ? "visible" : "hidden",
        gap: "1.5rem",
      }}
    >
      <div className="hstack">
        <div className="eyebrow">{title}</div>
        <button className="ghost" style={{ marginLeft: "auto" }} onClick={onClose}>
          Close
        </button>
      </div>

      <div className="col" style={{ gap: "0.5rem" }}>
        <div className="label">Theme</div>
        <div className="hstack" style={{ flexWrap: "wrap" }}>
          {THEMES.map((t) => (
            <button
              key={t.id}
              className={`chip${prefs.theme === t.id ? " on" : ""}`}
              aria-pressed={prefs.theme === t.id}
              onClick={() => set({ theme: t.id })}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="col" style={{ gap: "0.5rem" }}>
        <div className="label">Font</div>
        <select
          className="field"
          aria-label="Font"
          value={font}
          onChange={(e) => setFont(e.target.value)}
        >
          {FONTS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
          {prefs.importedName && <option value="imported">{prefs.importedName} (imported)</option>}
        </select>
        {/* The picker used to be a <label> around a hidden input, which left it
            off the tab order entirely: a display:none input takes no focus, and
            a label takes none either. A button reaches the same picker and is
            the only element here that can show a focus ring. */}
        <button
          className="ghost"
          style={{ alignSelf: "flex-start" }}
          onClick={() => fileRef.current?.click()}
        >
          Import font…
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".woff2,.woff,.ttf,.otf"
          style={{ display: "none" }}
          onChange={(e) => importFont(e.target.files?.[0])}
        />
        <div className="meta">
          {prefs.importedName
            ? `${prefs.importedName} (imported)${font === "imported" ? " · in use" : ""}`
            : "The site's own serif, plus system and web-safe faces · .woff2/.woff/.ttf/.otf under 2 MB"}
        </div>
      </div>

      <div className="col" style={{ gap: "0.75rem" }}>
        <div className="label">Layout</div>
        <Slider
          name="Text size"
          value={`${size}px`}
          min={12}
          max={28}
          step={1}
          raw={size}
          onChange={(v) => set(writing ? { writerSize: v } : { size: v })}
        />
        <Slider
          name="Line height"
          value={String(lh)}
          min={1.2}
          max={2.5}
          step={0.05}
          raw={lh}
          onChange={(v) => set(writing ? { writerLh: v } : { lh: v })}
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

      <div className="col" style={{ gap: "0.5rem" }}>
        <div className="label">Paragraphs</div>
        <div className="hstack">
          <button
            className={`chip${prefs.para === "spaced" ? " on" : ""}`}
            aria-pressed={prefs.para === "spaced"}
            onClick={() => set({ para: "spaced" })}
          >
            Spaced
          </button>
          <button
            className={`chip${prefs.para === "indented" ? " on" : ""}`}
            aria-pressed={prefs.para === "indented"}
            onClick={() => set({ para: "indented" })}
          >
            Indented
          </button>
        </div>
      </div>

      {/* §2.5's reader-side setting. Both choices show the author's warning
          above the title; the second one also veils the prose until tapped.
          There is no third choice that hides warnings — that is not a
          preference this site offers. */}
      {!writing && (
        <div className="col" style={{ gap: "0.5rem" }}>
          <div className="label">Content warnings</div>
          <div className="hstack">
            <button
              className={`chip${prefs.warnings === "show" ? " on" : ""}`}
              aria-pressed={prefs.warnings === "show"}
              onClick={() => set({ warnings: "show" })}
            >
              Show
            </button>
            <button
              className={`chip${prefs.warnings === "blur" ? " on" : ""}`}
              aria-pressed={prefs.warnings === "blur"}
              onClick={() => set({ warnings: "blur" })}
            >
              Blur the piece
            </button>
          </div>
        </div>
      )}

      {/* §4.3's two writing settings. They are the whole of what the editor
          asks the writer to decide, and both are phrased as what they do rather
          than as a feature name — "Curly quotes and dashes" is a thing a
          manuscript either has or does not. */}
      {writing && (
        <div className="col" style={{ gap: "0.75rem" }}>
          <div className="label">Writing</div>
          <Toggle
            name="Curly quotes and dashes"
            detail="Quotes curl the way they should, -- becomes an en dash, ... becomes an ellipsis. One undo puts back exactly what you typed."
            on={prefs.smartPunctuation}
            onChange={(v) => set({ smartPunctuation: v })}
          />
          <Toggle
            name="Typewriter scrolling"
            detail="Keeps the line you are writing at 45% of the page rather than at the bottom edge."
            on={prefs.typewriter}
            onChange={(v) => set({ typewriter: v })}
          />
        </div>
      )}

      {extra}
    </div>,
    document.body,
  );
}

/** A setting that is on or off, said as a sentence with the two chips every
 *  other choice in this drawer uses. `aria-pressed` carries the state; the
 *  detail line is the drawer's own voice explaining what changes. */
function Toggle({
  name,
  detail,
  on,
  onChange,
}: {
  name: string;
  detail: string;
  on: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="col" style={{ gap: "0.25rem" }}>
      <div className="hstack">
        <span className="meta">{name}</span>
        <div className="hstack" style={{ marginLeft: "auto" }}>
          <button className={`chip${on ? " on" : ""}`} aria-pressed={on} onClick={() => onChange(true)}>
            On
          </button>
          <button className={`chip${on ? "" : " on"}`} aria-pressed={!on} onClick={() => onChange(false)}>
            Off
          </button>
        </div>
      </div>
      <div className="meta" style={{ color: "var(--text-faint)", lineHeight: 1.5 }}>
        {detail}
      </div>
    </div>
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
      {/* A number that changes under the thumb, so it takes the metadata voice
          and its tabular figures: the readout stops shifting sideways as it
          counts, and the name beside it stays the same weight throughout. */}
      <div className="meta hstack" style={{ marginBottom: "0.125rem" }}>
        <span>{name}</span>
        <span style={{ marginLeft: "auto" }}>{value}</span>
      </div>
      {/* The name is drawn beside the slider rather than tied to it, so the
          control states its own; `aria-valuetext` reads "17px" over "17". */}
      <input
        type="range"
        aria-label={name}
        aria-valuetext={value}
        min={min}
        max={max}
        step={step}
        value={raw}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}
