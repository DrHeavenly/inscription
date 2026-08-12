"use client";

import { useTransition } from "react";
import { resolveReport } from "@/app/actions";

/**
 * The two ways a report ends. `Action taken` is the one that notifies the
 * reported party (§2.5); `Dismiss` closes it and tells nobody, because being
 * reported and cleared is not news anyone needs.
 */
export function ResolveControls({ reportId }: { reportId: string }) {
  const [pending, start] = useTransition();
  return (
    <span className="hstack">
      <button
        className="ghost"
        disabled={pending}
        onClick={() => start(() => resolveReport(reportId, "resolved"))}
      >
        Action taken
      </button>
      <button
        className="ghost"
        disabled={pending}
        onClick={() => start(() => resolveReport(reportId, "dismissed"))}
      >
        Dismiss
      </button>
    </span>
  );
}
