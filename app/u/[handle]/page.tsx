import Link from "next/link";
import { notFound } from "next/navigation";
import { currentUser, isFollowing, userByHandle } from "@/lib/auth";
import { all, now } from "@/lib/db";
import { authorStats, bookmarkedIds, postsByAuthor, tagsForMany } from "@/lib/posts";
import { REACTIONS, commaNumber, plural, relativeTime } from "@/lib/format";
import { PostEntry } from "@/components/post-entry";
import { FollowButton, PublishButton } from "@/components/profile-actions";
import { BlockButton, MuteButton, ReportButton } from "@/components/safety-controls";
import { Brand } from "@/components/brand";
import { blockedBetween, commentScope, isBlocking, isMuted, postScope } from "@/lib/visibility";
import { listsByOwner } from "@/lib/lists";
import { seriesByAuthor } from "@/lib/series";

/**
 * §2.2's profile tabs.
 *
 * The tab is a URL parameter and never client state, so a section of someone's
 * profile is a link you can send to a person, and a reload does not put the
 * reader back where they did not ask to be.
 *
 * `ownerOnly` decides two things at once, and it has to: the tab is not drawn
 * for anyone else, *and* the query behind it is not run for anyone else. A tab
 * hidden in the markup while the page still answers `?tab=drafts` is not a
 * private tab, it is a private tab with a URL.
 */
type TabId = "writing" | "series" | "lists" | "reactions" | "drafts" | "replies";

const TABS: { id: TabId; label: string; ownerOnly: boolean }[] = [
  { id: "writing", label: "Writing", ownerOnly: false },
  { id: "series", label: "Series", ownerOnly: false },
  { id: "lists", label: "Reading lists", ownerOnly: false },
  { id: "reactions", label: "Reactions given", ownerOnly: true },
  { id: "drafts", label: "Drafts", ownerOnly: true },
  { id: "replies", label: "Replies", ownerOnly: false },
];

/** The names these two tabs answered to before §2.2 renamed them. A profile
    link somebody saved should still land where they left it. */
const ALIASES: Record<string, TabId> = { published: "writing", activity: "replies" };

/** An unknown tab, or an owner-only tab asked for by a visitor, falls back to
    Writing rather than to a 404 — refusing loudly would confirm that the tab
    exists, and there is nothing to confirm. */
function resolveTab(asked: string | undefined, isMe: boolean): TabId {
  const wanted = ALIASES[asked ?? ""] ?? asked;
  const tab = TABS.find((t) => t.id === wanted && (isMe || !t.ownerOnly));
  return tab?.id ?? "writing";
}

/**
 * "Reactions given" is the reader's own page, and is shown to nobody else.
 *
 * The three reactions are Inscription's best existing idea precisely because
 * they are addressed to one author about one piece: §2.4 refuses even to notify
 * that author, on the grounds that a reaction is a gift rather than a ping.
 * Publishing the whole ledger would undo that in the other direction — it turns
 * a private gesture into a permanent, public statement of taste, and taste is
 * the thing people edit themselves for. It is also a reading trail by another
 * name, and `AGENTS.md` already holds that a reader's history belongs to that
 * reader alone; a list of everything you were moved by is the same disclosure
 * at slightly lower resolution.
 *
 * So the tab is kept for the one thing it is genuinely good for — finding again
 * the piece you said held you — and it is owner-only. That decision is enforced
 * by `ownerOnly` above, not by this comment.
 *
 * The shelf rule, not the feed rule: `readable` because a reader may well have
 * reacted to an unlisted piece they were given the URL for, and mutes are off
 * because muting a writer afterwards is a statement about a feed, not a request
 * to unsay what you already said about their work. Blocks stay on, as they do
 * everywhere.
 */
type ReactedRow = {
  post_id: string;
  title: string;
  handle: string;
  series_title: string | null;
  part_no: number | null;
  kinds: string | null;
  at: number;
};

async function reactionsGiven(readerId: string): Promise<ReactedRow[]> {
  const scope = postScope(readerId, { listing: "readable", mutes: false });
  // `reactions` carries no timestamp of its own — the primary key is the whole
  // row — so the ordering is the work's, newest first. Adding a column to a
  // table three surfaces already write to, only to sort one page, is not worth
  // the migration.
  return all<ReactedRow>(
    `SELECT p.id AS post_id, p.title, u.handle,
            s.title AS series_title, p.part_no,
            GROUP_CONCAT(r.kind) AS kinds,
            COALESCE(p.published_at, p.created_at) AS at
       FROM reactions r
       JOIN posts p ON p.id = r.post_id
       JOIN users u ON u.id = p.author_id
       LEFT JOIN series s ON s.id = p.series_id
      WHERE r.user_id = ? AND ${scope.sql}
      GROUP BY p.id
      ORDER BY at DESC
      LIMIT 100`,
    readerId,
    ...scope.params,
  );
}

/** In the order `REACTIONS` declares them, so two readers' rows read the same
    way, and anything unrecognised in the column is simply not drawn. */
function reactionLabels(kinds: string | null): string[] {
  const given = new Set((kinds ?? "").split(",").filter(Boolean));
  return REACTIONS.filter((r) => given.has(r.kind)).map((r) => r.label);
}

export default async function ProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ handle: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { handle } = await params;
  const { tab: rawTab } = await searchParams;
  const user = await userByHandle(handle);
  if (!user) notFound();

  const me = await currentUser();
  const viewerId = me?.id ?? null;
  const isMe = me?.id === user.id;
  const tab = resolveTab(rawTab, isMe);
  const ref = now();

  // Asked once, and read by every tab below rather than re-derived. A block
  // empties this profile in both directions: the lists that go through
  // `postScope` are emptied by the scope itself, and the two that come from
  // modules this page only calls are emptied here, so the guarantee does not
  // depend on what someone else's query remembered to do.
  const blocked = await blockedBetween(viewerId, user.id);

  const stats = await authorStats(user.id);
  const blocking = me && !isMe ? await isBlocking(me.id, user.id) : false;
  const muted = me && !isMe ? await isMuted(me.id, "author", user.id) : false;

  // Only the tab being shown is queried for. A profile draws one list; fetching
  // the other five to throw them away is five round trips per view.
  const wantsPosts = tab === "writing" || tab === "drafts";
  const posts = wantsPosts ? await postsByAuthor(user.id, isMe, viewerId) : [];
  const shown = posts.filter((p) =>
    tab === "drafts" ? p.visibility === "draft" : p.visibility !== "draft",
  );
  const tagMap = await tagsForMany(shown.map((p) => p.id));
  const saved = await bookmarkedIds(viewerId, shown.map((p) => p.id));

  // The owner needs their series list on every tab, not just the series one:
  // the publish control in the top bar offers them as the next chapter's home.
  const wantsSeries = !blocked && (isMe || tab === "series");
  const seriesList = wantsSeries ? await seriesByAuthor(user.id, viewerId) : [];
  const seriesOptions = seriesList.map((s) => ({
    id: s.id,
    title: s.title,
    next: s.part_count + 1,
  }));

  // Visibility is the module's job — a private list is nobody's business but
  // its owner's, and an unlisted one is reachable only by its URL — but the
  // block is applied here as well, because it is this page's promise.
  const lists = !blocked && tab === "lists" ? await listsByOwner(user.id, viewerId) : [];

  const reacted = isMe && me && tab === "reactions" ? await reactionsGiven(me.id) : [];

  const replies = tab === "replies" ? await repliesBy(user.id, viewerId) : [];

  const tabHref = (t: TabId) => `/u/${user.handle}${t === "writing" ? "" : `?tab=${t}`}`;

  return (
    <div className="profile-page">
      <div className="chrome hstack app-topbar">
        <Brand back />
        <div className="hstack" style={{ marginLeft: "auto" }}>
          <Link href="/search" className="ghost">Search</Link>
          {isMe && (
            <>
              <Link href="/write" className="ghost">
                Text editor
              </Link>
              <Link href="/account" className="ghost">
                Account
              </Link>
              <PublishButton series={seriesOptions} />
            </>
          )}
        </div>
      </div>

      <div className="profile-content" id="main">
        <div className="profile-hero">
          <div className="avatar" />
          <div style={{ minWidth: 0 }}>
            <div className="profile-handle">{user.handle}</div>
            {user.bio && <p className="profile-bio">{user.bio}</p>}
            <div className="meta">
              {commaNumber(stats.followers)} followers · {commaNumber(stats.words)} words ·{" "}
              {commaNumber(stats.pieces)} pieces
            </div>
          </div>
          {!isMe && (
            <div style={{ marginLeft: "auto" }}>
              <FollowButton
                followeeId={user.id}
                following={me ? await isFollowing(me.id, user.id) : false}
                path={`/u/${user.handle}`}
                signedIn={!!me}
              />
            </div>
          )}
        </div>

        {/* §2.5's three strengths, on the page where a reader decides about a
            person rather than about a piece. */}
        {!isMe && (
          <div className="safety-row">
            <MuteButton
              kind="author"
              value={user.id}
              label={user.handle}
              muted={muted}
              path={`/u/${user.handle}`}
              signedIn={!!me}
            />
            <BlockButton
              targetId={user.id}
              handle={user.handle}
              blocked={blocking}
              path={`/u/${user.handle}`}
              signedIn={!!me}
            />
            <ReportButton
              targetType="user"
              targetId={user.id}
              what={`@${user.handle}`}
              signedIn={!!me}
            />
          </div>
        )}

        {/* Said once, by the only person it concerns. The blocked party sees
            an ordinary profile with nothing on it. */}
        {blocking && (
          <div className="empty-state">
            You have blocked {user.handle}. Their writing is hidden from you, and yours from them.
          </div>
        )}

        <nav className="profile-tabs" aria-label={`${user.handle}'s profile`}>
          {TABS.filter((t) => isMe || !t.ownerOnly).map((t) => (
            <Link
              key={t.id}
              href={tabHref(t.id)}
              className={`ghost${tab === t.id ? " on" : ""}`}
              aria-current={tab === t.id ? "page" : undefined}
            >
              {t.label}
            </Link>
          ))}
        </nav>

        {wantsPosts &&
          (shown.length === 0 ? (
            <Empty>
              {tab === "drafts"
                ? "No drafts. Anything unfinished waits here, and only you can see it."
                : isMe
                  ? "Nothing published yet. What you publish appears here."
                  : "Nothing published yet."}
            </Empty>
          ) : (
            shown.map((p) => (
              <PostEntry
                key={p.id}
                post={p}
                tags={tagMap.get(p.id) ?? []}
                now={ref}
                bookmarked={me ? saved.has(p.id) : undefined}
              />
            ))
          ))}

        {tab === "series" &&
          (seriesList.length === 0 ? (
            <Empty>
              {isMe
                ? "No series yet. Publishing a piece as part one starts one."
                : "No series yet."}
            </Empty>
          ) : (
            seriesList.map((s) => (
              <div key={s.id} className="row series-row">
                <div className="serif">
                  <Link href={`/series/${s.id}`}>{s.title}</Link>
                </div>
                {/* Following a series is a commitment to the work, so the
                    control lives where the work describes itself rather than in
                    a row that only counts its chapters. */}
                <div className="meta" style={{ marginTop: "0.25rem" }}>
                  {plural(s.part_count, "chapter")}
                  {s.last_published_at ? ` · last ${relativeTime(s.last_published_at, ref)}` : ""}
                </div>
              </div>
            ))
          ))}

        {tab === "lists" &&
          (lists.length === 0 ? (
            <Empty>
              {isMe
                ? "No reading lists yet. A list gathers pieces by anyone, and stays private until you say otherwise."
                : `${user.handle} has no public reading lists.`}
            </Empty>
          ) : (
            lists.map((l) => (
              <div key={l.id} className="row list-row">
                <div className="serif">
                  <Link href={`/list/${l.id}`}>{l.title}</Link>
                  {/* Only the owner ever sees one of these, because only the
                      owner is ever shown a list that is not public. */}
                  {l.visibility !== "public" && (
                    <span className="draft-mark"> · {l.visibility}</span>
                  )}
                </div>
                {l.description && <p className="list-note">{l.description}</p>}
                <div className="meta" style={{ marginTop: "0.25rem" }}>
                  {plural(l.item_count, "piece")} · {relativeTime(l.updated_at, ref)}
                </div>
              </div>
            ))
          ))}

        {tab === "reactions" &&
          (reacted.length === 0 ? (
            <Empty>
              Nothing yet. Pieces you react to gather here, for you to find again. Only you can
              see this.
            </Empty>
          ) : (
            reacted.map((r) => (
              <div key={r.post_id} className="row reaction-row">
                <div className="serif">
                  <Link href={`/s/${r.post_id}`}>{r.title}</Link>
                </div>
                <div className="meta" style={{ marginTop: "0.25rem" }}>
                  {r.handle}
                  {r.series_title ? ` · ${r.series_title}` : ""}
                  {r.part_no ? ` · Chapter ${r.part_no}` : ""}
                  {" · "}
                  {reactionLabels(r.kinds).join(" · ")}
                </div>
              </div>
            ))
          ))}

        {tab === "replies" &&
          (replies.length === 0 ? (
            <Empty>No replies yet.</Empty>
          ) : (
            <div className="col">
              {replies.map((a) => (
                <div key={a.id} className="row reply-row">
                  <div className="meta">
                    on <Link href={`/s/${a.post_id}`}>{a.title}</Link> ·{" "}
                    {relativeTime(a.created_at, ref)}
                  </div>
                  <p>{a.body}</p>
                </div>
              ))}
            </div>
          ))}
      </div>
    </div>
  );
}

type ReplyRow = {
  id: string;
  title: string;
  post_id: string;
  body: string;
  created_at: number;
};

/**
 * The remarks this person has left, as this reader may see them.
 *
 * Two scopes, because the row names two things. `commentScope` covers the
 * remark's author, which is what empties the tab in both directions for a
 * blocked pair. `postScope` covers the piece it was left on, and it is the
 * public listing rule rather than the shelf one: a reply on an unlisted piece
 * would otherwise print that piece's title and its id on a page anybody can
 * open, which is exactly the URL that unlisted means to keep. Mutes are off —
 * a reader standing on a profile navigated here on purpose.
 */
async function repliesBy(authorId: string, viewerId: string | null): Promise<ReplyRow[]> {
  const comments = commentScope(viewerId, "c");
  const pieces = postScope(viewerId, { mutes: false });
  return all<ReplyRow>(
    `SELECT c.id, p.title, p.id AS post_id, c.body, c.created_at
       FROM comments c
       JOIN posts p ON p.id = c.post_id
      WHERE c.author_id = ? AND ${comments.sql} AND ${pieces.sql}
      ORDER BY c.created_at DESC
      LIMIT 25`,
    authorId,
    ...comments.params,
    ...pieces.params,
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="empty-state">{children}</div>;
}
