"use client";

import { useTransition } from "react";
import { toggleReaction } from "@/app/actions";
import { REACTIONS, commaNumber } from "@/lib/format";

export function Reactions({
  postId,
  counts,
  mine,
  path,
  signedIn,
}: {
  postId: string;
  counts: Record<string, number>;
  mine: string[];
  path: string;
  signedIn: boolean;
}) {
  const [pending, start] = useTransition();
  return (
    <div className="hstack" style={{ flexWrap: "wrap" }}>
      <div className="eyebrow">Reactions</div>
      {REACTIONS.map((r) => {
        const n = counts[r.kind] ?? 0;
        const on = mine.includes(r.kind);
        return (
          <button
            key={r.kind}
            className={`chip${on ? " on" : ""}`}
            // The wash is the only thing that says a reaction is yours, and a
            // wash is not announced.
            aria-pressed={on}
            disabled={!signedIn || pending}
            onClick={() => start(() => toggleReaction(postId, r.kind, path))}
          >
            {r.label}
            {n > 0 && ` · ${commaNumber(n)}`}
          </button>
        );
      })}
      {/* Why the row is dim used to be carried in a `title`, which a keyboard
          never opens and a thumb never hovers. It is a line of type now. */}
      {!signedIn && <span className="meta">Sign in to react.</span>}
    </div>
  );
}
