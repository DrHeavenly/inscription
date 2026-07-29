import type { Metadata } from "next";
import "./globals.css";
import { PrefsProvider, THEME_SCRIPT } from "./prefs";

export const metadata: Metadata = {
  title: {
    default: "Inscription",
    template: "%s · Inscription",
  },
  description: "A warm, thoughtful place to write, publish, and read together.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="paper" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <PrefsProvider>{children}</PrefsProvider>
      </body>
    </html>
  );
}
