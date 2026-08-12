import Link from "next/link";
import { Brand } from "@/components/brand";
import { currentUser } from "@/lib/auth";
import { now } from "@/lib/db";
import { newWriters, recentlyFinishedSeries, tagDirectory } from "@/lib/explore";
import { absoluteDate, plural } from "@/lib/format";

export const metadata = { title: "Explore" };

export default async function ExplorePage() {
  const me = await currentUser();
  const viewerId = me?.id ?? null;
  const at = now();

  const [tags, writers, finished] = await Promise.all([
    tagDirectory(viewerId),
    newWriters(viewerId),
    recentlyFinishedSeries(viewerId, at),
  ]);

  return (
    <main className="search-page">
      <header className="search-header">
        <Brand />
        <nav className="page-links" aria-label="Primary">
          <Link href="/">Feed</Link>
          <Link href="/search">Search</Link>
          <Link href="/write">Write</Link>
        </nav>
      </header>

      <section className="search-content" id="main">
        <span className="eyebrow">Explore</span>
        <h1 className="serif">Somewhere to start.</h1>
        <p>
          Nothing here is ranked for you. It is the shape of what people are writing — which
          is the other way to find something worth reading.
        </p>

        <hr className="rule-accent" />

        <h2 className="eyebrow">Forms and tags</h2>
        {tags.length === 0 ? (
          <p className="empty-state">No tags yet.</p>
        ) : (
          <nav className="hstack explore-tags" aria-label="Tags">
            {tags.map((t) => (
              <Link key={t.tag} href={`/t/${encodeURIComponent(t.tag)}`} className="chip tap">
                {t.tag}
                <span className="meta"> {t.n}</span>
              </Link>
            ))}
          </nav>
        )}

        <hr className="rule-accent" />

        <h2 className="eyebrow">New here</h2>
        {writers.length === 0 ? (
          <p className="empty-state">No new writers this week.</p>
        ) : (
          <ul className="explore-list">
            {writers.map((w) => (
              <li key={w.id}>
                <article className="row explore-row">
                  <h3 className="explore-row-title">
                    <Link href={`/u/${w.handle}`} prefetch>@{w.handle}</Link>
                  </h3>
                  {w.bio && <p className="search-hit-excerpt">{w.bio}</p>}
                  <div className="meta">{plural(w.pieces, "piece")}</div>
                </article>
              </li>
            ))}
          </ul>
        )}

        <hr className="rule-accent" />

        <h2 className="eyebrow">Series that have come to rest</h2>
        <p className="meta">
          Nobody marks a serial finished, so these are simply the ones whose last part
          arrived a while ago — a good sign there is a whole thing here to read.
        </p>
        {finished.length === 0 ? (
          <p className="empty-state">Nothing has settled yet.</p>
        ) : (
          <ul className="explore-list">
            {finished.map((s) => (
              <li key={s.id}>
                <article className="row explore-row">
                  <h3 className="explore-row-title">
                    <Link href={`/series/${s.id}`} prefetch>{s.title}</Link>
                  </h3>
                  {s.description && <p className="search-hit-excerpt">{s.description}</p>}
                  <div className="meta hstack">
                    <Link href={`/u/${s.handle}`}>@{s.handle}</Link>
                    <span>{plural(s.parts, "part")}</span>
                    <span>last {absoluteDate(s.last_part_at)}</span>
                  </div>
                </article>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
