import Link from "next/link";
import { redirect } from "next/navigation";
import { Brand } from "@/components/brand";
import { currentUser } from "@/lib/auth";
import { PasswordForm } from "./password-form";

export default async function AccountPage() {
  const me = await currentUser();
  if (!me) redirect("/login");
  return (
    <main className="account-page">
      <header className="search-header"><Brand /></header>
      <section className="account-content">
        <span className="eyebrow">Account</span>
        <h1 className="serif">Password</h1>
        <p className="dim">Change the password for @{me.handle}.</p>
        <PasswordForm />
        <Link href={`/u/${me.handle}`} className="ghost">Back to profile</Link>
      </section>
    </main>
  );
}
