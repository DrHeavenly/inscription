"use client";

import { useActionState, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { publishPost } from "@/app/actions";
import { GENRES, commaNumber, countWords } from "@/lib/format";
import { useDialog } from "./dialog";

export type SeriesOption = { id: string; title: string; next: number };

export function PublishModal({
  open,
  onClose,
  series,
  tags: vocabulary = [],
  initialTitle = "",
  initialBody = "",
  initialNote = "",
  bodyEditable = true,
}: {
  open: boolean;
  onClose: () => void;
  series: SeriesOption[];
  /** The tags already in use on the site, most-used first. §2.2's cure for tag
      fragmentation is showing a writer that `slow-burn` exists before they
      invent `slowburn` beside it. */
  tags?: string[];
  initialTitle?: string;
  initialBody?: string;
  initialNote?: string;
  bodyEditable?: boolean;
}) {
  const [state, action, pending] = useActionState(publishPost, {});
  const [title, setTitle] = useState(initialTitle);
  const [body, setBody] = useState(initialBody);
  const [note, setNote] = useState(initialNote);
  const [genre, setGenre] = useState<string>(GENRES[0]);
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState("");
  const [comments, setComments] = useState(true);
  const [warning, setWarning] = useState("");
  const [spoilerSafe, setSpoilerSafe] = useState(false);
  const [vis, setVis] = useState("public");
  const [publishAt, setPublishAt] = useState("");
  const [inSeries, setInSeries] = useState(false);
  const [seriesId, setSeriesId] = useState(series[0]?.id ?? "__new");
  const [newSeries, setNewSeries] = useState("");
  const [mounted, setMounted] = useState(false);
  // Escape, the initial focus move, the trap and the restore all come from
  // here; the modal used to have only the first of the four.
  const panelRef = useDialog<HTMLFormElement>(open, onClose);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (open) {
      setTitle(initialTitle);
      setBody(initialBody);
      setNote(initialNote);
    }
  }, [open, initialTitle, initialBody, initialNote]);

  const clean = (value: string) => value.trim().toLowerCase().replace(/\s+/g, "-");

  const addTag = (value = tagDraft) => {
    const t = clean(value);
    if (t && !tags.includes(t) && tags.length < 8) setTags([...tags, t]);
    setTagDraft("");
  };

  /**
   * The tags that already exist and are not already on this piece.
   *
   * Six at most, and only once something has been typed: a list of everyone
   * else's tags offered unprompted is a menu, and a menu is how a writer ends up
   * tagging a piece with words that were not about it. Matching is a substring
   * rather than a prefix so `burn` finds `slow-burn`, which is the pair §2.2 is
   * actually worried about.
   */
  const suggestions = useMemo(() => {
    const draft = clean(tagDraft);
    if (!draft) return [];
    return vocabulary
      .filter((t) => t.includes(draft) && !tags.includes(t) && t !== draft)
      .slice(0, 6);
  }, [tagDraft, tags, vocabulary]);

  const words = countWords(body);

  if (!mounted) return null;

  // Portalled for the same reason as the settings drawer: the trigger often
  // lives inside a backdrop-filtered bar, which would clip a fixed overlay.
  return createPortal(
    <div
      // The scrim is the page's own ground at the chrome's alpha, blurred: a
      // veil rather than a black wash, so the theme still shows through it.
      className="chrome fly"
      onClick={onClose}
      inert={!open}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 50,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        opacity: open ? 1 : 0,
        visibility: open ? "visible" : "hidden",
      }}
    >
      <form
        ref={panelRef}
        action={action}
        onClick={(e) => e.stopPropagation()}
        className="glass fly col"
        role="dialog"
        aria-modal="true"
        aria-label="Publish to Inscription"
        style={{
          width: "100%",
          maxWidth: 440,
          maxHeight: "88vh",
          overflowY: "auto",
          padding: 20,
          transform: open ? "translateY(0)" : "translateY(6px)",
          gap: 16,
        }}
      >
        <div>
          <div className="label">Publish to Inscription</div>
          <div className="meta" style={{ marginTop: 2 }}>
            {commaNumber(words)} words
          </div>
        </div>

        <label className="col" style={{ gap: 6 }}>
          <span className="label">Title</span>
          <input
            name="title"
            className="field"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
        </label>

        {bodyEditable ? (
          <label className="col" style={{ gap: 6 }}>
            <span className="label">The piece</span>
            <textarea
              name="body"
              className="field"
              rows={8}
              placeholder="Markdown: # headings, **bold**, *italic*, > quotes, - lists, [[links]]"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              required
            />
          </label>
        ) : (
          <input type="hidden" name="body" value={body} />
        )}

        <div className="col" style={{ gap: 8 }}>
          <div className="label">Genre &amp; tags</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {GENRES.map((g) => (
              <button
                key={g}
                type="button"
                className={`chip${genre === g ? " on" : ""}`}
                onClick={() => setGenre(g)}
              >
                {g}
              </button>
            ))}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            {tags.map((t) => (
              <button
                key={t}
                type="button"
                className="chip on"
                aria-label={`Remove tag ${t}`}
                onClick={() => setTags(tags.filter((x) => x !== t))}
              >
                {t} <span aria-hidden="true">✕</span>
              </button>
            ))}
            <input
              className="field"
              aria-label="Add a tag"
              value={tagDraft}
              onChange={(e) => setTagDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === ",") {
                  e.preventDefault();
                  addTag();
                } else if (e.key === "Tab" && suggestions.length > 0) {
                  // Tab completes to the tag that already exists, which is the
                  // whole point: the writer meant that one and was about to
                  // spell it a second way.
                  e.preventDefault();
                  addTag(suggestions[0]);
                }
              }}
              onBlur={() => addTag()}
              placeholder="+ tag"
              style={{ width: "6rem" }}
            />
          </div>
          {suggestions.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
              <span className="meta">In use:</span>
              {suggestions.map((t) => (
                <button key={t} type="button" className="chip" onClick={() => addTag(t)}>
                  {t}
                </button>
              ))}
              <span className="meta">tab to take the first</span>
            </div>
          )}
        </div>
        <input type="hidden" name="genre" value={genre} />
        <input type="hidden" name="tags" value={tags.join(",")} />

        <label className="col" style={{ gap: 6 }}>
          <span className="label">Author&rsquo;s note</span>
          <textarea
            name="note"
            className="field"
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Context, content notes, where to start — anything the reader should have first."
          />
        </label>

        {/* §2.5. Courtesy from the author, not a moderation flag: it is shown
            above the title, and a reader who has asked for it also gets the
            piece veiled until they tap. Empty means none. */}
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
        <input type="hidden" name="comments" value={comments ? "on" : "off"} />

        <div className="col" style={{ gap: 8 }}>
          <div className="label">Visibility</div>
          <div style={{ display: "flex", gap: 6 }}>
            {["public", "unlisted", "draft"].map((v) => (
              <button
                key={v}
                type="button"
                className={`chip${vis === v ? " on" : ""}`}
                onClick={() => setVis(v)}
                style={{ textTransform: "capitalize" }}
              >
                {v}
              </button>
            ))}
          </div>
        </div>
        <input type="hidden" name="visibility" value={vis} />

        {/* §2.2's scheduling. Offered only on a draft, because that is what a
            scheduled piece is until its time comes: the cron flips drafts, and
            a date on a piece that is already public would silently do nothing.
            A local datetime, sent as such and read in the server's zone — the
            writer means "Sunday morning" where they are standing. */}
        {vis === "draft" && (
          <div className="col" style={{ gap: 8 }}>
            <label className="label" htmlFor="publishAt">
              Publish automatically
            </label>
            <input
              id="publishAt"
              name="publishAt"
              type="datetime-local"
              className="field"
              value={publishAt}
              onChange={(e) => setPublishAt(e.target.value)}
            />
            <p className="meta">
              {publishAt
                ? "It stays a draft until then, and publishes itself."
                : "Leave empty to keep it a draft until you publish it yourself."}
            </p>
          </div>
        )}

        <div className="col" style={{ gap: 8 }}>
          <div className="label">This piece is</div>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className={`chip${!inSeries ? " on" : ""}`}
              onClick={() => setInSeries(false)}
            >
              Standalone
            </button>
            <button
              type="button"
              className={`chip${inSeries ? " on" : ""}`}
              onClick={() => setInSeries(true)}
            >
              Part of a series
            </button>
          </div>
          {inSeries && (
            <>
              <select
                className="field"
                aria-label="Series"
                value={seriesId}
                onChange={(e) => setSeriesId(e.target.value)}
              >
                {series.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title} — next: {s.next}
                  </option>
                ))}
                <option value="__new">Start a new series…</option>
              </select>
              {seriesId === "__new" && (
                <input
                  className="field"
                  aria-label="Series title"
                  placeholder="Series title"
                  value={newSeries}
                  onChange={(e) => setNewSeries(e.target.value)}
                />
              )}
            </>
          )}
        </div>
        <input type="hidden" name="seriesId" value={inSeries ? seriesId : "__none"} />
        <input type="hidden" name="newSeries" value={newSeries} />

        {state.error && (
          <div className="form-error" role="alert">
            {state.error}
          </div>
        )}

        <div className="hstack" style={{ gap: 8, justifyContent: "flex-end", paddingTop: 4 }}>
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={pending || !title.trim() || !body.trim()}>
            {pending ? "Publishing…" : vis === "draft" ? "Save draft" : "Publish"}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
