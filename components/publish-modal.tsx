"use client";

import { useActionState, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { publishPost } from "@/app/actions";
import { GENRES, commaNumber, countWords } from "@/lib/format";

export type SeriesOption = { id: string; title: string; next: number };

export function PublishModal({
  open,
  onClose,
  series,
  initialTitle = "",
  initialBody = "",
  bodyEditable = true,
}: {
  open: boolean;
  onClose: () => void;
  series: SeriesOption[];
  initialTitle?: string;
  initialBody?: string;
  bodyEditable?: boolean;
}) {
  const [state, action, pending] = useActionState(publishPost, {});
  const [title, setTitle] = useState(initialTitle);
  const [body, setBody] = useState(initialBody);
  const [genre, setGenre] = useState<string>(GENRES[0]);
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState("");
  const [comments, setComments] = useState(true);
  const [vis, setVis] = useState("public");
  const [inSeries, setInSeries] = useState(false);
  const [seriesId, setSeriesId] = useState(series[0]?.id ?? "__new");
  const [newSeries, setNewSeries] = useState("");
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (open) {
      setTitle(initialTitle);
      setBody(initialBody);
    }
  }, [open, initialTitle, initialBody]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const addTag = () => {
    const t = tagDraft.trim().toLowerCase().replace(/\s+/g, "-");
    if (t && !tags.includes(t) && tags.length < 8) setTags([...tags, t]);
    setTagDraft("");
  };

  const words = countWords(body);

  if (!mounted) return null;

  // Portalled for the same reason as the settings drawer: the trigger often
  // lives inside a backdrop-filtered bar, which would clip a fixed overlay.
  return createPortal(
    <div
      className="fly"
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 50,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        background: "rgba(0,0,0,0.45)",
        opacity: open ? 1 : 0,
        visibility: open ? "visible" : "hidden",
      }}
    >
      <form
        action={action}
        onClick={(e) => e.stopPropagation()}
        className="glass fly col"
        style={{
          width: "100%",
          maxWidth: 440,
          maxHeight: "88vh",
          overflowY: "auto",
          padding: 20,
          borderRadius: 12,
          boxShadow: "0 12px 40px var(--shade)",
          transform: open ? "translateY(0)" : "translateY(6px)",
          gap: 16,
        }}
      >
        <div>
          <div style={{ fontSize: 16, color: "var(--text)", fontWeight: 650 }}>Publish to Inscription</div>
          <div className="meta" style={{ marginTop: 2 }}>
            {commaNumber(words)} words
          </div>
        </div>

        <div className="col" style={{ gap: 6 }}>
          <div className="label">Title</div>
          <input
            name="title"
            className="field"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
        </div>

        {bodyEditable ? (
          <div className="col" style={{ gap: 6 }}>
            <div className="label">The piece</div>
            <textarea
              name="body"
              className="field"
              rows={8}
              placeholder="Markdown: # headings, **bold**, *italic*, > quotes, - lists, [[links]]"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              required
            />
          </div>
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
                title="Remove"
                onClick={() => setTags(tags.filter((x) => x !== t))}
              >
                {t} ✕
              </button>
            ))}
            <input
              value={tagDraft}
              onChange={(e) => setTagDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === ",") {
                  e.preventDefault();
                  addTag();
                }
              }}
              onBlur={addTag}
              placeholder="+ tag"
              style={{
                padding: "4px 10px",
                border: "1px dashed var(--border)",
                borderRadius: 999,
                fontSize: 13,
                background: "transparent",
                color: "var(--text)",
                outline: "none",
                width: 90,
              }}
            />
          </div>
        </div>
        <input type="hidden" name="genre" value={genre} />
        <input type="hidden" name="tags" value={tags.join(",")} />

        <div className="col" style={{ gap: 6 }}>
          <div className="label">Author&rsquo;s note</div>
          <textarea
            name="note"
            className="field"
            rows={3}
            placeholder="Context, content notes, where to start — anything the reader should have first."
          />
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
          <div style={{ fontSize: 13, color: "var(--danger)" }} role="alert">
            {state.error}
          </div>
        )}

        <div className="row" style={{ gap: 8, justifyContent: "flex-end", paddingTop: 4 }}>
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
