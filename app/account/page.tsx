import Link from "next/link";
import { redirect } from "next/navigation";
import { Brand } from "@/components/brand";
import { BlockButton, MuteButton } from "@/components/safety-controls";
import { activeSessions, currentUser } from "@/lib/auth";
import { now, one } from "@/lib/db";
import { relativeTime } from "@/lib/format";
import { blockedUsers, mutedByReader, type MuteKind } from "@/lib/visibility";
import { readerTaste } from "@/lib/candidates";
import { historyCount } from "@/lib/library";
import { DEFAULT_RANK_CONFIG, trust } from "@/lib/rank";
import { signOutEverywhere } from "@/app/actions";
import { ClearHistory } from "@/app/library/history/clear-history";
import { PasswordForm } from "./password-form";
import { RecoveryCodeForm } from "./recovery-code-form";

export default async function AccountPage() {
  const me = await currentUser();
  if (!me) redirect("/login");
  const ref = now();
  const [projectCount, postCount, recovery, blocked, mutes, sessions, taste, records] =
    await Promise.all([
      one<{ n: number }>("SELECT COUNT(*) AS n FROM projects WHERE owner_id = ?", me.id),
      one<{ n: number }>("SELECT COUNT(*) AS n FROM posts WHERE author_id = ?", me.id),
      one<{ created_at: number }>(
        "SELECT created_at FROM account_recovery WHERE user_id = ?",
        me.id,
      ),
      blockedUsers(me.id),
      mutedByReader(me.id),
      activeSessions(me.id),
      // §3.7: the profile, shown back to the person it was built from.
      readerTaste(me.id),
      historyCount(me.id),
    ]);
  // §3.5's `trust`, as a sentence rather than a number: how much of this feed
  // the profile is currently deciding, and how much is still the cold blend of
  // recent work other people finish.
  const weight = Math.round(trust(taste.signalMass, DEFAULT_RANK_CONFIG) * 100);
  return (
    <main className="account-page">
      <header className="search-header"><Brand /><nav className="page-links" aria-label="Primary"><Link href="/">Feed</Link><Link href="/write">Write</Link><Link href="/library">Library</Link><Link href={`/u/${me.handle}`}>Profile</Link></nav></header>
      <section className="account-content" id="main">
        <span className="eyebrow">Your account</span>
        <h1 className="serif">A home for your writing.</h1>
        <p className="dim">Profile, desk, and security—kept together.</p>
        <div className="account-grid">
          <section className="account-section"><span className="label">Profile</span><div className="account-handle serif">@{me.handle}</div><p className="dim">{me.bio || "No bio yet."}</p><div className="meta">Joined {new Date(me.created_at).toLocaleDateString(undefined, { month: "long", year: "numeric" })}</div></section>
          <section className="account-section"><span className="label">Your desk</span><div className="account-stat"><strong>{projectCount?.n ?? 0}</strong> project{projectCount?.n === 1 ? "" : "s"}</div><div className="account-stat"><strong>{postCount?.n ?? 0}</strong> published piece{postCount?.n === 1 ? "" : "s"}</div><div className="hstack" style={{ marginTop: "0.75rem" }}><Link href="/write" className="ghost">Open editor</Link><Link href={`/u/${me.handle}`} className="ghost">View profile</Link></div></section>
        </div>
        <section className="account-section security-section"><span className="label">Change password</span><p className="dim">Use a new, unique password to keep this account safe.</p><PasswordForm /></section>
        <section className="account-section security-section"><span className="label">Account recovery</span>{recovery && <div className="meta" style={{ marginBottom: "0.5rem" }}>A recovery code is active.</div>}<RecoveryCodeForm /></section>

        {/* §2.5. Sessions expire 90 days after they were last used; this is the
            control for the ones you cannot reach to sign out of yourself. It
            signs this browser out too, which is what "everywhere" means. */}
        <section className="account-section security-section">
          <span className="label">Signed-in devices</span>
          <ul className="safety-list">
            {sessions.map((s) => (
              <li key={s.id}>
                <div className="row safety-list-row">
                  <span>{s.user_agent || "An unnamed browser"}</span>
                  <span className="meta">
                    last used {relativeTime(s.last_seen_at ?? s.created_at, ref)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <form action={signOutEverywhere} style={{ marginTop: "0.75rem" }}>
            <button className="ghost danger">Sign out everywhere</button>
          </form>
        </section>

        {/* The only link to the queue anywhere on the site. It is drawn for the
            people who have the rights and for nobody else — the route itself
            404s for everyone else, so this is convenience, not the gate. */}
        {!!me.is_moderator && (
          <section className="account-section security-section">
            <span className="label">Moderation</span>
            <p className="dim">Reports waiting to be read.</p>
            <div className="hstack">
              <Link href="/studio/moderation" className="ghost">
                Open the queue
              </Link>
            </div>
          </section>
        )}

        {/* §3.7's accountability, in the other direction: the feed says why it
            showed a piece on the row itself, and this says what it thinks it
            knows. Nothing here is a score to improve — there are no numbers,
            only the order, because the order is the whole of what ranking
            uses. */}
        <section className="account-section security-section">
          <span className="label">What your feed has learned</span>
          <p className="dim">
            Built from what you read, finish, save and reply to. Weight halves every three
            weeks, so this follows you rather than remembering you.
          </p>
          {taste.tags.length === 0 && taste.authors.length === 0 ? (
            <div className="empty-state">
              Nothing yet. Read a few pieces and this fills itself in.
            </div>
          ) : (
            <div className="taste-grid">
              {taste.tags.length > 0 && (
                <div>
                  <span className="eyebrow">Tags</span>
                  <ul className="taste-list">
                    {taste.tags.map((t) => (
                      <li key={t.key}>
                        <Link href={`/?view=latest&tag=${encodeURIComponent(t.key)}`}>
                          #{t.key}
                        </Link>
                        <span className="taste-fill" aria-hidden="true">
                          <span style={{ width: `${Math.round(t.score * 100)}%` }} />
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {taste.authors.length > 0 && (
                <div>
                  <span className="eyebrow">Writers</span>
                  <ul className="taste-list">
                    {taste.authors.map((a) => (
                      <li key={a.id}>
                        <Link href={`/u/${a.handle}`}>{a.handle}</Link>
                        <span className="taste-fill" aria-hidden="true">
                          <span style={{ width: `${Math.round(a.score * 100)}%` }} />
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
          <p className="meta" style={{ marginTop: "0.75rem" }}>
            {weight === 0
              ? "Your feed is still the cold start: recent work that other people finish."
              : weight >= 100
                ? "Your For you feed is ranked entirely on this profile."
                : `About ${weight}% of your For you feed is ranked on this; the rest is recent work that other people finish.`}
          </p>
          <div className="hstack" style={{ marginTop: "0.75rem" }}>
            <ClearHistory count={records} />
          </div>
        </section>

        <section className="account-section security-section">
          <span className="label">Blocked</span>
          {blocked.length === 0 ? (
            <div className="empty-state">You haven&rsquo;t blocked anyone.</div>
          ) : (
            <ul className="safety-list">
              {blocked.map((b) => (
                <li key={b.id}>
                  <div className="row safety-list-row">
                    <Link href={`/u/${b.handle}`}>{b.handle}</Link>
                    <BlockButton
                      targetId={b.id}
                      handle={b.handle}
                      blocked
                      path="/account"
                      signedIn
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="account-section security-section">
          <span className="label">Muted</span>
          <p className="dim">
            Muted work stays out of your feed and your search results. Its own page still opens.
          </p>
          {mutes.length === 0 ? (
            <div className="empty-state">Nothing muted.</div>
          ) : (
            <ul className="safety-list">
              {mutes.map((m) => (
                <li key={`${m.kind}:${m.value}`}>
                  <div className="row safety-list-row">
                    <span>
                      <span className="eyebrow">{m.kind}</span> {m.kind === "tag" ? `#${m.label}` : m.label}
                    </span>
                    <MuteButton
                      kind={m.kind as MuteKind}
                      value={m.value}
                      muted
                      path="/account"
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </section>
    </main>
  );
}
