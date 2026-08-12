"use client";

import { usePathname } from "next/navigation";
import { useTransition } from "react";
import { dismissPost, toggleMute } from "@/app/actions";

/**
 * §3.7's controls, on the row they are about.
 *
 * Four items, and each one is a real write: two mutes, which are
 * `lib/visibility.ts`'s soft control and already existed (§2.5), and the two
 * halves of a dismissal, which are `app/actions.ts`'s `dismissPost`. Nothing
 * here is a preference stored in a browser — every one of them changes what the
 * next page of feed is made of, which is what §3.7 asks a control to do.
 *
 * A `<details>` rather than a portalled dialog: it is four links' worth of
 * menu, it belongs to the row it hangs off, and it needs no focus trap to be
 * operable from a keyboard. `onActed` lets the stream take the row away at
 * once — a control whose effect only arrives on the next request reads as a
 * control that did not work.
 */
export function FeedRowMenu({
  postId,
  authorId,
  handle,
  tag,
  onActed,
}: {
  postId: string;
  authorId: string;
  handle: string;
  /** The tag this row is *about* for this reader, or null when it carries
      none — the mute item is then simply absent rather than pointed at
      nothing. */
  tag: string | null;
  onActed: (act: { kind: "tag" | "author" | "post"; value: string }) => void;
}) {
  const [pending, start] = useTransition();
  // The route rather than a prop, as the bookmark control does it: the same row
  // is drawn on more than one stream and none of them should have to say where
  // they are.
  const path = usePathname();

  const act = (kind: "tag" | "author" | "post", value: string, run: () => Promise<void>) =>
    start(async () => {
      await run();
      onActed({ kind, value });
    });

  return (
    <details className="row-menu">
      <summary aria-label="More about this piece">···</summary>
      <div className="row-menu-panel">
        {tag && (
          <button
            type="button"
            disabled={pending}
            onClick={() => act("tag", tag, () => toggleMute("tag", tag, path))}
          >
            Mute #{tag}
          </button>
        )}
        <button
          type="button"
          disabled={pending}
          onClick={() => act("author", authorId, () => toggleMute("author", authorId, path))}
        >
          Mute {handle}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => act("post", postId, () => dismissPost(postId, "less", path))}
        >
          Show me less like this
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => act("post", postId, () => dismissPost(postId, "quiet", path))}
        >
          Not interested
        </button>
      </div>
    </details>
  );
}
