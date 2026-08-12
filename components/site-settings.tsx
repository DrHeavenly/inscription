"use client";

import { useState } from "react";
import { SettingsDrawer } from "./reader";

export function SiteSettingsButton({ label = "Settings" }: { label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {/* No class: this sits among the rail's and the phone menu's own links,
          and both style their bare buttons to match them. `.ghost` would set it
          a weight and a size apart from the rows it stands in. */}
      <button onClick={() => setOpen(true)} aria-expanded={open}>
        {label}
      </button>
      <SettingsDrawer title="Appearance" open={open} onClose={() => setOpen(false)} />
    </>
  );
}
