"use client";

import { useCallback, useMemo, useState, useTransition } from "react";
import { moreFeed } from "@/app/actions";
import { PostEntry } from "@/components/post-entry";
import { FeedRowMenu } from "@/components/feed-row-menu";
import type { FeedItem, FeedPage, FeedQuery } from "@/lib/candidates";

/**
 * The stream, and §4.4's decision about how it grows.
 *
 * **No infinite scroll** (resolved decision 6). A fiction post is a
 * destination, not a card, and a feed that keeps producing more of itself while
 * someone scrolls is a feed optimising for the scroll. So the next twenty rows
 * arrive when they are asked for, once per tap, and they are *appended* — the
 * rows already read stay where they were, which is the whole difference between
 * paging and reloading.
 *
 * Every row's title carries `prefetch`, from `PostEntry`, so the tap that
 * follows the tap that loaded them opens instantly.
 *
 * The component is a client component for one reason: appending. The first page
 * is server-rendered into it and is in the document before any JavaScript
 * arrives; a reader whose script never loads gets that page, its links, and no
 * `Load more` — which is a shorter feed, not a broken one.
 */
export function FeedStream({
  initial,
  query,
  cursor: initialCursor,
  more: initialMore,
  now,
  signedIn,
  ranked,
  empty,
}: {
  initial: FeedItem[];
  query: FeedQuery;
  cursor: FeedPage["cursor"];
  more: boolean;
  now: number;
  signedIn: boolean;
  /** Whether these rows came from `rank()`. Only a ranked row carries a reason
      and the controls that argue with it. */
  ranked: boolean;
  empty: string;
}) {
  const [items, setItems] = useState<FeedItem[]>(initial);
  const [cursor, setCursor] = useState(initialCursor);
  const [more, setMore] = useState(initialMore);
  const [failed, setFailed] = useState(false);
  const [pending, start] = useTransition();
  // Rows the reader has just muted or dismissed. They are hidden rather than
  // spliced out, so the ids stay in `shown` below: a piece the reader has
  // decided against is still a piece they were shown, and the next page must
  // not offer it again.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());

  const visible = useMemo(() => items.filter((i) => !hidden.has(i.post.id)), [items, hidden]);

  const loadMore = useCallback(() => {
    setFailed(false);
    start(async () => {
      try {
        const page = await moreFeed({
          view: query.view,
          genre: query.genre,
          tag: query.tag,
          length: query.length,
          cursor,
          shown: items.map((i) => i.post.id),
        });
        // Null is the signed-out reader asking for a ranked page, which has no
        // answer; an empty page is the end of the feed. Both stop the control.
        if (!page || !page.items.length) {
          setMore(false);
          return;
        }
        const seen = new Set(items.map((i) => i.post.id));
        setItems((held) => [...held, ...page.items.filter((i) => !seen.has(i.post.id))]);
        setCursor(page.cursor);
        setMore(page.more);
      } catch {
        // A failed request leaves the rows that are already here alone and
        // offers the tap again. There is no toast: the control saying "try
        // again" is the whole message.
        setFailed(true);
      }
    });
  }, [cursor, items, query]);

  const acted = useCallback(
    (act: { kind: "tag" | "author" | "post"; value: string }) => {
      setHidden((held) => {
        const next = new Set(held);
        for (const item of items) {
          const hit =
            act.kind === "post"
              ? item.post.id === act.value
              : act.kind === "author"
                ? item.post.author_id === act.value
                : item.tags.includes(act.value);
          if (hit) next.add(item.post.id);
        }
        return next;
      });
    },
    [items],
  );

  if (!visible.length) return <div className="empty-state">{empty}</div>;

  return (
    <>
      {visible.map((item, i) => (
        <PostEntry
          key={item.post.id}
          index={i + 1}
          post={item.post}
          tags={item.tags}
          now={now}
          bookmarked={signedIn ? item.bookmarked : undefined}
          reason={ranked ? item.reason : undefined}
          menu={
            ranked && signedIn ? (
              <FeedRowMenu
                postId={item.post.id}
                authorId={item.post.author_id}
                handle={`@${item.post.handle}`}
                tag={item.topTag}
                onActed={acted}
              />
            ) : undefined
          }
        />
      ))}

      {more && (
        <div className="feed-more">
          <button type="button" className="ghost" disabled={pending} onClick={loadMore}>
            {pending ? "Loading…" : failed ? "Try again" : "Load more"}
          </button>
        </div>
      )}
    </>
  );
}
