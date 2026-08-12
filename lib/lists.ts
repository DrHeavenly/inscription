import { all, one } from "./db";
import { notBlocked, postScope } from "./visibility";

/**
 * Reading lists (§2.2): the reader's counterpart to a series. A series is
 * curated by the author of its parts; a list is curated by whoever reads them
 * and may gather work by anyone.
 *
 * Two rules govern everything below, and they are separate:
 *
 *   1. Whether the *list* may be seen. `private` is the default and means
 *      exactly one person, at the URL as everywhere else — `canSeeList()` is
 *      the whole definition and `/list/[id]` 404s on it.
 *   2. Whether each *piece in it* may be seen, which is not the curator's
 *      decision at all. A list is a list of links, and a link cannot grant a
 *      reader something the piece's own author has not: someone else's draft
 *      never appears, an unlisted piece appears only to a reader who could
 *      already open it, and a blocked pair's work drops out in both directions.
 *      That is `postScope()`, composed in `listItems()`.
 *
 * Rule 2 is why a list can hold more rows than it renders: `item_count` counts
 * the membership and `listItems()` returns what may be shown, and the page says
 * the difference in a sentence rather than leaving a hole in the run of rows.
 */

/** `public` and `unlisted` mean what they mean on a post. `draft` does not
    carry over — a list is never half-written, it is simply nobody's business
    but its owner's, so the third value is `private`, and it is the default. */
export const LIST_VISIBILITIES = ["private", "unlisted", "public"] as const;
export type ListVisibility = (typeof LIST_VISIBILITIES)[number];

export function isListVisibility(value: string): value is ListVisibility {
  return (LIST_VISIBILITIES as readonly string[]).includes(value);
}

export type ReadingList = {
  id: string;
  owner_id: string;
  handle: string;
  title: string;
  description: string;
  visibility: string;
  created_at: number;
  updated_at: number;
  /** Every membership row, including pieces this reader may not see. */
  item_count: number;
};

const LIST_SELECT = `
  SELECT l.id, l.owner_id, l.title, l.description, l.visibility,
         l.created_at, l.updated_at, u.handle,
         (SELECT COUNT(*) FROM reading_list_items i WHERE i.list_id = l.id) AS item_count
    FROM reading_lists l
    JOIN users u ON u.id = l.owner_id
`;

/**
 * Whether this reader may see this list at all.
 *
 * The one definition, called by the page before it renders and by every
 * mutation that is not the owner's own. It answers the list's own visibility
 * and nothing else — a block between the reader and the owner is asked
 * separately, by `blockedBetween()`, because that question is about two people
 * rather than about a document.
 */
export function canSeeList(
  list: { owner_id: string; visibility: string },
  viewerId: string | null | undefined,
): boolean {
  if (viewerId && list.owner_id === viewerId) return true;
  return list.visibility === "public" || list.visibility === "unlisted";
}

/** One list by id. The caller gates it: `canSeeList()` and, for a signed-in
    reader, `blockedBetween()` against the owner. */
export async function listById(id: string): Promise<ReadingList | undefined> {
  return one<ReadingList>(`${LIST_SELECT} WHERE l.id = ?`, id);
}

/**
 * One person's lists, as this reader may see them: everything for the owner,
 * public ones for everyone else. Unlisted lists are absent by definition —
 * "unlisted" means the URL is the way in — and blocks empty the tab in both
 * directions, the way they empty every other list on a profile.
 */
export async function listsByOwner(
  ownerId: string,
  viewerId: string | null = null,
): Promise<ReadingList[]> {
  const scope = notBlocked(viewerId, "l.owner_id");
  const mine = !!viewerId && viewerId === ownerId;
  return all<ReadingList>(
    `${LIST_SELECT}
      WHERE l.owner_id = ? AND ${scope.sql} ${mine ? "" : "AND l.visibility = 'public'"}
      ORDER BY l.updated_at DESC`,
    ownerId,
    ...scope.params,
  );
}

export type ListItem = {
  post_id: string;
  title: string;
  author_id: string;
  handle: string;
  series_title: string | null;
  part_no: number | null;
  word_count: number;
  visibility: string;
  position: number;
  added_at: number;
  note: string;
};

/**
 * The pieces in a list, in the curator's order, filtered to what this reader
 * may actually open.
 *
 * `listing` is the one thing that differs between the owner reading their own
 * list and anyone else reading it. For the owner it is `readable`: their own
 * drafts belong on their own shelf, and an unlisted piece they were given the
 * URL to is theirs to keep. For everyone else it is `public`, so a public list
 * cannot become a way of handing out an unlisted URL that its author only meant
 * to give to one person.
 *
 * Mutes are off for the same reason they are off on a bookmark shelf: putting a
 * piece in a list is a deliberate act of curation, and muting its author later
 * is a statement about a feed, not a request to gap a list you made. Blocks stay
 * on, in both directions — they are the control that empties a surface.
 */
export async function listItems(
  list: { id: string; owner_id: string },
  viewerId: string | null = null,
): Promise<ListItem[]> {
  const scope = postScope(viewerId, {
    listing: viewerId && viewerId === list.owner_id ? "readable" : "public",
    mutes: false,
  });
  return all<ListItem>(
    `SELECT p.id AS post_id, p.title, p.author_id, u.handle,
            s.title AS series_title, p.part_no, p.word_count, p.visibility,
            i.position, i.added_at, i.note
       FROM reading_list_items i
       JOIN posts p ON p.id = i.post_id
       JOIN users u ON u.id = p.author_id
       LEFT JOIN series s ON s.id = p.series_id
      WHERE i.list_id = ? AND ${scope.sql}
      ORDER BY i.position ASC, i.added_at ASC`,
    list.id,
    ...scope.params,
  );
}

/**
 * Which of this reader's lists already hold a given piece. The save control's
 * state, and the only query that reaches the membership table by post.
 *
 * Keyed on the reader's own id, so it can only ever answer about their lists.
 */
export async function listsContaining(userId: string, postId: string): Promise<string[]> {
  const rows = await all<{ list_id: string }>(
    `SELECT i.list_id
       FROM reading_list_items i JOIN reading_lists l ON l.id = i.list_id
      WHERE l.owner_id = ? AND i.post_id = ?`,
    userId,
    postId,
  );
  return rows.map((r) => r.list_id);
}
