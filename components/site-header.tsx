import Link from "next/link";
import type { ReactNode } from "react";
import { currentUser } from "@/lib/auth";
import { signOut } from "@/app/actions";
import { Brand } from "@/components/brand";
import { NotificationCount } from "@/components/notification-count";
import { SiteSettingsButton } from "@/components/site-settings";

export type Section = "read" | "explore" | "library" | "notifications" | "search" | "profile" | "studio" | "account" | "none";

/**
 * The masthead every reading-side page hangs under. It used to be written out
 * per page — five slightly different headers with five different sets of links
 * — which meant a reader's way home depended on which page they were standing
 * on. Now there is one, with the page's own controls passed in as children.
 *
 * Three destinations sit in the bar, the reader's own things sit in one menu,
 * and below 760px the menu takes the destinations too. It is a `<details>`, so
 * it works before any script arrives.
 */
export async function SiteHeader({
  current = "none",
  back = false,
  children,
}: {
  current?: Section;
  back?: boolean;
  children?: ReactNode;
}) {
  const me = await currentUser();
  const at = (s: Section) => (current === s ? "page" : undefined);

  const primary = (
    <>
      <Link href="/" aria-current={at("read")}>Read</Link>
      <Link href="/explore" aria-current={at("explore")}>Explore</Link>
      {me && <Link href="/library" aria-current={at("library")}>Library</Link>}
    </>
  );

  return (
    <header className="masthead">
      <div className="masthead-bar">
        <Brand back={back} />
        <nav className="masthead-nav" aria-label="Primary">
          {primary}
          {me && <NotificationCount userId={me.id} label="Inbox" />}
        </nav>
        <div className="masthead-tools">
          {children}
          <Link href="/search" className="masthead-icon" aria-label="Search" aria-current={at("search")}>
            <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
              <circle cx="8.5" cy="8.5" r="5.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M13 13l4.5 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />
            </svg>
          </Link>
          {me ? (
            <Link href="/write" className="primary-link masthead-write">Write</Link>
          ) : (
            <Link href="/login" className="primary-link masthead-write">Sign in</Link>
          )}
          <details className="masthead-menu">
            <summary>
              <span className="masthead-menu-label">{me ? `@${me.handle}` : "Menu"}</span>
              <span className="masthead-menu-short">Menu</span>
            </summary>
            <div className="masthead-panel">
              <div className="masthead-panel-primary">
                {primary}
                <Link href="/search" aria-current={at("search")}>Search</Link>
                {me && <NotificationCount userId={me.id} />}
              </div>
              {me ? (
                <>
                  <Link href={`/u/${me.handle}`}>Your profile</Link>
                  <Link href="/write">Text editor</Link>
                  <Link href="/studio">Studio</Link>
                  <Link href="/account">Account</Link>
                  <SiteSettingsButton label="Appearance" />
                  <form action={signOut}>
                    <button>Sign out <span>@{me.handle}</span></button>
                  </form>
                </>
              ) : (
                <>
                  <Link href="/login?mode=signup">Create an account</Link>
                  <SiteSettingsButton label="Appearance" />
                </>
              )}
            </div>
          </details>
        </div>
      </div>
    </header>
  );
}
