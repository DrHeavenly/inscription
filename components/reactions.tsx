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
    <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
      <div className="label" style={{ marginRight: 4 }}>
        Reactions
      </div>
      {REACTIONS.map((r) => {
        const n = counts[r.kind] ?? 0;
        const on = mine.includes(r.kind);
        return (
          <button
            key={r.kind}
            className={`chip${on ? " on" : ""}`}
            disabled={!signedIn || pending}
            title={signedIn ? undefined : "Sign in to react"}
            onClick={() => start(() => toggleReaction(postId, r.kind, path))}
          >
            {r.label}
            {n > 0 && ` · ${commaNumber(n)}`}
          </button>
        );
      })}
    </div>
  );
}
