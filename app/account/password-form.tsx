"use client";

import { useActionState } from "react";
import { changePassword } from "@/app/actions";

export function PasswordForm() {
  const [state, action, pending] = useActionState(changePassword, {});
  return (
    <form action={action} className="col" style={{ gap: "1rem" }}>
      <div className="col" style={{ gap: "0.375rem" }}>
        <label className="label" htmlFor="currentPassword">Current password</label>
        <input id="currentPassword" name="currentPassword" type="password" className="field" autoComplete="current-password" required />
      </div>
      <div className="col" style={{ gap: "0.375rem" }}>
        <label className="label" htmlFor="newPassword">New password</label>
        <input id="newPassword" name="newPassword" type="password" className="field" autoComplete="new-password" minLength={8} required />
        <span className="meta">Use at least 8 characters.</span>
      </div>
      <div className="col" style={{ gap: "0.375rem" }}>
        <label className="label" htmlFor="confirmation">Confirm new password</label>
        <input id="confirmation" name="confirmation" type="password" className="field" autoComplete="new-password" minLength={8} required />
      </div>
      {state.error && <div role="alert" className="form-error">{state.error}</div>}
      {state.message && <div role="status" className="form-success">{state.message}</div>}
      <button className="primary" style={{ alignSelf: "flex-start" }} disabled={pending}>{pending ? "Changing…" : "Change password"}</button>
    </form>
  );
}
