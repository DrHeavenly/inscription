"use client";

import { useState } from "react";
import { SettingsDrawer } from "./reader";

export function SiteSettingsButton({ label = "Settings" }: { label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className="ghost"
        style={{ textAlign: "left", width: "100%" }}
        onClick={() => setOpen(true)}
        aria-expanded={open}
      >
        {label}
      </button>
      <SettingsDrawer title="Appearance" open={open} onClose={() => setOpen(false)} />
    </>
  );
}
