import { all, one } from "./db";
import { mentionHandles } from "./format";
import { knownMentions } from "./notifications";
import { commentScope, notBlocked, postScope } from "./visibility";

/**
 * Reading queries for posts and comments.
 *
 * Every function here that returns a *list* takes the reader whose list it is
 * and composes `postScope()` or `commentScope()` from lib/visibility.ts — one
 * definition of blocks, mutes and the draft/unlisted rules, rather than one per
 * surface. The few queries that deliberately do not are marked `unscoped:` with
 * the reason, and test/unit/visibility-seam.test.ts fails on any that is
 * neither scoped nor marked.
 */

export type PostRow = {
  id: string;
  author_id: string;
  handle: string;
  series_id: string | null;
  series_title: string | null;
  series_count: number | null;
  part_no: number | null;
  title: string;
  body: string;
  note: string;
  genre: string;
  visibility: string;
  /** §2.5. Empty means the author gave none; `cw_spoiler_safe` is their
      judgement that it can be shown in full on a feed row. */
  content_warning: string;
  cw_spoiler_safe: number;
  comments_enabled: number;
  word_count: number;
  published_at: number | null;
  created_at: number;
  updated_at: number;
  comment_count: number;
};

const POST_SELECT = `
  SELECT p.*, u.handle,
         s.title AS series_title,
         (SELECT COUNT(*) FROM posts sp
           WHERE sp.series_id = p.series_id AND sp.visibility = 'public') AS series_count,
         (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id)        AS comment_count
    FROM posts p
    JOIN users u  ON u.id = p.author_id
    LEFT JOIN series s ON s.id = p.series_id
`;

/**
 * The same row, assembled the way §3.6 requires of a *feed* path: no correlated
 * subqueries.
 *
 * `POST_SELECT` above carries two of them — a part count and a comment count,
 * each re-executed per row — which is affordable for one piece at its own URL
 * and is exactly what §3.6 forbids across two hundred candidates. Here the
 * comment count is read from `post_stats`, the table migration 0005 added for
 * this, and the part count comes from a single grouped derived table joined
 * once. A derived table is not a correlated subquery: it is evaluated once for
 * the statement rather than once per row.
 *
 * The price is that a feed row's comment count is as fresh as the last cron run
 * (§3.6's fifteen minutes) rather than as fresh as the request. That is the
 * trade the table exists to make, and it is invisible in the row: the count is
 * drawn only when it is above zero, and a piece nobody has replied to yet reads
 * the same either way. Every surface that needs a live count — the post page,
 * its thread — still goes through `POST_SELECT`.
 *
 * The four `stat_` columns ride along because the ranker needs them and a
 * second query for them would undo the point of the join. A piece the cron has
 * not reached has no row here at all, so every one of them coalesces to zero
 * and §3.5's grace — the platform median standing in below ten reads — decides
 * what that zero means, in `qualityPrior()` where the median is in hand.
 */
export const FEED_SELECT = `
  SELECT p.*, u.handle,
         s.title AS series_title,
         sc.n AS series_count,
         COALESCE(ps.comments, 0)    AS comment_count,
         COALESCE(ps.reactions, 0)   AS stat_reactions,
         COALESCE(ps.comments, 0)    AS stat_comments,
         COALESCE(ps.reads, 0)       AS stat_reads,
         COALESCE(ps.finishes, 0)    AS stat_finishes,
         COALESCE(ps.finish_rate, 0) AS stat_finish_rate
    FROM posts p
    JOIN users u  ON u.id = p.author_id
    LEFT JOIN series s ON s.id = p.series_id
    LEFT JOIN (SELECT series_id, COUNT(*) AS n FROM posts
                WHERE visibility = 'public' AND series_id IS NOT NULL
                GROUP BY series_id) sc ON sc.series_id = p.series_id
    LEFT JOIN post_stats ps ON ps.post_id = p.id
`;

/** A feed row with the quality signals `FEED_SELECT` joins in. */
export type FeedRow = PostRow & {
  stat_reactions: number;
  stat_comments: number;
  stat_reads: number;
  stat_finishes: number;
  stat_finish_rate: number;
};

/** Where a chronological page resumes: the last row it drew. Both halves are
    needed because `published_at` is not unique — two pieces published in the
    same millisecond would otherwise straddle the boundary and one of them would
    be drawn twice or not at all. */
export type FeedCursor = { publishedAt: number; id: string };

export type FeedOptions = {
  sort?: "latest" | "top";
  genre?: string;
  tag?: string;
  length?: "any" | "short" | "long";
  authorIds?: string[] | null;
  /** Followed series, OR-ed with `authorIds`: §3.7's Following tab is the
      people *and* the works this reader asked to be told about. */
  seriesIds?: string[] | null;
  before?: FeedCursor | null;
  limit?: number;
  /** Whose feed this is. Null for a signed-out visitor, who has no blocks and
      no mutes and therefore sees everything public. */
  viewerId?: string | null;
};

export async function feed(opts: FeedOptions = {}): Promise<FeedRow[]> {
  const {
    sort = "latest",
    genre,
    tag,
    length = "any",
    authorIds = null,
    seriesIds = null,
    before = null,
    limit = 40,
    viewerId = null,
  } = opts;
  const scope = postScope(viewerId);
  const where: string[] = [scope.sql];
  const params: unknown[] = [...scope.params];

  if (genre) {
    where.push("p.genre = ?");
    params.push(genre);
  }
  if (tag) {
    where.push("EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = p.id AND t.tag = ?)");
    params.push(tag);
  }
  if (length === "short") where.push("p.word_count < 2000");
  if (length === "long") where.push("p.word_count >= 2000");

  // Two lists that mean one question — "the writers I follow, or the serials I
  // follow" — so they are OR-ed into a single clause. A caller passing both as
  // empty is asking about nobody, which is an empty feed rather than every feed.
  if (authorIds || seriesIds) {
    const arms: string[] = [];
    if (authorIds?.length) {
      arms.push(`p.author_id IN (${authorIds.map(() => "?").join(",")})`);
      params.push(...authorIds);
    }
    if (seriesIds?.length) {
      arms.push(`p.series_id IN (${seriesIds.map(() => "?").join(",")})`);
      params.push(...seriesIds);
    }
    if (!arms.length) return [];
    where.push(`(${arms.join(" OR ")})`);
  }

  // Keyset rather than OFFSET: the next page starts after the last row drawn,
  // so a piece published while the reader was reading cannot shunt a row from
  // page one onto page two.
  if (before) {
    where.push("(p.published_at < ? OR (p.published_at = ? AND p.id > ?))");
    params.push(before.publishedAt, before.publishedAt, before.id);
  }

  // Both orders end in `p.id ASC`, which is what makes the cursor above exact:
  // an order that leaves ties unresolved has no "after this row".
  const order =
    sort === "top"
      ? `COALESCE(ps.reactions, 0) DESC, p.published_at DESC, p.id ASC`
      : `p.published_at DESC, p.id ASC`;

  return all<FeedRow>(
    `${FEED_SELECT} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`,
    ...params,
    limit,
  );
}

/** Discovery search deliberately stays out of post bodies: it helps readers
    find a piece, writer, or thread without presenting itself as full-text search. */
export async function discover(
  query: string,
  viewerId: string | null = null,
  limit = 40,
): Promise<PostRow[]> {
  const clean = query.trim().slice(0, 80);
  if (!clean) return [];
  const escaped = clean.replace(/[\\%_]/g, "\\$&");
  const term = `%${escaped}%`;
  const scope = postScope(viewerId);
  return all<PostRow>(
    `${POST_SELECT}
      WHERE ${scope.sql}
        AND (
          p.title LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR u.handle LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR p.genre LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = p.id AND t.tag LIKE ? ESCAPE '\\' COLLATE NOCASE)
        )
      ORDER BY p.published_at DESC
      LIMIT ?`,
    ...scope.params,
    term,
    term,
    term,
    term,
    limit,
  );
}

/**
 * One piece by id.
 *
 * unscoped: a URL is not a list. A mute is explicitly soft (§2.5) and must not
 * break a link someone followed on purpose; a block is enforced by the page,
 * which calls `blockedBetween()` before it renders, because a query that
 * returned nothing here could not tell a blocked reader apart from a deleted
 * piece and the page needs to.
 */
export async function postById(id: string): Promise<PostRow | undefined> {
  return one<PostRow>(`${POST_SELECT} WHERE p.id = ?`, id);
}

/**
 * One writer's shelf. `includePrivate` is the author looking at their own
 * profile, which is the only way a draft is ever returned.
 *
 * Mutes are off: a reader standing on a muted writer's profile has navigated
 * there deliberately, and an empty page would be a lie about what is published.
 * Blocks are on, in both directions, which is what empties this list for a pair
 * who have blocked each other.
 */
export async function postsByAuthor(
  authorId: string,
  includePrivate: boolean,
  viewerId: string | null = null,
): Promise<PostRow[]> {
  const scope = postScope(viewerId, {
    listing: includePrivate ? "readable" : "public",
    mutes: false,
  });
  return all<PostRow>(
    `${POST_SELECT} WHERE p.author_id = ? AND ${scope.sql}
      ORDER BY COALESCE(p.published_at, p.created_at) DESC`,
    authorId,
    ...scope.params,
  );
}

export async function tagsFor(postId: string): Promise<string[]> {
  const rows = await all<{ tag: string }>(
    "SELECT tag FROM post_tags WHERE post_id = ? ORDER BY tag",
    postId,
  );
  return rows.map((r) => r.tag);
}

export async function tagsForMany(postIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (!postIds.length) return map;
  const rows = await all<{ post_id: string; tag: string }>(
    `SELECT post_id, tag FROM post_tags WHERE post_id IN (${postIds.map(() => "?").join(",")}) ORDER BY tag`,
    ...postIds,
  );
  for (const r of rows) {
    const list = map.get(r.post_id) ?? [];
    list.push(r.tag);
    map.set(r.post_id, list);
  }
  return map;
}

/** Which of these posts the reader has saved, in one query for the whole
    stream — a feed row asking for itself would be forty round trips to draw
    forty words. Signed-out readers have no list, so the caller passes no id and
    gets an empty set back without touching the database. */
export async function bookmarkedIds(
  userId: string | null | undefined,
  postIds: string[],
): Promise<Set<string>> {
  if (!userId || !postIds.length) return new Set();
  const rows = await all<{ post_id: string }>(
    `SELECT post_id FROM bookmarks
      WHERE user_id = ? AND post_id IN (${postIds.map(() => "?").join(",")})`,
    userId,
    ...postIds,
  );
  return new Set(rows.map((r) => r.post_id));
}

/** The tag rail beside the feed, counted over the same pool the feed draws
    from — a tag whose only pieces this reader has muted is not trending here. */
export async function trendingTags(
  viewerId: string | null = null,
  limit = 8,
): Promise<{ tag: string; n: number }[]> {
  const scope = postScope(viewerId);
  return all<{ tag: string; n: number }>(
    `SELECT t.tag, COUNT(*) AS n
       FROM post_tags t
       JOIN posts p ON p.id = t.post_id
      WHERE ${scope.sql}
      GROUP BY t.tag
      ORDER BY n DESC, t.tag ASC
      LIMIT ?`,
    ...scope.params,
    limit,
  );
}

export type CommentRow = {
  id: string;
  post_id: string;
  author_id: string;
  handle: string;
  parent_id: string | null;
  body: string;
  created_at: number;
};

export type CommentNode = CommentRow & {
  children: CommentNode[];
  /** §2.4. The handles this remark names that are real accounts, resolved here
      and nowhere else. The renderer links these and leaves every other `@word`
      as the plain text it is, so a mention cannot be manufactured client-side. */
  mentions: string[];
};

/**
 * One post's thread, as this reader may see it: a blocked person's remarks are
 * absent in both directions, and so is anything hanging off them.
 *
 * A reply whose parent was filtered out is dropped rather than promoted to the
 * top of the thread — it was written as an answer, and standing it up alone
 * would put words in its author's mouth. `parent_id` is only ever another
 * comment on the same post, so a missing parent means exactly one thing.
 */
export async function commentTree(
  postId: string,
  viewerId: string | null = null,
): Promise<CommentNode[]> {
  const scope = commentScope(viewerId);
  const rows = await all<CommentRow>(
    `SELECT c.*, u.handle
       FROM comments c JOIN users u ON u.id = c.author_id
      WHERE c.post_id = ? AND ${scope.sql}
      ORDER BY c.created_at ASC`,
    postId,
    ...scope.params,
  );
  // One lookup for the thread, after the scope has run: a remark this reader
  // cannot see contributes no handles to resolve.
  const known = await knownMentions(rows.map((r) => r.body));
  const byId = new Map<string, CommentNode>();
  for (const r of rows) {
    const mentions = mentionHandles(r.body).filter((h) => known.has(h));
    byId.set(r.id, { ...r, children: [], mentions });
  }
  const roots: CommentNode[] = [];
  for (const node of byId.values()) {
    if (node.parent_id) {
      byId.get(node.parent_id)?.children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

export async function reactionCounts(postId: string): Promise<Record<string, number>> {
  const rows = await all<{ kind: string; n: number }>(
    "SELECT kind, COUNT(*) AS n FROM reactions WHERE post_id = ? GROUP BY kind",
    postId,
  );
  return Object.fromEntries(rows.map((r) => [r.kind, r.n]));
}

export async function myReactions(postId: string, userId: string): Promise<string[]> {
  const rows = await all<{ kind: string }>(
    "SELECT kind FROM reactions WHERE post_id = ? AND user_id = ?",
    postId,
    userId,
  );
  return rows.map((r) => r.kind);
}

/**
 * The parts either side of this one.
 *
 * unscoped: chapter navigation inside a work the reader is already reading.
 * Every part here has the same author as the post they are standing on, so a
 * block has already been decided by the page; and a mute that broke "next
 * chapter" would be the hard control wearing the soft control's name.
 */
export async function seriesNeighbours(
  post: PostRow,
): Promise<{ prev: PostRow | null; next: PostRow | null }> {
  if (!post.series_id || post.part_no == null) return { prev: null, next: null };
  const prev =
    (await one<PostRow>(
      `${POST_SELECT} WHERE p.series_id = ? AND p.part_no < ? AND p.visibility = 'public'
       ORDER BY p.part_no DESC LIMIT 1`,
      post.series_id,
      post.part_no,
    )) ?? null;
  const next =
    (await one<PostRow>(
      `${POST_SELECT} WHERE p.series_id = ? AND p.part_no > ? AND p.visibility = 'public'
       ORDER BY p.part_no ASC LIMIT 1`,
      post.series_id,
      post.part_no,
    )) ?? null;
  return { prev, next };
}

/** unscoped: the chapters menu, for the same reason as `seriesNeighbours`. */
export async function seriesChapters(seriesId: string): Promise<PostRow[]> {
  return all<PostRow>(
    `${POST_SELECT} WHERE p.series_id = ? AND p.visibility = 'public' ORDER BY p.part_no ASC`,
    seriesId,
  );
}

/** unscoped: three counts about one writer, on the profile page that already
    decided whether this reader may be here. Filtering a total by the reader's
    mutes would report a different number of pieces to every visitor. */
export async function authorStats(authorId: string) {
  const followers = await one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM follows WHERE followee_id = ?",
    authorId,
  );
  const row = await one<{ words: number; pieces: number }>(
    `SELECT COALESCE(SUM(word_count), 0) AS words, COUNT(*) AS pieces
       FROM posts WHERE author_id = ? AND visibility = 'public'`,
    authorId,
  );
  return { followers: followers?.n ?? 0, words: row?.words ?? 0, pieces: row?.pieces ?? 0 };
}

export type ActivityItem = { text: string; sub: string; ts: number };

export async function recentActivity(userId: string | null, limit = 5): Promise<ActivityItem[]> {
  const items: ActivityItem[] = [];

  const comments = commentScope(userId);
  if (userId) {
    const replies = await all<{ handle: string; title: string; post_id: string; created_at: number }>(
      `SELECT u.handle, p.title, p.id AS post_id, c.created_at
         FROM comments c
         JOIN posts p ON p.id = c.post_id
         JOIN users u ON u.id = c.author_id
        WHERE p.author_id = ? AND c.author_id != ? AND ${comments.sql}
        ORDER BY c.created_at DESC LIMIT ?`,
      userId,
      userId,
      ...comments.params,
      limit,
    );
    for (const r of replies) {
      items.push({ text: `${r.handle} replied to you`, sub: `on ${r.title}`, ts: r.created_at });
    }
    // A list of people, so it composes `notBlocked` against the column that
    // names them — the rule `AGENTS.md` states for anything listing users, and
    // the one query on this page that was relying on `toggleBlock` having
    // deleted the follow rows instead. That deletion is real, but it is a
    // second place the guarantee would have to be remembered; here it is the
    // same clause every other list uses.
    const followBlocks = notBlocked(userId, "f.follower_id");
    const followers = await all<{ handle: string; created_at: number }>(
      `SELECT u.handle, f.created_at
         FROM follows f JOIN users u ON u.id = f.follower_id
        WHERE f.followee_id = ? AND ${followBlocks.sql}
        ORDER BY f.created_at DESC LIMIT ?`,
      userId,
      ...followBlocks.params,
      limit,
    );
    for (const f of followers) {
      items.push({ text: `${f.handle} followed you`, sub: "", ts: f.created_at });
    }
  }

  const published = postScope(userId);
  const publications = await all<{
    handle: string;
    title: string;
    series_title: string | null;
    published_at: number;
  }>(
    `SELECT u.handle, p.title, s.title AS series_title, p.published_at
       FROM posts p
       JOIN users u ON u.id = p.author_id
       LEFT JOIN series s ON s.id = p.series_id
      WHERE ${published.sql}
      ORDER BY p.published_at DESC LIMIT ?`,
    ...published.params,
    limit,
  );
  for (const p of publications) {
    items.push({
      text: `${p.handle} published ${p.title}`,
      sub: p.series_title ?? "",
      ts: p.published_at,
    });
  }

  return items.sort((a, b) => b.ts - a.ts).slice(0, limit);
}
