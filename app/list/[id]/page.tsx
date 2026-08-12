import Link from "next/link";
import { notFound } from "next/navigation";
import { Brand } from "@/components/brand";
import { LibraryRow } from "@/app/library/row";
import { currentUser } from "@/lib/auth";
import { now } from "@/lib/db";
import { plural, readingMinutes, relativeTime } from "@/lib/format";
import { canSeeList, listById, listItems, type ListItem } from "@/lib/lists";
import { discover, postById, type PostRow } from "@/lib/posts";
import { blockedBetween } from "@/lib/visibility";
import { AddToListButton, ItemTools, ListSettings } from "./list-controls";

/**
 * A reading list (§2.2): the reader's counterpart to a series, at a URL that is
 * gated the way a post's is.
 *
 * Three separate questions are answered here, in this order, and none of them
 * stands in for another:
 *
 *   1. May this reader see the list? `canSeeList()`. A private list is its
 *      owner's alone, at its own address as everywhere else, and the answer for
 *      everyone else is 404 rather than a refusal — a page that said "this list
 *      is private" would confirm that the id names something.
 *   2. Is there a block between this reader and its owner? Then the list is not
 *      here either, in both directions, and for the same reason the post page
 *      404s on one.
 *   3. May this reader see each piece *in* it? That is `listItems()`, which
 *      scopes every row, and it is not the curator's decision — a list cannot
 *      hand out what a piece's own author has not. Rows that do not survive that
 *      are counted and said in a sentence, so a filtered list reads as a shorter
 *      list rather than as a page with holes in it.
 *
 * The shell and the rows are /library's, down to the class names and the row
 * component: a list is a shelf, and shelves on this site look like one thing.
 */
export default async function ListPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string }>;
}) {
  const { id } = await params;
  const { q } = await searchParams;
  const list = await listById(id);
  if (!list) notFound();

  const me = await currentUser();
  if (!canSeeList(list, me?.id)) notFound();
  if (await blockedBetween(me?.id, list.owner_id)) notFound();

  const isOwner = me?.id === list.owner_id;
  const items = await listItems(list, me?.id ?? null);
  // Every membership row that this reader may not open: a draft they do not
  // own, an unlisted piece in someone else's public list, a blocked writer's
  // work. Named rather than silently dropped, because a list of nine that shows
  // seven is otherwise a list that looks broken.
  const hidden = Math.max(0, list.item_count - items.length);
  const ref = now();
  const path = `/list/${list.id}`;

  const query = (q ?? "").trim().slice(0, 80);
  const candidates = isOwner && me && query ? await findPieces(query, me.id) : [];
  const already = new Set(items.map((i) => i.post_id));

  return (
    <main className="library-page">
      <header className="search-header">
        <Brand back />
        <nav className="page-links" aria-label="Primary">
          <Link href="/">Feed</Link>
          <Link href={`/u/${list.handle}`}>{list.handle}</Link>
          {isOwner && <Link href="/library">Library</Link>}
        </nav>
      </header>

      <div className="library-content" id="main">
        <div className="collection-hero">
          <div className="collection-heading">
            <span className="eyebrow">
              {/* The owner is told what their list is; a visitor can see for
                  themselves that they are reading it. */}
              {isOwner && list.visibility !== "public"
                ? `${list.visibility} reading list`
                : "Reading list"}
            </span>
            <h1 className="serif">{list.title}</h1>
            <div className="meta">
              <Link href={`/u/${list.handle}`}>@{list.handle}</Link>
              {/* What is on this page, not what is in the table: a count that
                  included rows the reader cannot open would be a promise the
                  list below does not keep. The difference is said underneath,
                  once, where it can be explained. */}
              {` · ${plural(items.length, "piece")} · updated ${relativeTime(list.updated_at, ref)}`}
            </div>
          </div>
          {isOwner && (
            <div className="collection-actions">
              <ListSettings
                listId={list.id}
                title={list.title}
                description={list.description}
                visibility={list.visibility}
              />
            </div>
          )}
        </div>

        {list.description && <p className="collection-note">{list.description}</p>}

        <section className="library-section">
          <h2 className="section-heading">
            <span>In this list</span>
            <span className="rule-accent" />
          </h2>

          {items.length === 0 ? (
            <p className="empty-state">
              {isOwner
                ? "Nothing here yet. Find a piece below and it takes its place in the list."
                : "Nothing in this list yet."}
            </p>
          ) : (
            <ol className="library-list">
              {items.map((item, i) => (
                <LibraryRow
                  key={item.post_id}
                  post={item}
                  meta={itemMeta(item, ref)}
                  action={
                    isOwner ? (
                      <ItemTools
                        listId={list.id}
                        postId={item.post_id}
                        title={item.title}
                        first={i === 0}
                        last={i === items.length - 1}
                      />
                    ) : undefined
                  }
                />
              ))}
            </ol>
          )}

          {hidden > 0 && (
            <p className="empty-state">
              {plural(hidden, "piece")} in this list {hidden === 1 ? "is" : "are"} not available to
              you. A piece can be taken down, made private again, or belong to someone one of you
              has blocked.
            </p>
          )}
        </section>

        {isOwner && (
          <section className="library-section">
            <h2 className="section-heading">
              <span>Add a piece</span>
              <span className="rule-accent" />
            </h2>

            {/* A plain GET form: the search runs on the server, the results are
                a page you can link to or reload, and nothing needs JavaScript
                until there is something to add. */}
            <form action={path} method="get" role="search" className="search-form">
              <input
                name="q"
                className="field"
                type="search"
                maxLength={80}
                defaultValue={query}
                aria-label="Find a piece to add"
                placeholder="Title, writer, tag, or the link to a piece"
              />
              <button className="primary" type="submit">
                Find
              </button>
            </form>

            {query &&
              (candidates.length === 0 ? (
                <p className="empty-state">
                  Nothing matched. An unlisted piece will not turn up in a search — paste its link
                  instead.
                </p>
              ) : (
                <ol className="library-list">
                  {candidates.map((post) => (
                    <LibraryRow
                      key={post.id}
                      post={{
                        post_id: post.id,
                        title: post.title,
                        author_id: post.author_id,
                        handle: post.handle,
                        series_title: post.series_title,
                        part_no: post.part_no,
                        word_count: post.word_count,
                        visibility: post.visibility,
                      }}
                      meta={[
                        `${readingMinutes(post.word_count)} min`,
                        post.visibility === "public" ? "" : post.visibility,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      action={
                        already.has(post.id) ? (
                          <span className="meta">In this list</span>
                        ) : (
                          <AddToListButton
                            listId={list.id}
                            postId={post.id}
                            title={post.title}
                            path={`${path}?q=${encodeURIComponent(query)}`}
                          />
                        )
                      }
                    />
                  ))}
                </ol>
              ))}
          </section>
        )}
      </div>
    </main>
  );
}

function itemMeta(item: ListItem, ref: number): string {
  return [
    `${readingMinutes(item.word_count)} min`,
    item.visibility === "public" ? "" : item.visibility,
    `added ${relativeTime(item.added_at, ref)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** A post id as it appears in a link someone pasted, or on its own. */
const POST_LINK = /(?:^|\/s\/)([a-z0-9]{8,32})(?:[/?#]|$)/i;

/**
 * What the owner can put in their list, for a phrase they typed.
 *
 * Two ways in, because they answer different needs. `discover()` searches what
 * is listed, scoped to this reader as every other search is. A pasted link
 * resolves one piece directly, which is the only way to reach an unlisted piece
 * — its URL is its permission, and someone holding it may keep it.
 *
 * Both are only an offer: `addToList` rechecks every one of these conditions
 * against the database before it writes a row.
 */
async function findPieces(query: string, viewerId: string): Promise<PostRow[]> {
  const found = await discover(query, viewerId, 12);
  const seen = new Set(found.map((p) => p.id));

  const link = POST_LINK.exec(query);
  if (link) {
    const post = await postById(link[1]);
    if (
      post &&
      !seen.has(post.id) &&
      // A draft belongs to its author alone; an unlisted piece is fair to keep.
      (post.visibility !== "draft" || post.author_id === viewerId) &&
      !(await blockedBetween(viewerId, post.author_id))
    ) {
      // First, because it is the piece the reader named exactly.
      return [post, ...found];
    }
  }
  return found;
}
