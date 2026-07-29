import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { AuthForm } from "./form";
import { Brand } from "@/components/brand";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string }>;
}) {
  if (await currentUser()) redirect("/");
  const { mode } = await searchParams;
  const signup = mode === "signup";

  return (
    <div className="auth-shell">
      <div className="auth-story">
        <Brand />
        <div>
          <span className="eyebrow">Write in private. Publish with purpose.</span>
          <h1>A place for words that need more room.</h1>
          <p>Draft without distraction, share when it feels ready, and meet readers who still read closely.</p>
        </div>
        <small>Stories, essays, journals, serials, and everything between.</small>
      </div>
      <div className="auth-panel">
        <div style={{ width: "100%", maxWidth: 360 }}>
        <div className="auth-mobile-brand"><Brand /></div>
        <div
          className="serif"
          style={{ fontSize: 30, fontWeight: 600, lineHeight: 1.25, margin: "0 0 7px" }}
        >
          {signup ? "Make your place" : "Welcome back"}
        </div>
        <p className="meta" style={{ margin: "0 0 24px", lineHeight: 1.6 }}>
          {signup
            ? "A handle and a password. Nothing else is required, and nothing is shared."
            : "Sign in to write, publish, and reply."}
        </p>
        <AuthForm signup={signup} />
        </div>
      </div>
    </div>
  );
}
