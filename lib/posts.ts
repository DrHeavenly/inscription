import { all, one } from "./db";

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

export type FeedOptions = {
  sort?: "latest" | "top";
  genre?: string;
  tag?: string;
  length?: "any" | "short" | "long";
  authorIds?: string[] | null;
  limit?: number;
};

export async function feed(opts: FeedOptions = {}): Promise<PostRow[]> {
  const { sort = "latest", genre, tag, length = "any", authorIds = null, limit = 40 } = opts;
  const where: string[] = ["p.visibility = 'public'", "p.published_at IS NOT NULL"];
  const params: unknown[] = [];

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

  if (authorIds) {
    if (authorIds.length === 0) return [];
    where.push(`p.author_id IN (${authorIds.map(() => "?").join(",")})`);
    params.push(...authorIds);
  }

  const order =
    sort === "top"
      ? `(SELECT COUNT(*) FROM reactions r WHERE r.post_id = p.id) DESC, p.published_at DESC`
      : `p.published_at DESC`;

  return all<PostRow>(
    `${POST_SELECT} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`,
    ...params,
    limit,
  );
}

/** Discovery search deliberately stays out of post bodies: it helps readers
    find a piece, writer, or thread without presenting itself as full-text search. */
export async function discover(query: string, limit = 40): Promise<PostRow[]> {
  const clean = query.trim().slice(0, 80);
  if (!clean) return [];
  const escaped = clean.replace(/[\\%_]/g, "\\$&");
  const term = `%${escaped}%`;
  return all<PostRow>(
    `${POST_SELECT}
      WHERE p.visibility = 'public' AND p.published_at IS NOT NULL
        AND (
          p.title LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR u.handle LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR p.genre LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = p.id AND t.tag LIKE ? ESCAPE '\\' COLLATE NOCASE)
        )
      ORDER BY p.published_at DESC
      LIMIT ?`,
    term,
    term,
    term,
    term,
    limit,
  );
}

export async function postById(id: string): Promise<PostRow | undefined> {
  return one<PostRow>(`${POST_SELECT} WHERE p.id = ?`, id);
}

export async function postsByAuthor(authorId: string, includePrivate: boolean): Promise<PostRow[]> {
  const filter = includePrivate ? "" : " AND p.visibility = 'public' AND p.published_at IS NOT NULL";
  return all<PostRow>(
    `${POST_SELECT} WHERE p.author_id = ?${filter} ORDER BY COALESCE(p.published_at, p.created_at) DESC`,
    authorId,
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

export async function trendingTags(limit = 8): Promise<{ tag: string; n: number }[]> {
  return all<{ tag: string; n: number }>(
    `SELECT t.tag, COUNT(*) AS n
       FROM post_tags t
       JOIN posts p ON p.id = t.post_id
      WHERE p.visibility = 'public'
      GROUP BY t.tag
      ORDER BY n DESC, t.tag ASC
      LIMIT ?`,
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

export type CommentNode = CommentRow & { children: CommentNode[] };

export async function commentTree(postId: string): Promise<CommentNode[]> {
  const rows = await all<CommentRow>(
    `SELECT c.*, u.handle
       FROM comments c JOIN users u ON u.id = c.author_id
      WHERE c.post_id = ?
      ORDER BY c.created_at ASC`,
    postId,
  );
  const byId = new Map<string, CommentNode>();
  for (const r of rows) byId.set(r.id, { ...r, children: [] });
  const roots: CommentNode[] = [];
  for (const node of byId.values()) {
    const parent = node.parent_id ? byId.get(node.parent_id) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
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

export async function seriesChapters(seriesId: string): Promise<PostRow[]> {
  return all<PostRow>(
    `${POST_SELECT} WHERE p.series_id = ? AND p.visibility = 'public' ORDER BY p.part_no ASC`,
    seriesId,
  );
}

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

  if (userId) {
    const replies = await all<{ handle: string; title: string; post_id: string; created_at: number }>(
      `SELECT u.handle, p.title, p.id AS post_id, c.created_at
         FROM comments c
         JOIN posts p ON p.id = c.post_id
         JOIN users u ON u.id = c.author_id
        WHERE p.author_id = ? AND c.author_id != ?
        ORDER BY c.created_at DESC LIMIT ?`,
      userId,
      userId,
      limit,
    );
    for (const r of replies) {
      items.push({ text: `${r.handle} replied to you`, sub: `on ${r.title}`, ts: r.created_at });
    }
    const followers = await all<{ handle: string; created_at: number }>(
      `SELECT u.handle, f.created_at
         FROM follows f JOIN users u ON u.id = f.follower_id
        WHERE f.followee_id = ? ORDER BY f.created_at DESC LIMIT ?`,
      userId,
      limit,
    );
    for (const f of followers) {
      items.push({ text: `${f.handle} followed you`, sub: "", ts: f.created_at });
    }
  }

  const published = await all<{
    handle: string;
    title: string;
    series_title: string | null;
    published_at: number;
  }>(
    `SELECT u.handle, p.title, s.title AS series_title, p.published_at
       FROM posts p
       JOIN users u ON u.id = p.author_id
       LEFT JOIN series s ON s.id = p.series_id
      WHERE p.visibility = 'public' AND p.published_at IS NOT NULL
      ORDER BY p.published_at DESC LIMIT ?`,
    limit,
  );
  for (const p of published) {
    items.push({
      text: `${p.handle} published ${p.title}`,
      sub: p.series_title ?? "",
      ts: p.published_at,
    });
  }

  return items.sort((a, b) => b.ts - a.ts).slice(0, limit);
}
