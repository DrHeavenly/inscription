"use client";

import { useActionState, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deletePost, updatePostSettings } from "@/app/actions";

const VISIBILITY = [
  { id: "public", label: "Public" },
  { id: "unlisted", label: "Unlisted" },
  { id: "draft", label: "Draft" },
];

export function PostSettingsForm({
  postId,
  note,
  visibility,
  commentsEnabled,
}: {
  postId: string;
  note: string;
  visibility: string;
  commentsEnabled: boolean;
  handle: string;
}) {
  const [state, action, pending] = useActionState(updatePostSettings, {});
  const [comments, setComments] = useState(commentsEnabled);
  const [vis, setVis] = useState(visibility);
  const [confirming, setConfirming] = useState(false);
  const [deleting, startDelete] = useTransition();
  const router = useRouter();

  return (
    <>
      <form action={action} className="col" style={{ gap: 20 }}>
        <input type="hidden" name="postId" value={postId} />
        <input type="hidden" name="comments" value={comments ? "on" : "off"} />
        <input type="hidden" name="visibility" value={vis} />

        <div className="col" style={{ gap: 6 }}>
          <div className="label">Author&rsquo;s note</div>
          <textarea className="field" name="note" rows={4} defaultValue={note} />
        </div>

        <div className="row" style={{ gap: 10 }}>
          <div style={{ fontSize: 13, color: "var(--text-dim)" }}>Comments</div>
          <button
            type="button"
            className={`chip${comments ? " on" : ""}`}
            style={{ marginLeft: "auto" }}
            onClick={() => setComments(true)}
          >
            On
          </button>
          <button
            type="button"
            className={`chip${!comments ? " on" : ""}`}
            onClick={() => setComments(false)}
          >
            Off
          </button>
        </div>

        <div className="col" style={{ gap: 8 }}>
          <div className="label">Visibility</div>
          <div style={{ display: "flex", gap: 6 }}>
            {VISIBILITY.map((v) => (
              <button
                key={v.id}
                type="button"
                className={`chip${vis === v.id ? " on" : ""}`}
                onClick={() => setVis(v.id)}
              >
                {v.label}
              </button>
            ))}
          </div>
        </div>

        <div className="row" style={{ gap: 8 }}>
          <button className="ghost" disabled={pending}>
            {pending ? "Saving…" : "Save"}
          </button>
          <button type="button" className="ghost" onClick={() => router.push(`/s/${postId}`)}>
            Back to the piece
          </button>
          {state.error && <span className="meta">{state.error}</span>}
        </div>
      </form>

      <div style={{ marginTop: 40, paddingTop: 20, borderTop: "1px solid var(--border)" }}>
        {confirming ? (
          <div className="col" style={{ gap: 8 }}>
            <div style={{ fontSize: 14 }}>Delete this piece and every comment on it?</div>
            <div className="meta">This cannot be undone.</div>
            <div className="row" style={{ gap: 8, marginTop: 4 }}>
              <button className="ghost" onClick={() => setConfirming(false)}>
                Cancel
              </button>
              <button
                className="ghost danger"
                disabled={deleting}
                onClick={() => startDelete(() => deletePost(postId))}
              >
                {deleting ? "Deleting…" : "Delete permanently"}
              </button>
            </div>
          </div>
        ) : (
          <button className="ghost danger" onClick={() => setConfirming(true)}>
            Delete this piece
          </button>
        )}
      </div>
    </>
  );
}
