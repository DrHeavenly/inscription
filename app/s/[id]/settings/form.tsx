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
  contentWarning = "",
  cwSpoilerSafe = false,
}: {
  postId: string;
  note: string;
  visibility: string;
  commentsEnabled: boolean;
  handle: string;
  contentWarning?: string;
  cwSpoilerSafe?: boolean;
}) {
  const [state, action, pending] = useActionState(updatePostSettings, {});
  const [comments, setComments] = useState(commentsEnabled);
  const [vis, setVis] = useState(visibility);
  const [warning, setWarning] = useState(contentWarning);
  const [spoilerSafe, setSpoilerSafe] = useState(cwSpoilerSafe);
  const [confirming, setConfirming] = useState(false);
  const [deleting, startDelete] = useTransition();
  const router = useRouter();

  return (
    <>
      <form action={action} className="col" style={{ gap: 20 }}>
        <input type="hidden" name="postId" value={postId} />
        <input type="hidden" name="comments" value={comments ? "on" : "off"} />
        <input type="hidden" name="visibility" value={vis} />

        <label className="col" style={{ gap: 6 }}>
          <span className="label">Author&rsquo;s note</span>
          <textarea className="field" name="note" rows={4} defaultValue={note} />
        </label>

        {/* §2.5, and editable after publication for the same reason an
            author's note is: what a piece needs to say up front is often
            learned from the first readers. */}
        <label className="col" style={{ gap: 6 }}>
          <span className="label">Content warning</span>
          <input
            name="contentWarning"
            className="field"
            maxLength={140}
            value={warning}
            onChange={(e) => setWarning(e.target.value)}
            placeholder="What a reader should know before starting. Leave empty for none."
          />
        </label>
        {warning.trim() && (
          <div className="hstack" style={{ gap: 10 }}>
            <div className="meta" style={{ maxWidth: "34ch" }}>
              Can this wording be shown on a feed row without spoiling the piece?
            </div>
            <button
              type="button"
              className={`chip${spoilerSafe ? " on" : ""}`}
              style={{ marginLeft: "auto" }}
              onClick={() => setSpoilerSafe(true)}
            >
              Yes
            </button>
            <button
              type="button"
              className={`chip${!spoilerSafe ? " on" : ""}`}
              onClick={() => setSpoilerSafe(false)}
            >
              No
            </button>
          </div>
        )}
        <input type="hidden" name="cwSpoilerSafe" value={spoilerSafe ? "on" : "off"} />

        <div className="hstack" style={{ gap: 10 }}>
          <div className="label">Comments</div>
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

        <div className="hstack" style={{ gap: 8 }}>
          <button className="ghost" disabled={pending}>
            {pending ? "Saving…" : "Save"}
          </button>
          <button type="button" className="ghost" onClick={() => router.push(`/s/${postId}`)}>
            Back to the piece
          </button>
          {state.error && (
            <span className="form-error" role="alert">
              {state.error}
            </span>
          )}
        </div>
      </form>

      <div className="story-section">
        {confirming ? (
          <div className="col" style={{ gap: 8 }}>
            <div>Delete this piece and every comment on it?</div>
            <div className="meta">This cannot be undone.</div>
            <div className="hstack" style={{ gap: 8, marginTop: 4 }}>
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
