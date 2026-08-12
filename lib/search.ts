import { all, run } from "./db.ts";
import { postScope } from "./visibility.ts";

/**
 * Full-text search over titles, bodies and comments (§2.2's "Upgrade" row).
 *
 * `lib/posts.ts`'s `discover()` deliberately stays out of post bodies — it is
 * the quick "find me that writer" box. This is the other thing: a reader looking
 * for a half-remembered sentence. Both exist because they answer different
 * questions, and conflating them would make the fast one slow.
 *
 * The index is written from here rather than by a trigger; see the comment atop
 * migrations/0007_search.sql for why. Every mutation that changes a post's text
 * calls `indexPost`, and `deleteFromIndex` runs when one is removed. A path that
 * forgets is a bug a test can catch, which a missing trigger is not.
 *
 * Visibility is NOT the index's job. It stores every post, drafts included, so
 * that a rebuild is one statement and no write path can leave a row unindexed;
 * who may then *see* a hit is decided by `postScope()` from lib/visibility.ts,
 * exactly as it is for every other list in the app. Filtering at index time
 * would produce a second, quieter definition of who may see what, which is the
 * thing lib/visibility.ts exists to prevent.
 *
 * Because the scope is the ordinary listing one, search reaches public,
 * published writing and nothing else — §5.2 requires that an unlisted piece
 * never appear here, its URL being the whole of its permission. A consequence
 * worth stating plainly: a writer cannot search their own drafts either. That
 * is a real limitation rather than an oversight, and closing it means a scope
 * that admits the viewer's own unpublished work without admitting anyone
 * else's, which is a decision for whoever wants the feature.
 */

export type SearchHit = {
  id: string;
  title: string;
  handle: string;
  author_id: string;
  series_title: string | null;
  published_at: number | null;
  word_count: number;
  /** The matched phrase in context, with the match wrapped in the marks below. */
  excerpt: string;
  rank: number;
};

/** What `snippet()` wraps a match in. Escaped at render time like any other
    body text — these are markers for the component, never HTML. */
export const MARK_OPEN = "⌈";
export const MARK_CLOSE = "⌉";

/**
 * Turns what someone typed into an FTS5 query.
 *
 * FTS5's syntax is a small language, and a reader typing an apostrophe or a
 * hyphen is not writing in it — an unescaped `"` or a bare `-` is a syntax error
 * that surfaces as "no results" for a query that should have worked. So every
 * token is quoted, which also makes `AND` and `OR` and `NEAR` search for
 * themselves rather than operate. A trailing token gets a prefix `*` so results
 * appear while someone is still typing the last word.
 */
export function toMatchQuery(raw: string): string {
  const tokens = raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 12);
  if (!tokens.length) return "";
  return tokens
    .map((t, i) => (i === tokens.length - 1 ? `"${t}"*` : `"${t}"`))
    .join(" AND ");
}

export async function indexPost(post: {
  id: string;
  title: string;
  body: string;
}): Promise<void> {
  await run("DELETE FROM posts_fts WHERE post_id = ?", post.id);
  await run(
    "INSERT INTO posts_fts (post_id, title, body) VALUES (?, ?, ?)",
    post.id, post.title, post.body,
  );
}

export async function indexComment(comment: {
  id: string;
  postId: string;
  body: string;
}): Promise<void> {
  await run("DELETE FROM comments_fts WHERE comment_id = ?", comment.id);
  await run(
    "INSERT INTO comments_fts (comment_id, post_id, body) VALUES (?, ?, ?)",
    comment.id, comment.postId, comment.body,
  );
}

export async function deletePostFromIndex(postId: string): Promise<void> {
  await run("DELETE FROM posts_fts WHERE post_id = ?", postId);
  await run("DELETE FROM comments_fts WHERE post_id = ?", postId);
}

export async function deleteCommentFromIndex(commentId: string): Promise<void> {
  await run("DELETE FROM comments_fts WHERE comment_id = ?", commentId);
}

/**
 * Search published writing.
 *
 * `bm25` weights a title match above a body match — someone typing a title is
 * usually looking for that piece, not for the pieces that mention it.
 */
export async function searchPosts(
  query: string,
  viewerId: string | null = null,
  limit = 30,
): Promise<SearchHit[]> {
  const match = toMatchQuery(query);
  if (!match) return [];
  const scope = postScope(viewerId);
  return all<SearchHit>(
    `SELECT p.id, p.title, u.handle, p.author_id, s.title AS series_title,
            p.published_at, p.word_count,
            snippet(posts_fts, 2, ?, ?, '…', 12) AS excerpt,
            bm25(posts_fts, 10.0, 1.0) AS rank
       FROM posts_fts
       JOIN posts p ON p.id = posts_fts.post_id
       JOIN users u ON u.id = p.author_id
       LEFT JOIN series s ON s.id = p.series_id
      WHERE posts_fts MATCH ? AND ${scope.sql}
      ORDER BY rank
      LIMIT ?`,
    MARK_OPEN, MARK_CLOSE, match, ...scope.params, limit,
  );
}

export type CommentHit = {
  comment_id: string;
  post_id: string;
  post_title: string;
  handle: string;
  author_id: string;
  excerpt: string;
  created_at: number;
};

/** Search discussion. Comments on a piece the reader may not see are not hits. */
export async function searchComments(
  query: string,
  viewerId: string | null = null,
  limit = 20,
): Promise<CommentHit[]> {
  const match = toMatchQuery(query);
  if (!match) return [];
  const scope = postScope(viewerId);
  return all<CommentHit>(
    `SELECT c.id AS comment_id, p.id AS post_id, p.title AS post_title,
            u.handle, c.author_id, c.created_at,
            snippet(comments_fts, 2, ?, ?, '…', 12) AS excerpt
       FROM comments_fts
       JOIN comments c ON c.id = comments_fts.comment_id
       JOIN posts p ON p.id = c.post_id
       JOIN users u ON u.id = c.author_id
      WHERE comments_fts MATCH ? AND ${scope.sql}
      ORDER BY bm25(comments_fts)
      LIMIT ?`,
    MARK_OPEN, MARK_CLOSE, match, ...scope.params, limit,
  );
}

/**
 * Rebuilds the indexes only if they have drifted from the tables they mirror.
 *
 * The cheap check is a row count on each side. It catches the two ways this
 * index can be wrong: a write path that forgot to call, and a corpus that
 * existed before the index did — which is exactly what a deploy adding search to
 * a live site produces, and it is silent, because an empty index is a search box
 * that simply finds nothing.
 *
 * Counting rather than unconditionally rebuilding because the rebuild is two
 * DELETEs and two INSERT…SELECTs over every post and comment on the site: cheap
 * today, wasteful every fifteen minutes once it is not.
 */
export async function reindexIfDrifted(): Promise<{
  drifted: boolean;
  posts: number;
  comments: number;
}> {
  const [counts] = await all<{ p: number; pf: number; c: number; cf: number }>(
    `SELECT (SELECT COUNT(*) FROM posts)        AS p,
            (SELECT COUNT(*) FROM posts_fts)    AS pf,
            (SELECT COUNT(*) FROM comments)     AS c,
            (SELECT COUNT(*) FROM comments_fts) AS cf`,
  );
  const drifted =
    Number(counts?.p ?? 0) !== Number(counts?.pf ?? 0) ||
    Number(counts?.c ?? 0) !== Number(counts?.cf ?? 0);
  if (!drifted) return { drifted: false, posts: Number(counts?.pf ?? 0), comments: Number(counts?.cf ?? 0) };
  const rebuilt = await rebuildIndex();
  return { drifted: true, ...rebuilt };
}

/**
 * Rebuilds both indexes from the tables they mirror.
 *
 * The answer to the drift a code-written index can suffer. `npm run reindex`
 * calls it directly; the cron reaches it through `reindexIfDrifted()`.
 */
export async function rebuildIndex(): Promise<{ posts: number; comments: number }> {
  await run("DELETE FROM posts_fts");
  await run("DELETE FROM comments_fts");
  await run(
    "INSERT INTO posts_fts (post_id, title, body) SELECT id, title, body FROM posts",
  );
  await run(
    "INSERT INTO comments_fts (comment_id, post_id, body) SELECT id, post_id, body FROM comments",
  );
  const [p] = await all<{ n: number }>("SELECT COUNT(*) AS n FROM posts_fts");
  const [c] = await all<{ n: number }>("SELECT COUNT(*) AS n FROM comments_fts");
  return { posts: Number(p?.n ?? 0), comments: Number(c?.n ?? 0) };
}
