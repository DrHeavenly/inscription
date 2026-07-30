import { redirect } from "next/navigation";
import { Brand } from "@/components/brand";
import { currentUser } from "@/lib/auth";
import { one } from "@/lib/db";
import { PasswordForm } from "./password-form";
import { RecoveryCodeForm } from "./recovery-code-form";

export default async function AccountPage() {
  const me = await currentUser();
  if (!me) redirect("/login");
  const [projectCount, postCount, recovery] = await Promise.all([
    one<{ n: number }>("SELECT COUNT(*) AS n FROM projects WHERE owner_id = ?", me.id),
    one<{ n: number }>("SELECT COUNT(*) AS n FROM posts WHERE author_id = ?", me.id),
    one<{ created_at: number }>("SELECT created_at FROM account_recovery WHERE user_id = ?", me.id),
  ]);
  return (
    <main className="account-page">
      <header className="search-header"><Brand /><nav className="page-links" aria-label="Primary"><a href="/">Feed</a><a href="/write">Write</a><a href={`/u/${me.handle}`}>Profile</a></nav></header>
      <section className="account-content">
        <span className="eyebrow">Your account</span>
        <h1 className="serif">A home for your writing.</h1>
        <p className="dim">Profile, desk, and security—kept together.</p>
        <div className="account-grid">
          <section className="account-section"><span className="label">Profile</span><div className="account-handle serif">@{me.handle}</div><p className="dim">{me.bio || "No bio yet."}</p><div className="meta">Joined {new Date(me.created_at).toLocaleDateString(undefined, { month: "long", year: "numeric" })}</div></section>
          <section className="account-section"><span className="label">Your desk</span><div className="account-stat"><strong>{projectCount?.n ?? 0}</strong> project{projectCount?.n === 1 ? "" : "s"}</div><div className="account-stat"><strong>{postCount?.n ?? 0}</strong> published piece{postCount?.n === 1 ? "" : "s"}</div><div className="row" style={{ marginTop: 12 }}><a href="/write" className="ghost">Open editor</a><a href={`/u/${me.handle}`} className="ghost">View profile</a></div></section>
        </div>
        <section className="account-section security-section"><span className="label">Change password</span><p className="dim">Use a new, unique password to keep this account safe.</p><PasswordForm /></section>
        <section className="account-section security-section"><span className="label">Account recovery</span>{recovery && <div className="meta" style={{ marginBottom: 8 }}>A recovery code is active.</div>}<RecoveryCodeForm /></section>
      </section>
    </main>
  );
}
