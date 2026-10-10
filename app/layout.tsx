import type { Metadata } from "next";
import { Instrument_Sans, Instrument_Serif, Newsreader, IBM_Plex_Mono } from "next/font/google";
import "./globals.css";
import { PrefsProvider, THEME_SCRIPT } from "./prefs";
import { Shortcuts } from "@/components/shortcuts";

// Four faces, each with one job, all self-hosted at build time so there is no
// runtime request and no layout shift. Newsreader is the prose: a text serif with
// an optical-size axis, drawn for long reading on screens. Instrument Serif is
// display only — titles and the masthead — and is never set below 1.5rem, where
// its hairlines would start to break up. Instrument Sans is the interface, and
// Plex Mono is the index voice: folios, counts and small labels.
const serif = Newsreader({
  subsets: ["latin"],
  style: ["normal", "italic"],
  axes: ["opsz"],
  display: "swap",
  variable: "--font-serif-face",
});

const display = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  display: "swap",
  variable: "--font-display-face",
});

const sans = Instrument_Sans({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-sans-face",
});

const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  display: "swap",
  variable: "--font-mono-face",
});

export const metadata: Metadata = {
  title: {
    default: "Inscription",
    template: "%s · Inscription",
  },
  description: "A quiet, editorial place to write, publish, and read together.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      data-theme="paper"
      className={`${serif.variable} ${display.variable} ${sans.variable} ${mono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        {/* First in the tab order on every route. Reaching the first story on
            the feed otherwise costs four destinations, ten genres and the
            account controls; on /write it costs the whole document tree. */}
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <PrefsProvider>
          {children}
          <Shortcuts />
        </PrefsProvider>
      </body>
    </html>
  );
}
