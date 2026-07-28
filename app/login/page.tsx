import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { AuthForm } from "./form";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string }>;
}) {
  if (await currentUser()) redirect("/");
  const { mode } = await searchParams;
  const signup = mode === "signup";

  return (
    <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24 }}>
      <div style={{ width: "100%", maxWidth: 340 }}>
        <Link href="/" style={{ fontSize: 15, color: "var(--text)" }}>
          lede
        </Link>
        <div
          className="serif"
          style={{ font: "400 24px/1.3 Garamond, Georgia, serif", margin: "18px 0 6px" }}
        >
          {signup ? "Make a desk" : "Welcome back"}
        </div>
        <p className="meta" style={{ margin: "0 0 24px", lineHeight: 1.6 }}>
          {signup
            ? "A handle and a password. Nothing else is required, and nothing is shared."
            : "Sign in to write, publish, and reply."}
        </p>
        <AuthForm signup={signup} />
      </div>
    </div>
  );
}
