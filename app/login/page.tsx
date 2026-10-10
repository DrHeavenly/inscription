import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { AuthForm } from "./form";
import { Brand } from "@/components/brand";
import { RecoveryForm } from "./recovery-form";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string }>;
}) {
  if (await currentUser()) redirect("/");
  const { mode } = await searchParams;
  const signup = mode === "signup";
  const recovery = mode === "recovery";

  return (
    <div className="auth-shell">
      <div className="auth-story">
        <Brand />
        <div>
          <span className="eyebrow">Write in private. Publish with purpose.</span>
          <h1>A place for words that need <em>more room.</em></h1>
          <p>Draft without distraction, share when it feels ready, and meet readers who still read closely.</p>
        </div>
        <small>Stories, essays, journals, serials, and everything between.</small>
      </div>
      <div className="auth-panel">
        <div id="main" style={{ width: "100%", maxWidth: "22.5rem" }}>
          <div className="auth-mobile-brand">
            <Brand />
          </div>
          {/* Below 900px the masthead beside this panel is display:none, so this
              is the only heading the page has on a phone. */}
          <h1 className="auth-title">
            {recovery ? "Recover your account" : signup ? "Make your place" : "Welcome back"}
          </h1>
          <p className="meta" style={{ margin: "0 0 1.5rem" }}>
            {recovery
              ? "Use the recovery code you created from your Account page. Resetting signs out any other sessions."
              : signup
                ? "A handle and a password. Nothing else is required, and nothing is shared."
                : "Sign in to write, publish, and reply."}
          </p>
          {recovery ? <RecoveryForm /> : <AuthForm signup={signup} />}
        </div>
      </div>
    </div>
  );
}
