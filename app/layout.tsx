import type { Metadata } from "next";
import "./globals.css";
import { PrefsProvider, THEME_SCRIPT } from "./prefs";

export const metadata: Metadata = {
  title: "lede",
  description: "A quiet place to publish writing and be read closely.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="graphite" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <PrefsProvider>{children}</PrefsProvider>
      </body>
    </html>
  );
}
