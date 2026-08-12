"use client";

import { useState } from "react";
import { usePrefs } from "@/app/prefs";

/**
 * §2.5 and §4.4. A content warning is authorial courtesy, not moderation: the
 * author writes it, and it renders above the title where a reader meets it
 * before the work rather than in it.
 *
 * The reader's half is a device-local preference with two settings. Both show
 * the warning — that is the invariant, and it is why the veil below wraps the
 * prose and never the plate. "Blur" adds a veil over the body that one tap
 * lifts; "show" leaves the prose alone for a reader who has decided that being
 * told is enough.
 */
export function ContentWarning({ warning }: { warning: string }) {
  if (!warning) return null;
  return (
    <aside className="plate cw-plate" role="note">
      <span className="eyebrow cw-eyebrow">Content warning</span>
      <p className="cw-text">{warning}</p>
    </aside>
  );
}

/**
 * The veil over the prose. Server-rendered children pass straight through, so
 * the text is in the document for a reader whose JavaScript never arrives —
 * blurred text is a preference, not a permission, and hiding the piece outright
 * from a browser that cannot un-hide it would be worse than showing it.
 */
export function WarningVeil({
  warned,
  children,
}: {
  warned: boolean;
  children: React.ReactNode;
}) {
  const { prefs } = usePrefs();
  const [revealed, setRevealed] = useState(false);
  const veiled = warned && prefs.warnings === "blur" && !revealed;

  if (!veiled) return <>{children}</>;

  return (
    <div className="cw-veil">
      <div className="cw-veiled" aria-hidden="true">
        {children}
      </div>
      {/* One control over the whole veil: a tap anywhere lifts it, and it is a
          real button so the keyboard and a screen reader get the same offer. */}
      <button type="button" className="cw-reveal" onClick={() => setRevealed(true)}>
        Tap to read
      </button>
    </div>
  );
}

/**
 * The feed row's version. An author who marked the wording spoiler-safe gets it
 * shown; otherwise a reader learns only that a warning exists, which is what
 * `cw_spoiler_safe = 0` means — the warning would give the work away.
 */
export function ContentWarningEyebrow({
  warning,
  spoilerSafe,
}: {
  warning: string;
  spoilerSafe: boolean;
}) {
  if (!warning) return null;
  return (
    <div className="eyebrow cw-eyebrow">
      {spoilerSafe ? `Content warning · ${warning}` : "Content warning"}
    </div>
  );
}
