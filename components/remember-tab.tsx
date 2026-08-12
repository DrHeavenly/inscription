"use client";

import { useEffect, useRef } from "react";
import { setFeedTab } from "@/app/actions";

/**
 * §3.7's "the tab choice persists in `prefs`", without putting a write in front
 * of a page a reader only wanted to look at.
 *
 * The tabs are ordinary links, so navigation stays prefetched and a reader with
 * no JavaScript still moves between them. This draws nothing at all; it notices
 * afterwards that the tab on screen is not the tab on record and says so, once.
 * A reader who returns to the tab they already had stored writes nothing.
 */
export function RememberTab({ tab, stored }: { tab: string; stored: string | null }) {
  const written = useRef(stored);
  useEffect(() => {
    if (written.current === tab) return;
    written.current = tab;
    void setFeedTab(tab);
  }, [tab]);
  return null;
}
