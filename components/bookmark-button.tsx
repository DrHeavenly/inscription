"use client";

import { usePathname } from "next/navigation";
import { useTransition } from "react";
import { toggleBookmark } from "@/app/actions";

/**
 * One tap to keep a piece, from a feed row or the foot of a post.
 *
 * The label carries the whole state — "Bookmark" is an offer, "Bookmarked" is
 * a fact — so there is no `aria-pressed` here. A toggle that changes both its
 * name and its pressed state is announced twice ("Bookmarked, pressed"), and
 * of the two the word is the one a reader can also see. There is no count
 * beside it and there never should be: how many people saved a story is the
 * author's business at best and a vanity number at worst.
 *
 * The path comes from the router rather than a prop, because the same control
 * appears in four streams and each of them would otherwise have to be told
 * where it is.
 *
 * Nothing renders this for a signed-out reader. A row of dead controls in
 * every stream teaches nothing that the sign-in page doesn't.
 */
export function BookmarkButton({
  postId,
  bookmarked,
  postTitle,
}: {
  postId: string;
  bookmarked: boolean;
  /** Passed in a stream, where twenty buttons all named "Bookmark" tell a
      screen reader nothing about which piece each one keeps. The visible word
      stays at the front of the name, so speech control still reaches it. */
  postTitle?: string;
}) {
  const [pending, start] = useTransition();
  const pathname = usePathname();
  const word = bookmarked ? "Bookmarked" : "Bookmark";
  return (
    <button
      type="button"
      className={`ghost${bookmarked ? " on" : ""}`}
      aria-label={postTitle ? `${word} ${postTitle}` : undefined}
      disabled={pending}
      onClick={() => start(() => toggleBookmark(postId, pathname))}
    >
      {word}
    </button>
  );
}
