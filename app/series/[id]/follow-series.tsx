"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toggleSeriesFollow } from "@/app/actions";

/**
 * Follow the work rather than the writer (§2.2).
 *
 * The same quiet control the profile's follow is, and the same reasoning about
 * its name: the label carries the state — "Follow" is an offer, "Following" is
 * a fact — so there is no `aria-pressed` to have it announced twice. The series
 * title goes in the accessible name because this button and the author's own
 * follow button are two different commitments a page apart, and "Follow" alone
 * does not say which one is being taken.
 *
 * Nothing is shown to say how many people follow a series. That number is a
 * scoreboard and it would say nothing about the work.
 */
export function FollowSeriesButton({
  seriesId,
  title,
  following,
  path,
  signedIn,
}: {
  seriesId: string;
  title: string;
  following: boolean;
  path: string;
  signedIn: boolean;
}) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const word = following ? "Following" : "Follow";
  return (
    <button
      className={`ghost${following ? " on" : ""}`}
      aria-label={`${word} ${title}`}
      disabled={pending}
      onClick={() => {
        if (!signedIn) return router.push("/login");
        start(() => toggleSeriesFollow(seriesId, path));
      }}
    >
      {word}
    </button>
  );
}
