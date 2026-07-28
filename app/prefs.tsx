"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

export const THEMES = [
  { id: "graphite", label: "Graphite" },
  { id: "midnight", label: "Midnight" },
  { id: "oled", label: "OLED" },
  { id: "paper", label: "Paper" },
  { id: "sepia", label: "Sepia" },
] as const;

/** System and web-safe faces only — nothing is downloaded. */
export const FONTS = [
  { value: "Georgia, serif", label: "Georgia" },
  { value: "Garamond, Georgia, serif", label: "Garamond" },
  { value: 'Palatino, "Palatino Linotype", serif', label: "Palatino" },
  { value: "Baskerville, Georgia, serif", label: "Baskerville" },
  { value: '"Times New Roman", Times, serif', label: "Times New Roman" },
  { value: "Charter, Georgia, serif", label: "Charter" },
  { value: "system-ui, -apple-system, sans-serif", label: "System Sans" },
  { value: "ui-monospace, Menlo, monospace", label: "Monospace" },
];

export const TEMPLATES = [
  {
    id: "novel",
    label: "Novel (6×9)",
    desc: "6in page, 0.75in margins · Garamond 17px / 1.6",
    font: "Garamond, Georgia, serif",
    size: 17,
    lh: 1.6,
  },
  {
    id: "ms",
    label: "Manuscript (Letter)",
    desc: "8.5in page, 1in margins · Times 16px / double-spaced",
    font: '"Times New Roman", Times, serif',
    size: 16,
    lh: 2.2,
  },
  {
    id: "flow",
    label: "Flow",
    desc: "No page · Georgia 17px / 1.7 on the theme background",
    font: "Georgia, serif",
    size: 17,
    lh: 1.7,
  },
] as const;

export type Prefs = {
  theme: string;
  font: string;
  size: number;
  lh: number;
  measure: number;
  para: "spaced" | "indented";
  template: "novel" | "ms" | "flow";
  importedName: string | null;
  importedData: string | null;
};

const DEFAULTS: Prefs = {
  theme: "graphite",
  font: "Garamond, Georgia, serif",
  size: 17,
  lh: 1.6,
  measure: 66,
  para: "spaced",
  template: "novel",
  importedName: null,
  importedData: null,
};

const KEY = "lede:prefs";

type Ctx = { prefs: Prefs; set: (patch: Partial<Prefs>) => void; fontStack: string };
const PrefsContext = createContext<Ctx | null>(null);

export function PrefsProvider({ children }: { children: React.ReactNode }) {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULTS);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) setPrefs({ ...DEFAULTS, ...JSON.parse(raw) });
    } catch {
      /* corrupt or unavailable storage falls back to defaults */
    }
  }, []);

  const set = useCallback((patch: Partial<Prefs>) => {
    setPrefs((p) => {
      const next = { ...p, ...patch };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* private mode — preferences just don't persist */
      }
      return next;
    });
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", prefs.theme);
  }, [prefs.theme]);

  // An imported face is registered once and then referenced by family name.
  useEffect(() => {
    if (!prefs.importedName || !prefs.importedData) return;
    let cancelled = false;
    const face = new FontFace(prefs.importedName, `url(${prefs.importedData})`);
    face
      .load()
      .then((f) => {
        if (!cancelled) document.fonts.add(f);
      })
      .catch(() => {
        /* an unreadable file silently keeps the previous face */
      });
    return () => {
      cancelled = true;
    };
  }, [prefs.importedName, prefs.importedData]);

  const fontStack = useMemo(
    () =>
      prefs.font === "imported" && prefs.importedName
        ? `"${prefs.importedName}", Garamond, Georgia, serif`
        : prefs.font,
    [prefs.font, prefs.importedName],
  );

  return <PrefsContext.Provider value={{ prefs, set, fontStack }}>{children}</PrefsContext.Provider>;
}

export function usePrefs(): Ctx {
  const ctx = useContext(PrefsContext);
  if (!ctx) throw new Error("usePrefs must be used inside PrefsProvider");
  return ctx;
}

/** Runs before paint so the stored theme never flashes through the default. */
export const THEME_SCRIPT = `try{var p=JSON.parse(localStorage.getItem(${JSON.stringify(
  KEY,
)})||"{}");document.documentElement.setAttribute("data-theme",p.theme||"graphite")}catch(e){document.documentElement.setAttribute("data-theme","graphite")}`;
