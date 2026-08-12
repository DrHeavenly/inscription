"use client";

import { Fragment, useActionState, useState, useTransition } from "react";
import Link from "next/link";
import { addComment, deleteComment } from "@/app/actions";
import { mentionSegments, relativeTime } from "@/lib/format";
import type { CommentNode } from "@/lib/posts";
import { ReportButton } from "./safety-controls";

/* The indent stops after three levels — deeper than that and a reply is one
   word per line on a phone. The cap itself lives in `.comment-replies` in
   globals.css; this is the same number, restated so a flattened reply can say
   whose remark it answers instead of showing it by position. */
const FLAT_DEPTH = 4;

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
        className="field"
        rows={compact ? 2 : 2}
        placeholder={placeholder}
        aria-label={placeholder}
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />
      <div className="comment-actions" style={{ alignItems: "center", marginTop: "0.5rem" }}>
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

/**
 * A remark, with the people it names linked to.
 *
 * The body is React children throughout — a string is a string and a mention is
 * a `<Link>` — so nothing is ever interpolated into markup and the escaping
 * rule in lib/markdown.ts is not in play here at all. `mentions` is the set the
 * server resolved against real accounts (`lib/notifications.ts`); an `@word`
 * outside it renders as the text it always was, whatever it looks like.
 */
function CommentBody({ body, mentions }: { body: string; mentions: string[] }) {
  return (
    <p className="comment-body">
      {mentionSegments(body, mentions).map((part, i) =>
        part.handle ? (
          <Link key={i} href={`/u/${part.handle}`}>
            @{part.handle}
          </Link>
        ) : (
          <Fragment key={i}>{part.text}</Fragment>
        ),
      )}
    </p>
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
  parentHandle,
}: {
  nodes: CommentNode[];
  postId: string;
  meId: string | null;
  signedIn: boolean;
  now: number;
  authorId: string;
  depth?: number;
  parentHandle?: string;
}) {
  return (
    <div className="comment-thread">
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
          parentHandle={parentHandle}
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
  parentHandle,
}: {
  node: CommentNode;
  postId: string;
  meId: string | null;
  signedIn: boolean;
  now: number;
  authorId: string;
  depth: number;
  parentHandle?: string;
}) {
  const [replying, setReplying] = useState(false);
  const [pending, start] = useTransition();

  return (
    <div className="comment">
      <div className="avatar" />
      <div className="comment-main">
        <div className="meta" style={{ marginBottom: "0.25rem" }}>
          <Link href={`/u/${node.handle}`}>{node.handle}</Link>
          {" · "}
          {relativeTime(node.created_at, now)}
          {node.author_id === authorId && " · author"}
          {depth >= FLAT_DEPTH && parentHandle && ` · in reply to ${parentHandle}`}
        </div>
        <CommentBody body={node.body} mentions={node.mentions} />
        <div className="comment-actions">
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
          {/* §2.5. Only on someone else's remark, and only for a reader who
              could act on the answer — reporting your own words is a mistake
              the action refuses anyway. */}
          {signedIn && meId !== node.author_id && (
            <ReportButton
              targetType="comment"
              targetId={node.id}
              what={`this reply from ${node.handle}`}
              signedIn
            />
          )}
        </div>

        {replying && (
          <div style={{ marginTop: "0.625rem" }}>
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
          <div className="comment-replies">
            <CommentThread
              nodes={node.children}
              postId={postId}
              meId={meId}
              signedIn={signedIn}
              now={now}
              authorId={authorId}
              depth={depth + 1}
              parentHandle={node.handle}
            />
          </div>
        )}
      </div>
    </div>
  );
}
