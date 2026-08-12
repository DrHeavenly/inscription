"use client";

import { useActionState } from "react";
import Link from "next/link";
import { resetPassword } from "@/app/actions";

export function RecoveryForm() {
  const [state, action, pending] = useActionState(resetPassword, {});
  return (
    <form action={action} className="col" style={{ gap: "1rem" }}>
      <div className="col" style={{ gap: "0.375rem" }}><label className="label" htmlFor="recoveryHandle">Handle</label><input id="recoveryHandle" name="handle" className="field" autoCapitalize="none" autoComplete="username" required /></div>
      <div className="col" style={{ gap: "0.375rem" }}><label className="label" htmlFor="recoveryCode">Recovery code</label><input id="recoveryCode" name="recoveryCode" className="field" autoCapitalize="none" autoComplete="off" placeholder="abcd-1234-…" required /></div>
      <div className="col" style={{ gap: "0.375rem" }}><label className="label" htmlFor="recoveryPassword">New password</label><input id="recoveryPassword" name="newPassword" type="password" className="field" autoComplete="new-password" minLength={8} required /></div>
      <div className="col" style={{ gap: "0.375rem" }}><label className="label" htmlFor="recoveryConfirmation">Confirm new password</label><input id="recoveryConfirmation" name="confirmation" type="password" className="field" autoComplete="new-password" minLength={8} required /></div>
      {state.error && <div role="alert" className="form-error">{state.error}</div>}
      <div className="hstack" style={{ justifyContent: "space-between" }}><Link href="/login" className="ghost">Back to sign in</Link><button className="primary" disabled={pending}>{pending ? "Resetting…" : "Reset password"}</button></div>
    </form>
  );
}
