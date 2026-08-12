"use client";

import { useActionState, useId, useState, useTransition } from "react";
import { addToList, createList, deleteList, moveListItem, removeFromList, updateList } from "@/app/actions";
import type { ListVisibility } from "@/lib/lists";

/**
 * Everything a reader does to their own list, in one file, because it is one
 * decision with several verbs: what the list is called, who may see it, what is
 * in it and in what order.
 *
 * None of it is an overlay. A dialog is for something that interrupts, and
 * renaming a shelf you are standing on interrupts nothing — the form opens in
 * place, under the heading it edits, and Escape has nothing to close.
 *
 * Every mutation behind these controls rechecks ownership against the database,
 * so nothing here is load-bearing beyond drawing the right word.
 */

/**
 * The three visibilities, in the order they widen, and what each one actually
 * means to a reader — the wording is the control, and "private" is the one
 * worth being sure about.
 *
 * Typed as a `Record<ListVisibility, …>` and imported as a *type*, so this file
 * ships no server module into the browser and still stops compiling if the
 * vocabulary in lib/lists.ts gains or loses a member. The value the form sends
 * is validated there in any case; this map only decides what is drawn.
 */
const MEANS: Record<ListVisibility, string> = {
  private: "Only you.",
  unlisted: "Anyone with the link.",
  public: "Listed on your profile.",
};

const CHOICES = Object.keys(MEANS) as ListVisibility[];

/** A visibility that came out of the database, narrowed for the chips. An
    unrecognised value draws as the safe one; the action refuses to write it. */
const asVisibility = (v: string): ListVisibility =>
  (CHOICES as string[]).includes(v) ? (v as ListVisibility) : "private";

/** Shared by the create and the edit form: one row of chips, one hidden field.
    Toggle buttons rather than a select, to stay in the same vocabulary the rest
    of the site chooses things with; `aria-pressed` is what says which is on. */
function VisibilityChoice({
  value,
  onChange,
}: {
  value: ListVisibility;
  onChange: (v: ListVisibility) => void;
}) {
  // The group's name is the label above it, and both forms in this file can be
  // on a page at once in principle, so the id is generated rather than written.
  const labelId = useId();
  return (
    <div className="col" style={{ gap: 8 }}>
      <div className="label" id={labelId}>
        Who can see this
      </div>
      <div role="group" aria-labelledby={labelId} className="hstack" style={{ gap: 6 }}>
        {CHOICES.map((v) => (
          <button
            key={v}
            type="button"
            className={`chip${value === v ? " on" : ""}`}
            aria-pressed={value === v}
            onClick={() => onChange(v)}
            style={{ textTransform: "capitalize" }}
          >
            {v}
          </button>
        ))}
      </div>
      <div className="meta">{MEANS[value]}</div>
      <input type="hidden" name="visibility" value={value} />
    </div>
  );
}

/** /list/new. A list is made empty and named, and pieces go in afterwards from
    the list's own page. */
export function CreateListForm() {
  const [state, action, pending] = useActionState(createList, {});
  const [visibility, setVisibility] = useState<ListVisibility>("private");

  return (
    <form action={action} className="col list-form">
      <label className="col" style={{ gap: 6 }}>
        <span className="label">Name</span>
        <input
          name="title"
          className="field"
          required
          maxLength={200}
          placeholder="Stories I keep coming back to"
        />
      </label>

      <label className="col" style={{ gap: 6 }}>
        <span className="label">Description</span>
        <textarea
          name="description"
          className="field"
          rows={3}
          maxLength={500}
          placeholder="Optional. What holds these together?"
        />
      </label>

      <VisibilityChoice value={visibility} onChange={setVisibility} />

      {state.error && (
        <div className="form-error" role="alert">
          {state.error}
        </div>
      )}

      <div className="hstack">
        <button className="primary" disabled={pending}>
          {pending ? "Making…" : "Make the list"}
        </button>
      </div>
    </form>
  );
}

/**
 * The owner's controls at the head of a list: rename, re-describe, change who
 * may see it, or delete it.
 *
 * Deleting is confirmed in place rather than by a dialog, for the same reason
 * blocking is: it is not reversible and it should not happen on a mis-tap. It
 * takes nothing away from the pieces themselves, and the confirmation says so.
 */
export function ListSettings({
  listId,
  title,
  description,
  visibility,
}: {
  listId: string;
  title: string;
  description: string;
  visibility: string;
}) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [state, action, pending] = useActionState(updateList, {});
  const [vis, setVis] = useState<ListVisibility>(asVisibility(visibility));
  const [deleting, startDelete] = useTransition();

  return (
    <div className="col" style={{ gap: 8 }}>
      <div className="hstack" style={{ gap: 4, flexWrap: "wrap" }}>
        <button
          className={`ghost${open ? " on" : ""}`}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Close" : "Edit list"}
        </button>
        {!confirming ? (
          <button className="ghost" onClick={() => setConfirming(true)}>
            Delete
          </button>
        ) : (
          <span className="hstack safety-confirm">
            <span className="meta">Delete this list? The pieces in it are not touched.</span>
            <button className="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </button>
            <button
              className="ghost danger"
              disabled={deleting}
              onClick={() => startDelete(() => deleteList(listId))}
            >
              {deleting ? "Deleting…" : "Delete"}
            </button>
          </span>
        )}
      </div>

      {open && (
        <form action={action} className="col list-form">
          <input type="hidden" name="listId" value={listId} />
          <label className="col" style={{ gap: 6 }}>
            <span className="label">Name</span>
            <input
              name="title"
              className="field"
              required
              maxLength={200}
              defaultValue={title}
            />
          </label>

          <label className="col" style={{ gap: 6 }}>
            <span className="label">Description</span>
            <textarea
              name="description"
              className="field"
              rows={3}
              maxLength={500}
              defaultValue={description}
            />
          </label>

          <VisibilityChoice value={vis} onChange={setVis} />

          {state.error && (
            <div className="form-error" role="alert">
              {state.error}
            </div>
          )}
          {state.message && <div className="meta">{state.message}</div>}

          <div className="hstack">
            <button className="primary" disabled={pending}>
              {pending ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/**
 * One item's controls: where it sits, and whether it stays.
 *
 * The two arrows are hidden at the ends of the run rather than disabled — a
 * control that cannot do anything is noise in a row that already has three of
 * them — and each carries the piece's name, since a list of forty rows is
 * otherwise forty buttons called "Move up".
 */
export function ItemTools({
  listId,
  postId,
  title,
  first,
  last,
}: {
  listId: string;
  postId: string;
  title: string;
  first: boolean;
  last: boolean;
}) {
  const [pending, start] = useTransition();
  return (
    <span className="hstack list-item-tools">
      {!first && (
        <button
          className="ghost"
          aria-label={`Move ${title} up`}
          disabled={pending}
          onClick={() => start(() => moveListItem(listId, postId, "up"))}
        >
          Up
        </button>
      )}
      {!last && (
        <button
          className="ghost"
          aria-label={`Move ${title} down`}
          disabled={pending}
          onClick={() => start(() => moveListItem(listId, postId, "down"))}
        >
          Down
        </button>
      )}
      <button
        className="ghost"
        aria-label={`Remove ${title} from this list`}
        disabled={pending}
        onClick={() => start(() => removeFromList(listId, postId, `/list/${listId}`))}
      >
        Remove
      </button>
    </span>
  );
}

/** The control on a candidate the owner has just found. It disappears on the
    next render, because the piece it added is in the list above by then. */
export function AddToListButton({
  listId,
  postId,
  title,
  path,
}: {
  listId: string;
  postId: string;
  title: string;
  path: string;
}) {
  const [pending, start] = useTransition();
  return (
    <button
      className="ghost"
      aria-label={`Add ${title} to this list`}
      disabled={pending}
      onClick={() => start(() => addToList(listId, postId, path))}
    >
      {pending ? "Adding…" : "Add"}
    </button>
  );
}
