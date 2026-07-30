"use client";

import { useActionState } from "react";
import Link from "next/link";
import { signIn, signUp } from "@/app/actions";

export function AuthForm({ signup }: { signup: boolean }) {
  const [state, action, pending] = useActionState(signup ? signUp : signIn, {});

  return (
    <form action={action} className="col" style={{ gap: 16 }}>
      <div className="col" style={{ gap: 6 }}>
        <label className="label" htmlFor="handle">
          Handle
        </label>
        <input
          id="handle"
          name="handle"
          className="field"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          required
        />
      </div>

      <div className="col" style={{ gap: 6 }}>
        <label className="label" htmlFor="password">
          Password
        </label>
        <input
          id="password"
          name="password"
          type="password"
          className="field"
          autoComplete={signup ? "new-password" : "current-password"}
          required
        />
      </div>

      {signup && (
        <div className="col" style={{ gap: 6 }}>
          <label className="label" htmlFor="bio">
            Bio <span style={{ textTransform: "none", letterSpacing: 0 }}>(optional)</span>
          </label>
          <textarea id="bio" name="bio" className="field" rows={3} />
        </div>
      )}

      {state.error && (
        <div style={{ fontSize: 13, color: "var(--danger)" }} role="alert">
          {state.error}
        </div>
      )}

      <div className="row" style={{ gap: 8, justifyContent: "flex-end", paddingTop: 4 }}>
        {!signup && <Link href="/login?mode=recovery" className="ghost">Forgot password?</Link>}
        <Link href={signup ? "/login" : "/login?mode=signup"} className="ghost">
          {signup ? "I have an account" : "Make one"}
        </Link>
        <button className="primary" disabled={pending}>
          {pending ? "…" : signup ? "Create account" : "Sign in"}
        </button>
      </div>
    </form>
  );
}
