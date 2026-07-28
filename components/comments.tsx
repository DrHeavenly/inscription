"use client";

import { useActionState, useState, useTransition } from "react";
import Link from "next/link";
import { addComment, deleteComment } from "@/app/actions";
import { relativeTime } from "@/lib/format";
import type { CommentNode } from "@/lib/posts";

export function CommentForm({
  postId,
  parentId,
  placeholder = "Write a reply…",
  signedIn,
  onDone,
  compact,
}: {
  postId: string;
  parentId?: string | null;
  placeholder?: string;
  signedIn: boolean;
  onDone?: () => void;
  compact?: boolean;
}) {
  const [state, action, pending] = useActionState(addComment, {});
  const [body, setBody] = useState("");

  if (!signedIn) {
    return (
      <div className="meta">
        <Link href="/login">Sign in</Link> to reply.
      </div>
    );
  }

  return (
    <form
      action={(fd) => {
        action(fd);
        setBody("");
        onDone?.();
      }}
    >
      <input type="hidden" name="postId" value={postId} />
      {parentId && <input type="hidden" name="parentId" value={parentId} />}
      <textarea
        name="body"
        rows={compact ? 2 : 2}
        placeholder={placeholder}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        style={{
          width: "100%",
          border: 0,
          background: "transparent",
          color: "var(--text)",
          resize: "none",
          outline: "none",
          padding: 0,
          font: "14px/1.6 system-ui, -apple-system, sans-serif",
        }}
      />
      <div style={{ display: "flex", gap: 2, alignItems: "center" }}>
        <button className="ghost" disabled={pending || !body.trim()}>
          {pending ? "Posting…" : "Post"}
        </button>
        {onDone && (
          <button type="button" className="ghost" onClick={onDone}>
            Cancel
          </button>
        )}
        {state.error && <span className="meta">{state.error}</span>}
      </div>
    </form>
  );
}

export function CommentThread({
  nodes,
  postId,
  meId,
  signedIn,
  now,
  authorId,
  depth = 0,
}: {
  nodes: CommentNode[];
  postId: string;
  meId: string | null;
  signedIn: boolean;
  now: number;
  authorId: string;
  depth?: number;
}) {
  return (
    <div className="col" style={{ gap: depth === 0 ? 22 : 18 }}>
      {nodes.map((c) => (
        <Comment
          key={c.id}
          node={c}
          postId={postId}
          meId={meId}
          signedIn={signedIn}
          now={now}
          authorId={authorId}
          depth={depth}
        />
      ))}
    </div>
  );
}

function Comment({
  node,
  postId,
  meId,
  signedIn,
  now,
  authorId,
  depth,
}: {
  node: CommentNode;
  postId: string;
  meId: string | null;
  signedIn: boolean;
  now: number;
  authorId: string;
  depth: number;
}) {
  const [replying, setReplying] = useState(false);
  const [pending, start] = useTransition();
  const size = depth === 0 ? 24 : depth === 1 ? 22 : 20;

  return (
    <div style={{ display: "flex", gap: 10 }}>
      <div className="avatar" style={{ width: size, height: size }} />
      <div style={{ minWidth: 0, flex: 1 }}>
        <div className="meta" style={{ marginBottom: 4 }}>
          <Link href={`/u/${node.handle}`} style={{ color: "var(--text)" }}>
            {node.handle}
          </Link>
          {" · "}
          {relativeTime(node.created_at, now)}
          {node.author_id === authorId && " · author"}
        </div>
        <p style={{ margin: "0 0 6px", fontSize: depth === 0 ? 14 : 13, lineHeight: 1.6 }}>{node.body}</p>
        <div style={{ display: "flex", gap: 2 }}>
          {signedIn && (
            <button className="ghost" onClick={() => setReplying((r) => !r)}>
              Reply
            </button>
          )}
          {meId === node.author_id && (
            <button
              className="ghost danger"
              disabled={pending}
              onClick={() => start(() => deleteComment(node.id, postId))}
            >
              Delete
            </button>
          )}
        </div>

        {replying && (
          <div style={{ marginTop: 10 }}>
            <CommentForm
              postId={postId}
              parentId={node.id}
              signedIn={signedIn}
              placeholder={`Reply to ${node.handle}…`}
              onDone={() => setReplying(false)}
              compact
            />
          </div>
        )}

        {node.children.length > 0 && (
          <div
            style={{
              marginTop: 18,
              paddingLeft: 14,
              borderLeft: "1px solid var(--border)",
            }}
          >
            <CommentThread
              nodes={node.children}
              postId={postId}
              meId={meId}
              signedIn={signedIn}
              now={now}
              authorId={authorId}
              depth={depth + 1}
            />
          </div>
        )}
      </div>
    </div>
  );
}
