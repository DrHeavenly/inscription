"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

export const THEMES = [
  { id: "paper", label: "Vellum" },
  { id: "dusk", label: "Lamplight" },
  { id: "oled", label: "Night" },
] as const;

/** Five warm themes became three cool ones. The warm variants existed because
 *  a warm palette needed them; the graphite ramp replaces the reason. Stored
 *  preferences are mapped forward rather than dropped, so a reader who chose
 *  Hearth lands on its nearest counterpart instead of on the default. */
const THEME_MIGRATION: Record<string, string> = {
  sepia: "paper",
  graphite: "dusk",
  midnight: "dusk",
  paper: "paper",
  dusk: "dusk",
  oled: "oled",
};

export function resolveTheme(stored: unknown): string {
  return (typeof stored === "string" && THEME_MIGRATION[stored]) || "paper";
}

/** The site's own serif first, then system and web-safe faces. Nothing here is
 *  downloaded at read time: Newsreader is self-hosted by next/font at build
 *  time and reached through the same custom property the rest of the site sets
 *  prose in, so choosing it costs no request and the rest cost none either. */
export const FONTS = [
  { value: "var(--font-serif)", label: "Newsreader" },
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
    desc: "6in page, 0.75in margins · Newsreader 17px / 1.8",
    font: "var(--font-serif)",
    size: 17,
    lh: 1.8,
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

/** Reading and writing keep separate type settings. They used to share one
 *  `size`, `lh` and `font`, which meant dragging "Text size" in the reading
 *  drawer resized the editor's textarea and picking a manuscript template
 *  resized every piece the same person read. What a reader chose for reading is
 *  not what a writer chose for drafting; §1.4 asks for two numbers, so there
 *  are two. `measure`, `para` and `theme` stay shared — line width and
 *  paragraph style are the same question on both surfaces, and the theme is the
 *  whole application. */
export type Prefs = {
  theme: string;
  font: string;
  size: number;
  lh: number;
  writerFont: string;
  writerSize: number;
  writerLh: number;
  measure: number;
  para: "spaced" | "indented";
  template: "novel" | "ms" | "flow";
  /** §4.3's smart punctuation. On by default, which is only defensible because
   *  a single Mod+Z undoes any substitution it makes — see `applyEdit` in
   *  components/composer.tsx. A writer who wants typewriter quotes, or who is
   *  drafting something where a straight apostrophe is data rather than
   *  punctuation, turns it off here and nothing in the editor curls anything. */
  smartPunctuation: boolean;
  /** Keeps the caret at 45% of the writing area's height. Off by default: it is
   *  the one setting here that moves the page while nobody asked it to, and a
   *  writer who has not chosen it would experience that as the text sliding
   *  under their hands. */
  typewriter: boolean;
  importedName: string | null;
  importedData: string | null;
  /** §2.5's reader-side half of content warnings, device-local like every
   *  other preference here. `show` puts the author's warning above the title
   *  and leaves the piece alone; `blur` also veils the prose until the reader
   *  taps it. The warning itself is never hidden by either setting — a warning
   *  you have to reveal is not a warning. */
  warnings: "show" | "blur";
};

/** Which pair of fields a settings drawer reads and writes. */
export type TypeScope = "reader" | "writer";

const DEFAULTS: Prefs = {
  theme: "paper",
  // §1.4's prose body: 1rem at 1.8, which is what --text-zoom of exactly 1 and
  // an untouched line height mean. A fresh install reads the shape the type
  // scale describes rather than a shape nobody chose.
  font: "var(--font-serif)",
  size: 16,
  lh: 1.8,
  writerFont: "var(--font-serif)",
  writerSize: 17,
  writerLh: 1.8,
  measure: 66,
  para: "spaced",
  template: "novel",
  smartPunctuation: true,
  typewriter: false,
  importedName: null,
  importedData: null,
  warnings: "show",
};

const KEY = "inscription:prefs";

type Ctx = {
  prefs: Prefs;
  set: (patch: Partial<Prefs>) => void;
  fontStack: string;
  writerFontStack: string;
};
const PrefsContext = createContext<Ctx | null>(null);

export function PrefsProvider({ children }: { children: React.ReactNode }) {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULTS);
  // Whether the stored preferences have been read. Until they have, `prefs` is
  // the defaults, and writing the default theme to <html> would undo what
  // THEME_SCRIPT already set before paint — one frame of the wrong theme.
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const stored = JSON.parse(raw);
        setPrefs({ ...DEFAULTS, ...stored, theme: resolveTheme(stored?.theme) });
      }
    } catch {
      /* corrupt or unavailable storage falls back to defaults */
    }
    setLoaded(true);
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
    if (!loaded) return;
    document.documentElement.setAttribute("data-theme", prefs.theme);
  }, [loaded, prefs.theme]);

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

  // An imported face falls back to the site's own serif rather than to a named
  // system face, so a file that fails to load lands on the page's typography.
  const imported = prefs.importedName ? `"${prefs.importedName}", var(--font-serif)` : null;
  const fontStack = useMemo(
    () => (prefs.font === "imported" && imported ? imported : prefs.font),
    [prefs.font, imported],
  );
  const writerFontStack = useMemo(
    () => (prefs.writerFont === "imported" && imported ? imported : prefs.writerFont),
    [prefs.writerFont, imported],
  );

  return (
    <PrefsContext.Provider value={{ prefs, set, fontStack, writerFontStack }}>
      {children}
    </PrefsContext.Provider>
  );
}

export function usePrefs(): Ctx {
  const ctx = useContext(PrefsContext);
  if (!ctx) throw new Error("usePrefs must be used inside PrefsProvider");
  return ctx;
}

/** Runs before paint so the stored theme never flashes through the default.
 *  It carries its own copy of the migration map: the provider's pass runs after
 *  hydration, which is one paint too late to keep a retired theme off screen. */
export const THEME_SCRIPT = `try{var m=${JSON.stringify(
  THEME_MIGRATION,
)};var p=JSON.parse(localStorage.getItem(${JSON.stringify(
  KEY,
)})||"{}");document.documentElement.setAttribute("data-theme",m[p.theme]||"paper")}catch(e){document.documentElement.setAttribute("data-theme","paper")}`;
