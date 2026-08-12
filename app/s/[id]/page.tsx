import Link from "next/link";
import { notFound } from "next/navigation";
import { now, one } from "@/lib/db";
import { currentUser } from "@/lib/auth";
import {
  bookmarkedIds,
  commentTree,
  myReactions,
  postById,
  reactionCounts,
  seriesChapters,
  seriesNeighbours,
  tagsFor,
} from "@/lib/posts";
import { absoluteDate, commaNumber, plural, readingMinutes } from "@/lib/format";
import { Prose } from "@/components/prose";
import { ReaderControls, ReaderMeasure, ReaderSurface } from "@/components/reader";
import { AuthorNote } from "@/components/author-note";
import { Reactions } from "@/components/reactions";
import { CommentForm, CommentThread } from "@/components/comments";
import { ChaptersMenu } from "@/components/chapters-menu";
import { ReadingBeacon } from "@/components/reading-beacon";
import { BookmarkButton } from "@/components/bookmark-button";
import { Brand } from "@/components/brand";
import { ContentWarning, WarningVeil } from "@/components/content-warning";
import { MuteButton, ReportButton } from "@/components/safety-controls";
import { blockedBetween, isMuted } from "@/lib/visibility";

/** The beacon needs the article element; the article needs no other id. */
const ARTICLE_ID = "story-article";

export default async function StoryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const post = await postById(id);
  if (!post) notFound();

  const me = await currentUser();
  if (post.visibility === "draft" && post.author_id !== me?.id) notFound();
  // §2.5: a block takes a person off every surface, and a post page is one.
  // 404 rather than a message, in both directions: the page a blocked reader
  // gets should be indistinguishable from the page for a piece that was taken
  // down, and the blocker should not be told which of their blocks they just
  // walked into either.
  if (await blockedBetween(me?.id, post.author_id)) notFound();

  // §3.1 keeps no ledger for an anonymous reader, and `recordReading` discards
  // an author's passes over their own work as proofreading rather than taste.
  // Neither gets the beacon mounted at all, rather than a tracker whose every
  // sample the action would throw away.
  const tracked = !!me && me.id !== post.author_id;

  const ref = now();
  const [tags, counts, mine, neighbours, chapters, roots, progress, saved] = await Promise.all([
    tagsFor(post.id),
    reactionCounts(post.id),
    me ? myReactions(post.id, me.id) : Promise.resolve([]),
    seriesNeighbours(post),
    post.series_id ? seriesChapters(post.series_id) : Promise.resolve([]),
    post.comments_enabled ? commentTree(post.id, me?.id ?? null) : Promise.resolve([]),
    me && me.id !== post.author_id
      ? one<{ depth: number; finished: number }>(
          "SELECT depth, finished FROM reading_progress WHERE user_id = ? AND post_id = ?",
          me.id, post.id,
        )
      : Promise.resolve(undefined),
    bookmarkedIds(me?.id, [post.id]),
  ]);
  const { prev, next } = neighbours;
  const total = post.comment_count;
  // Drawing a mute control means knowing whether it is already on. Only asked
  // for a signed-in reader who is not the author — nobody mutes themselves.
  const canFilter = !!me && me.id !== post.author_id;
  const [mutedAuthor, mutedSeries] = await Promise.all([
    canFilter ? isMuted(me.id, "author", post.author_id) : Promise.resolve(false),
    canFilter && post.series_id
      ? isMuted(me.id, "series", post.series_id)
      : Promise.resolve(false),
  ]);
  const mutedTags = canFilter
    ? await Promise.all(tags.map((t) => isMuted(me.id, "tag", t)))
    : [];
  // Flattened before it crosses into the client: `finished` is SQLite's 0 or 1,
  // and the row itself carries columns the offer has no business knowing.
  const readingProgress = progress
    ? { depth: progress.depth, finished: !!progress.finished }
    : null;

  return (
    <div className="story-page">
      {/* Outside the bar on purpose: the bar's backdrop-filter would become the
          containing block for anything fixed inside it and clip the rule to the
          height of the header. */}
      <div className="reading-progress" aria-hidden="true" />
      <div className="chrome hstack app-topbar">
        <Brand back />
        <div className="hstack" style={{ marginLeft: "auto" }}>
          <Link href="/search" className="ghost">Search</Link>
          {chapters.length > 1 && <ChaptersMenu chapters={chapters} currentId={post.id} />}
          {me?.id === post.author_id && (
            <Link href={`/s/${post.id}/settings`} className="ghost">
              Post settings
            </Link>
          )}
          <ReaderControls />
        </div>
      </div>

      <div className="story-layout" id="main">
        <ReaderMeasure>
          <article className="plate story-article" id={ARTICLE_ID}>
            {post.series_title && (
              <div className="eyebrow story-series">
                {post.part_no ? `Chapter ${post.part_no}` : "Part"}
                {post.series_count ? ` of ${post.series_count}` : ""} ·{" "}
                {/* The work itself, where the chapter list and the follow
                    control are. Without this the series page is reachable only
                    from its author's profile. */}
                {post.series_id ? (
                  <Link href={`/series/${post.series_id}`}>{post.series_title}</Link>
                ) : (
                  post.series_title
                )}
              </div>
            )}
            {/* §4.4: above the title, in a plate with an --ember eyebrow. The
                reader's "blur" preference veils the prose below and never
                this — a warning nobody can read is not one. */}
            <ContentWarning warning={post.content_warning} />
            <h1 className="story-title">{post.title}</h1>
            {/* §1.6's mirrored rule: the short centred one that goes under a
                centred title, where a fade anchored at one end reads crooked. */}
            <hr className="rule-center" aria-hidden="true" />
            <div className="story-byline">
              <div className="avatar" />
              <div>
                <Link href={`/u/${post.handle}`}>{post.handle}</Link>
                {post.published_at
                  ? ` · published ${absoluteDate(post.published_at)}`
                  : " · unpublished draft"}
                {` · ${commaNumber(post.word_count)} words · ${readingMinutes(post.word_count)} min`}
              </div>
            </div>

            {/* Renders nothing but the tracker unless the reader has been here
                before and stopped part way. The offer belongs above the prose,
                where it is passed on the way in rather than come upon. */}
            {tracked && (
              <ReadingBeacon
                postId={post.id}
                wordCount={post.word_count}
                articleId={ARTICLE_ID}
                progress={readingProgress}
              />
            )}

            {post.note && <AuthorNote note={post.note} />}

            <ReaderSurface>
              <WarningVeil warned={!!post.content_warning}>
                <Prose source={post.body} />
              </WarningVeil>
            </ReaderSurface>

            {(prev || next) && (
              <div className="story-section story-nav">
                {prev ? (
                  <Link href={`/s/${prev.id}`} className="ghost">
                    ← Chapter {prev.part_no} · {prev.title}
                  </Link>
                ) : (
                  <span />
                )}
                {next ? (
                  <Link href={`/s/${next.id}`} className="ghost">
                    Chapter {next.part_no} · {next.title} →
                  </Link>
                ) : (
                  <span />
                )}
              </div>
            )}

            {/* §4.4's footer action row: the reactions and the one control that
                keeps the piece, on the same line, at the point where a reader
                has just finished and is most inclined to act. It wraps rather
                than compresses — the reactions carry three labels, and a narrow
                screen should drop the bookmark to its own line intact. */}
            <div className="story-section hstack" style={{ flexWrap: "wrap" }}>
              <Reactions
                postId={post.id}
                counts={counts}
                mine={mine}
                path={`/s/${post.id}`}
                signedIn={!!me}
              />
              {/* Nothing to draw for a signed-out reader: a dead control teaches
                  less than the sign-in the reactions already point at. */}
              {me && (
                <div className="hstack" style={{ marginLeft: "auto" }}>
                  <BookmarkButton postId={post.id} bookmarked={saved.has(post.id)} />
                </div>
              )}
            </div>

            {/* §2.5's controls, where a reader meets the thing they want less
                of. Everything here is one tap and reversible from /account,
                except the report, which asks first. */}
            {canFilter && (
              <div className="safety-row">
                <MuteButton
                  kind="author"
                  value={post.author_id}
                  label={post.handle}
                  muted={mutedAuthor}
                  path={`/s/${post.id}`}
                />
                {post.series_id && (
                  <MuteButton
                    kind="series"
                    value={post.series_id}
                    label="this series"
                    muted={mutedSeries}
                    path={`/s/${post.id}`}
                  />
                )}
                {tags.map((t, i) => (
                  <MuteButton
                    key={t}
                    kind="tag"
                    value={t}
                    label={`#${t}`}
                    muted={mutedTags[i] ?? false}
                    path={`/s/${post.id}`}
                  />
                ))}
                <ReportButton targetType="post" targetId={post.id} what="this piece" signedIn />
              </div>
            )}

            {tags.length > 0 && (
              <div className="story-tags">
                {post.genre && (
                  <Link href={`/?genre=${encodeURIComponent(post.genre)}`} className="chip">
                    {post.genre}
                  </Link>
                )}
                {tags.map((t) => (
                  <Link key={t} href={`/?tag=${encodeURIComponent(t)}`} className="chip">
                    {t}
                  </Link>
                ))}
              </div>
            )}

            <div className="story-section">
              {!post.comments_enabled ? (
                <div className="col" style={{ gap: "0.375rem" }}>
                  <div className="empty-state">The author has comments closed on this piece.</div>
                  <div className="meta">You can still react, or reply on their profile.</div>
                  <div className="hstack">
                    <Link href={`/u/${post.handle}`} className="ghost">
                      Visit profile
                    </Link>
                  </div>
                </div>
              ) : (
                <>
                  <div className="eyebrow" style={{ marginBottom: "1rem" }}>
                    {total === 0 ? "No comments yet" : plural(total, "comment")}
                  </div>
                  <div style={{ paddingBottom: "1.25rem", borderBottom: "1px solid var(--rule)" }}>
                    <CommentForm
                      postId={post.id}
                      signedIn={!!me}
                      placeholder={total === 0 ? "Write the first reply…" : "Write a reply…"}
                    />
                  </div>
                  {roots.length > 0 && (
                    <div style={{ paddingTop: "1.25rem" }}>
                      <CommentThread
                        nodes={roots.slice(0, 2)}
                        postId={post.id}
                        meId={me?.id ?? null}
                        signedIn={!!me}
                        now={ref}
                        authorId={post.author_id}
                      />
                      {roots.length > 2 && (
                        <Link
                          href={`/s/${post.id}/comments`}
                          className="ghost"
                          style={{ marginTop: "1rem" }}
                        >
                          See the whole thread →
                        </Link>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </article>
        </ReaderMeasure>
      </div>
    </div>
  );
}
