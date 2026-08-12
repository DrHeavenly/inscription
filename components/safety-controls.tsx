"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { submitReport, toggleBlock, toggleMute } from "@/app/actions";
import { REPORT_REASONS } from "@/lib/format";
import { useDialog } from "./dialog";

/**
 * §2.5's three controls, in the one file, because they are one decision with
 * three strengths: mute a subject, block a person, or ask someone else to look.
 *
 * Each is a quiet `.ghost` and none of them announces itself. A reader who has
 * blocked someone should not be reminded of it every time they pass; the
 * control says what tapping it does, and that is all.
 */

/**
 * The hard control. Confirmed before it fires, because it also drops any follow
 * between the two people and that is not something to do by mis-tap.
 */
export function BlockButton({
  targetId,
  handle,
  blocked,
  path,
  signedIn,
}: {
  targetId: string;
  handle: string;
  blocked: boolean;
  path: string;
  signedIn: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const router = useRouter();

  if (blocked) {
    return (
      <button className="ghost on" disabled={pending} onClick={() => start(() => toggleBlock(targetId, path))}>
        {pending ? "Unblocking…" : "Unblock"}
      </button>
    );
  }

  if (!confirming) {
    return (
      <button
        className="ghost"
        onClick={() => (signedIn ? setConfirming(true) : router.push("/login"))}
      >
        Block
      </button>
    );
  }

  return (
    <span className="hstack safety-confirm">
      <span className="meta">Hide {handle} from your feed, and them from yours?</span>
      <button className="ghost" onClick={() => setConfirming(false)}>
        Cancel
      </button>
      <button
        className="ghost danger"
        disabled={pending}
        onClick={() => start(() => toggleBlock(targetId, path))}
      >
        {pending ? "Blocking…" : "Block"}
      </button>
    </span>
  );
}

/** The soft control: a tag, an author or a series leaves this reader's lists
    and their ranking, and stays reachable at its own address. */
export function MuteButton({
  kind,
  value,
  label,
  muted,
  path,
  signedIn = true,
}: {
  kind: "tag" | "author" | "series";
  value: string;
  /** What the control names. Empty where the row beside it already says what
      is muted, as on /account, so the button reads simply "Unmute". */
  label?: string;
  muted: boolean;
  path: string;
  signedIn?: boolean;
}) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <button
      className={`ghost${muted ? " on" : ""}`}
      disabled={pending}
      onClick={() => {
        if (!signedIn) return router.push("/login");
        start(() => toggleMute(kind, value, path));
      }}
    >
      {`${muted ? "Unmute" : "Mute"}${label ? ` ${label}` : ""}`}
    </button>
  );
}

/**
 * Reporting. The panel is a real dialog — `useDialog` gives it Escape, the
 * focus trap and the focus restore — and it is portalled to `<body>` per
 * `AGENTS.md`, since it is often opened from inside a backdrop-filtered bar
 * that would otherwise clip it.
 *
 * Nothing here tells the reader what happens next beyond "a moderator will look
 * at it", because nothing else is true: the reported party is not notified
 * until a moderator acts.
 */
export function ReportButton({
  targetType,
  targetId,
  what,
  signedIn,
}: {
  targetType: "post" | "comment" | "user";
  targetId: string;
  /** What the reader is reporting, in their own words: "this piece", "@ivy". */
  what: string;
  signedIn: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [state, action, pending] = useActionState(submitReport, {});
  const [reason, setReason] = useState<string>(REPORT_REASONS[0].id);
  const panelRef = useDialog<HTMLFormElement>(open, () => setOpen(false));
  const router = useRouter();

  useEffect(() => setMounted(true), []);

  const trigger = (
    <button
      className="ghost"
      onClick={() => (signedIn ? setOpen(true) : router.push("/login"))}
    >
      Report
    </button>
  );

  // The panel is mounted only while it is open, unlike the publish modal: a
  // thread draws one of these per remark, and forty hidden dialogs in the
  // document is forty forms nobody asked for.
  if (!mounted || !open) return trigger;

  return (
    <>
      {trigger}
      {createPortal(
        <div
          className="chrome fly"
          onClick={() => setOpen(false)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 50,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 24,
          }}
        >
          <form
            ref={panelRef}
            action={action}
            onClick={(e) => e.stopPropagation()}
            className="glass fly col"
            role="dialog"
            aria-modal="true"
            aria-label={`Report ${what}`}
            style={{ width: "100%", maxWidth: 420, padding: 20, gap: 16 }}
          >
            <div>
              <div className="label">Report {what}</div>
              <div className="meta" style={{ marginTop: 2 }}>
                A moderator reads this. The person you are reporting is not told.
              </div>
            </div>

            <input type="hidden" name="targetType" value={targetType} />
            <input type="hidden" name="targetId" value={targetId} />
            <input type="hidden" name="reason" value={reason} />

            <div className="col" style={{ gap: 8 }}>
              <div className="label">Reason</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {REPORT_REASONS.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    className={`chip${reason === r.id ? " on" : ""}`}
                    onClick={() => setReason(r.id)}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>

            <label className="col" style={{ gap: 6 }}>
              <span className="label">Anything else</span>
              <textarea
                name="detail"
                className="field"
                rows={3}
                placeholder="Optional. What should a moderator know?"
              />
            </label>

            {state.error && (
              <div className="form-error" role="alert">
                {state.error}
              </div>
            )}
            {state.message && <div className="meta">{state.message}</div>}

            <div className="hstack" style={{ gap: 8, justifyContent: "flex-end" }}>
              <button type="button" className="ghost" onClick={() => setOpen(false)}>
                {state.message ? "Close" : "Cancel"}
              </button>
              <button className="primary" disabled={pending}>
                {pending ? "Sending…" : "Send report"}
              </button>
            </div>
          </form>
        </div>,
        document.body,
      )}
    </>
  );
}
