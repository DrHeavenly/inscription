import type { Metadata } from "next";
import { Source_Serif_4, Inter } from "next/font/google";
import "./globals.css";
import { PrefsProvider, THEME_SCRIPT } from "./prefs";
import { Shortcuts } from "@/components/shortcuts";

// Both faces are self-hosted at build time, so there is no runtime request and
// no layout shift. Prose is set in the serif and the interface in the sans.
const serif = Source_Serif_4({
  subsets: ["latin"],
  style: ["normal", "italic"],
  display: "swap",
  variable: "--font-serif-face",
});

const sans = Inter({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-sans-face",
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
      data-theme="dusk"
      className={`${serif.variable} ${sans.variable}`}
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
