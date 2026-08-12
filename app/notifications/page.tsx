import Link from "next/link";
import { redirect } from "next/navigation";
import { Brand } from "@/components/brand";
import { markNotificationsRead } from "@/app/actions";
import { currentUser } from "@/lib/auth";
import { now } from "@/lib/db";
import { absoluteDate, relativeTime } from "@/lib/format";
import { notificationsFor, type NotificationRow } from "@/lib/notifications";

/**
 * §2.4's page: a hairline list, grouped by day, newest first.
 *
 * Opening it is the acknowledgement — the rows are fetched, the inbox is marked
 * read, and the list renders with this visit's unread items still marked so the
 * reader can see what was new without being asked to dismiss anything. There is
 * no per-item control, no "mark all read" button to press after the fact, and
 * nothing to clear.
 *
 * What is not here is the other half of the design. There is no row for a
 * reaction, none for a new follower, and none for a count crossing a round
 * number, because `lib/notifications.ts` has no kind that could carry one.
 */

export const metadata = { title: "Notifications" };

const DAY = 24 * 60 * 60 * 1000;

/** UTC days, so the grouping is the same number on the server that renders it
    and in the test that pins the clock. */
const dayOf = (ts: number) => Math.floor(ts / DAY);

function dayLabel(ts: number, ref: number): string {
  const days = dayOf(ref) - dayOf(ts);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return absoluteDate(ts);
}

export default async function NotificationsPage() {
  const me = await currentUser();
  if (!me) redirect("/login");

  const rows = await notificationsFor(me.id);
  // After the read, so this visit can still show what had not been seen.
  await markNotificationsRead();
  const ref = now();

  const days: { key: number; label: string; items: NotificationRow[] }[] = [];
  for (const row of rows) {
    const key = dayOf(row.created_at);
    const last = days[days.length - 1];
    if (last?.key === key) last.items.push(row);
    else days.push({ key, label: dayLabel(row.created_at, ref), items: [row] });
  }

  return (
    <main className="account-page">
      <header className="search-header">
        <Brand />
        <nav className="page-links" aria-label="Primary">
          <Link href="/">Feed</Link>
          <Link href="/library">Library</Link>
          <Link href="/write">Write</Link>
        </nav>
      </header>

      <section className="account-content" id="main">
        <span className="eyebrow">Notifications</span>
        <h1 className="serif">Who has been in touch.</h1>
        <p className="dim">
          Replies, mentions, and new work from the writers and series you follow. Reactions
          and new followers are not listed here — they are a gift, not a summons.
        </p>

        {days.length === 0 ? (
          <p className="empty-state">
            Nothing yet. When somebody answers you, names you in a reply, or publishes a piece
            you have been following, it will be here.
          </p>
        ) : (
          days.map((day) => (
            <section key={day.key} className="account-section">
              {/* A heading rather than a label: the days are how this page is
                  navigated with a screen reader, and there is nothing else on
                  it to navigate by. */}
              <h2 className="eyebrow notification-day">{day.label}</h2>
              <ul className="notification-list">
                {day.items.map((item) => {
                  const quote = quoted(item);
                  return (
                    <li key={item.id}>
                      <article
                        className={`row notification-row${item.read_at == null ? " notification-new" : ""}`}
                      >
                        <p className="notification-text">
                          <Line row={item} />
                        </p>
                        {quote && <p className="notification-quote">{quote}</p>}
                        <span className="meta">{relativeTime(item.created_at, ref)}</span>
                      </article>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </section>
    </main>
  );
}

/** The remark itself, when the notification is about one. Trimmed to a line so
    the page stays a list of what happened rather than a second copy of the
    thread it happened in. */
function quoted(row: NotificationRow): string | null {
  if (!row.comment_body) return null;
  const flat = row.comment_body.replace(/\s+/g, " ").trim();
  return flat.length > 160 ? `${flat.slice(0, 160).replace(/\s+\S*$/, "")}…` : flat;
}

function Actor({ handle }: { handle: string | null }) {
  if (!handle) return <>Someone</>;
  return <Link href={`/u/${handle}`}>{handle}</Link>;
}

/**
 * One line, in the plainest phrasing each kind allows.
 *
 * Every kind names a piece or a person; nothing here is a number, and nothing
 * is written in the second person about how well anything is doing.
 */
function Line({ row }: { row: NotificationRow }) {
  const thread = row.post_id ? (
    <Link href={`/s/${row.post_id}/comments`}>{row.post_title}</Link>
  ) : null;
  const piece = row.post_id ? <Link href={`/s/${row.post_id}`}>{row.post_title}</Link> : null;

  switch (row.kind) {
    case "comment":
      return (
        <>
          <Actor handle={row.actor_handle} /> commented on {thread}
        </>
      );
    case "reply":
      return (
        <>
          <Actor handle={row.actor_handle} /> replied to you on {thread}
        </>
      );
    case "mention":
      return (
        <>
          <Actor handle={row.actor_handle} /> mentioned you on {thread}
        </>
      );
    case "publish":
      return (
        <>
          <Actor handle={row.actor_handle} /> published {piece}
        </>
      );
    case "series_part":
      return (
        <>
          <Actor handle={row.actor_handle} /> added a new part: {piece}
        </>
      );
    case "scheduled":
      return <>Your scheduled piece {piece} is published.</>;
    case "moderation":
      return piece ? (
        <>A moderator acted on a report about {piece}.</>
      ) : (
        <>A moderator acted on a report about your account.</>
      );
    default:
      return null;
  }
}
