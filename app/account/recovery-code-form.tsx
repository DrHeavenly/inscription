"use client";

import { useActionState } from "react";
import { createRecoveryCode } from "@/app/actions";

export function RecoveryCodeForm() {
  const [state, action, pending] = useActionState(createRecoveryCode, {});
  return (
    <form action={action} className="col" style={{ gap: 10 }}>
      <p className="meta" style={{ margin: 0, lineHeight: 1.6 }}>
        Create a one-time recovery code for the signed-out reset screen. Keep it in a password manager; we never show it again.
      </p>
      {state.recoveryCode && <output className="recovery-code">{state.recoveryCode}</output>}
      {state.message && <div role="status" className="form-success">{state.message}</div>}
      {state.error && <div role="alert" className="form-error">{state.error}</div>}
      <button className="ghost" style={{ alignSelf: "flex-start" }} disabled={pending}>
        {pending ? "Creating…" : state.recoveryCode ? "Replace recovery code" : "Create recovery code"}
      </button>
    </form>
  );
}
