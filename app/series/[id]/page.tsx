import Link from "next/link";
import { notFound } from "next/navigation";
import { Brand } from "@/components/brand";
import { MuteButton } from "@/components/safety-controls";
import { currentUser } from "@/lib/auth";
import { now } from "@/lib/db";
import { absoluteDate, commaNumber, plural, readingMinutes, relativeTime } from "@/lib/format";
import { isFollowingSeries, seriesById, seriesParts } from "@/lib/series";
import { blockedBetween, isMuted } from "@/lib/visibility";
import { FollowSeriesButton } from "./follow-series";

/**
 * A series as a place rather than a label on a post (§2.3).
 *
 * The shell is /library's and /search's, down to the class names: the three
 * pages are one layout, and the comment on `.library-page` in globals.css asks
 * that a fourth take the same rules rather than restate them and drift.
 *
 * What is new here is the reader's own position in the work. Each part carries
 * whatever they left on it, which turns a table of contents into a place to
 * come back to — and it is drawn from `reading_progress`, so it exists for the
 * signed-in reader alone and says nothing about anybody else's reading.
 */
export default async function SeriesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const series = await seriesById(id);
  if (!series) notFound();

  const me = await currentUser();
  // §2.5, and the same 404 the post page gives: a series is one author's work,
  // so a block takes the whole of it off the surface, and the page a blocked
  // reader gets is indistinguishable from the page for a work that was taken
  // down. Neither party is told which of their blocks they walked into.
  if (await blockedBetween(me?.id, series.author_id)) notFound();

  const isAuthor = me?.id === series.author_id;
  const [parts, following, muted] = await Promise.all([
    seriesParts(series.id, me?.id ?? null),
    me && !isAuthor ? isFollowingSeries(me.id, series.id) : Promise.resolve(false),
    me && !isAuthor ? isMuted(me.id, "series", series.id) : Promise.resolve(false),
  ]);
  const ref = now();
  const path = `/series/${series.id}`;

  // Where the reader stopped, if they stopped anywhere. Only the part they left
  // unfinished is offered — a work they have finished needs no invitation, and
  // "start at the beginning" is what the list underneath already is.
  const resume = parts.find((p) => p.depth !== null && !p.finished);
  const words = parts.reduce((sum, p) => sum + p.word_count, 0);

  return (
    <main className="library-page">
      <header className="search-header">
        <Brand back />
        <nav className="page-links" aria-label="Primary">
          <Link href="/">Feed</Link>
          <Link href="/search">Search</Link>
          <Link href={`/u/${series.handle}`}>{series.handle}</Link>
        </nav>
      </header>

      <div className="library-content" id="main">
        <div className="collection-hero">
          <div className="collection-heading">
            <span className="eyebrow">Series</span>
            <h1 className="serif">{series.title}</h1>
            <div className="meta">
              <Link href={`/u/${series.handle}`}>@{series.handle}</Link>
              {` · ${plural(series.part_count, "chapter")}`}
              {words ? ` · ${commaNumber(words)} words · ${readingMinutes(words)} min` : ""}
              {series.last_published_at
                ? ` · last part ${relativeTime(series.last_published_at, ref)}`
                : ""}
            </div>
          </div>
          {/* An author following their own series would only be asking to be
              told about their own publications, so the control is theirs to
              read rather than to press. */}
          {!isAuthor && (
            <div className="collection-actions">
              {resume && (
                <Link href={`/s/${resume.id}`} className="ghost">
                  Continue chapter {resume.part_no ?? 1}
                </Link>
              )}
              <FollowSeriesButton
                seriesId={series.id}
                title={series.title}
                following={following}
                path={path}
                signedIn={!!me}
              />
            </div>
          )}
        </div>

        {series.description && <p className="collection-note">{series.description}</p>}

        {/* The soft control, where a reader decides about a work rather than a
            person: muting a series leaves it reachable at this address and takes
            it out of their feed. Blocking and reporting live on the profile, one
            link away, because they are about the writer. */}
        {me && !isAuthor && (
          <div className="safety-row">
            <MuteButton
              kind="series"
              value={series.id}
              label="this series"
              muted={muted}
              path={path}
            />
          </div>
        )}

        <section className="library-section">
          <h2 className="section-heading">
            <span>Chapters</span>
            <span className="rule-accent" />
          </h2>

          {parts.length === 0 ? (
            <p className="empty-state">
              {isAuthor
                ? "No parts published yet. A piece joins a series when you publish it into one."
                : "Nothing published in this series yet."}
            </p>
          ) : (
            <ol className="chapter-list">
              {parts.map((part, i) => {
                const percent = part.finished
                  ? 100
                  : part.depth
                    ? Math.round(part.depth * 100)
                    : null;
                const state = part.finished
                  ? "Finished"
                  : percent
                    ? `${percent}% in`
                    : `${readingMinutes(part.word_count)} min`;
                return (
                  <li key={part.id} className="row chapter-row">
                    <Link href={`/s/${part.id}`} prefetch className="chapter-link">
                      <span className="eyebrow">
                        {part.part_no ? `Chapter ${part.part_no}` : `Part ${i + 1}`}
                      </span>
                      <span className="serif library-title">{part.title}</span>
                      <span className="meta">
                        {[
                          state,
                          `${commaNumber(part.word_count)} words`,
                          part.published_at ? absoluteDate(part.published_at) : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      {percent !== null && (
                        <span className="library-fill" aria-hidden="true">
                          <span style={{ width: `${percent}%` }} />
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>
    </main>
  );
}
