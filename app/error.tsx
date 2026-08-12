"use client";

import { Brand } from "@/components/brand";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="error-page" id="main">
      <Brand />
      <div>
        <span className="eyebrow">A page came loose</span>
        <h1>Inscription couldn’t open this page.</h1>
        <p>Your writing is still safe. Try the page again, or return to the community feed.</p>
        <div className="hstack">
          <button className="primary" onClick={reset}>Try again</button>
          {/* A hard navigation on purpose: this boundary catches a crash, and a
              full document load is what reliably discards the broken client
              state that `next/link` would carry across with it. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a className="ghost" href="/">Back home</a>
        </div>
      </div>
    </main>
  );
}
