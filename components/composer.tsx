"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { usePrefs, TEMPLATES } from "@/app/prefs";
import {
  createDoc,
  createProject,
  deleteDoc,
  deleteProject,
  importProject,
  moveDoc,
  renameProject,
  saveDoc,
  toggleDocRole,
} from "@/app/actions";
import { commaNumber, countWords } from "@/lib/format";
import { wikiTargets } from "@/lib/markdown";
import { SettingsDrawer } from "./reader";
import { Prose } from "./prose";
import { PublishModal, type SeriesOption } from "./publish-modal";
import { Brand } from "./brand";

export type DocRecord = {
  id: string;
  parent_id: string | null;
  title: string;
  body: string;
  position: number;
  is_note: number;
};

type FlatNode = { doc: DocRecord; depth: number; hasKids: boolean };

export function Composer({
  handle,
  projectId,
  projectTitle,
  projects,
  docs: initialDocs,
  series,
}: {
  handle: string;
  projectId: string;
  projectTitle: string;
  projects: { id: string; title: string }[];
  docs: DocRecord[];
  series: SeriesOption[];
}) {
  const router = useRouter();
  const { prefs, set: setPrefs, fontStack } = usePrefs();

  const [docs, setDocs] = useState(initialDocs);
  const [selId, setSelId] = useState(initialDocs.find((d) => !d.is_note)?.id ?? initialDocs[0]?.id ?? "");
  const [project, setProject] = useState(projectTitle);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState("Saved");
  const [focus, setFocus] = useState(false);
  const [barShown, setBarShown] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const [fileMenu, setFileMenu] = useState(false);
  const [info, setInfo] = useState(false);
  const [preview, setPreview] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; mode: "before" | "after" | "into" } | null>(null);
  const [wiki, setWiki] = useState<{ query: string; start: number } | null>(null);
  const [wikiIdx, setWikiIdx] = useState(0);
  const [, startTx] = useTransition();

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const revisionRef = useRef(0);

  useEffect(() => {
    setDocs(initialDocs);
    setSelId((current) =>
      initialDocs.some((doc) => doc.id === current)
        ? current
        : initialDocs.find((doc) => !doc.is_note)?.id ?? initialDocs[0]?.id ?? "",
    );
  }, [initialDocs]);
  useEffect(() => {
    setProject(projectTitle);
  }, [projectTitle]);

  const sel = docs.find((d) => d.id === selId) ?? docs[0];

  const persistDoc = useCallback(async (doc: DocRecord, revision: number) => {
    const res = await saveDoc(doc.id, doc.title, doc.body);
    // A save may finish after the writer has kept typing or selected another
    // document. Never let that older response overwrite the current status.
    if (revisionRef.current === revision) {
      setStatus(res.ok ? "Saved" : "Could not save");
    }
  }, []);

  const selectDoc = (id: string) => {
    if (sel && status === "Saving…") void persistDoc(sel, revisionRef.current);
    setSelId(id);
    setStatus("Saved");
    setPreview(false);
    setMobileNav(false);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  /* ————— tree ————— */

  const content = useMemo(() => docs.filter((d) => !d.is_note), [docs]);
  const notes = useMemo(() => docs.filter((d) => d.is_note), [docs]);
  // Side statistics never need to keep pace with a keystroke. Deferring them
  // keeps the writing surface responsive as a project grows.
  const deferredDocs = useDeferredValue(docs);

  const flat = useMemo(() => {
    const byParent = new Map<string | null, DocRecord[]>();
    for (const d of content) {
      const list = byParent.get(d.parent_id) ?? [];
      list.push(d);
      byParent.set(d.parent_id, list);
    }
    for (const list of byParent.values()) list.sort((a, b) => a.position - b.position);

    const out: FlatNode[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const d of byParent.get(parent) ?? []) {
        const kids = byParent.get(d.id) ?? [];
        out.push({ doc: d, depth, hasKids: kids.length > 0 });
        if (kids.length && !collapsed[d.id]) walk(d.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [content, collapsed]);

  const wordStats = useMemo(() => {
    const byParent = new Map<string | null, string[]>();
    const own = new Map<string, number>();
    const subtree = new Map<string, number>();
    let total = 0;
    for (const doc of deferredDocs) {
      own.set(doc.id, countWords(doc.body));
      if (!doc.is_note) {
        total += own.get(doc.id) ?? 0;
        const children = byParent.get(doc.parent_id) ?? [];
        children.push(doc.id);
        byParent.set(doc.parent_id, children);
      }
    }
    const sum = (id: string): number => {
      const existing = subtree.get(id);
      if (existing !== undefined) return existing;
      const value = (own.get(id) ?? 0) + (byParent.get(id) ?? []).reduce((n, child) => n + sum(child), 0);
      subtree.set(id, value);
      return value;
    };
    for (const doc of deferredDocs) if (!doc.is_note) sum(doc.id);
    return { total, subtree };
  }, [deferredDocs]);

  const backlinks = useMemo(() => {
    if (!sel) return [];
    const target = sel.title.trim().toLowerCase();
    if (!target) return [];
    return deferredDocs
      .filter((d) => d.id !== sel.id && wikiTargets(d.body).some((t) => t.toLowerCase() === target))
      .map((d) => {
        const idx = d.body.toLowerCase().indexOf(`[[${target}`);
        const from = Math.max(0, idx - 30);
        return { id: d.id, title: d.title, snippet: `…${d.body.slice(from, from + 70).trim()}…` };
      });
  }, [deferredDocs, sel]);

  /* ————— saving ————— */

  const patchDoc = (id: string, patch: Partial<DocRecord>) => {
    setDocs((ds) => ds.map((d) => (d.id === id ? { ...d, ...patch } : d)));
    revisionRef.current += 1;
    setStatus("Saving…");
  };

  useEffect(() => {
    if (!sel || status !== "Saving…") return;
    const snapshot = { ...sel };
    const revision = revisionRef.current;
    const t = setTimeout(async () => {
      await persistDoc(snapshot, revision);
    }, 500);
    return () => clearTimeout(t);
  }, [sel, status, persistDoc]);

  /* ————— keyboard ————— */

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const mod = e.metaKey || e.ctrlKey;
      const target = e.target as HTMLElement | null;
      const editable = target?.matches("input, textarea, select, [contenteditable='true']");
      if (e.key === "Escape") {
        if (wiki) return setWiki(null);
        if (toolsOpen) return setToolsOpen(false);
        if (fileMenu) return setFileMenu(false);
        if (drawer) return setDrawer(false);
        if (info) return setInfo(false);
        if (focus) {
          setFocus(false);
          setBarShown(true);
        }
        return;
      }
      if (!editable && mod && e.key === ",") {
        e.preventDefault();
        setDrawer((d) => !d);
      }
      if (!editable && mod && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFocus((f) => {
          setBarShown(f);
          return !f;
        });
      }
      if (mod && e.key.toLowerCase() === "s" && sel) {
        e.preventDefault();
        void persistDoc(sel, revisionRef.current);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [wiki, toolsOpen, fileMenu, drawer, info, focus, persistDoc, sel]);

  useEffect(() => {
    if (!fileMenu) return;
    const onDown = (e: MouseEvent) => {
      if (!footerRef.current?.contains(e.target as Node)) setFileMenu(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [fileMenu]);

  /* ————— wiki-link autocomplete ————— */

  const wikiMatches = useMemo(() => {
    if (!wiki) return [];
    const q = wiki.query.toLowerCase();
    return docs
      .filter((d) => d.id !== sel?.id && d.title.toLowerCase().includes(q))
      .slice(0, 6);
  }, [wiki, docs, sel]);

  const detectWiki = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const open = before.lastIndexOf("[[");
    if (open === -1) return setWiki(null);
    const between = before.slice(open + 2);
    if (between.includes("]]") || between.includes("\n")) return setWiki(null);
    setWiki({ query: between, start: open });
    setWikiIdx(0);
  };

  const acceptWiki = (title: string) => {
    if (!wiki || !sel || !textareaRef.current) return;
    const ta = textareaRef.current;
    const caret = ta.selectionStart;
    const next = sel.body.slice(0, wiki.start) + `[[${title}]]` + sel.body.slice(caret);
    patchDoc(sel.id, { body: next });
    setWiki(null);
    requestAnimationFrame(() => {
      const pos = wiki.start + title.length + 4;
      ta.focus();
      ta.setSelectionRange(pos, pos);
    });
  };

  const insertMarkdown = (before: string, after = before, fallback = "text") => {
    if (!sel || !textareaRef.current) return;
    const textarea = textareaRef.current;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = sel.body.slice(start, end) || fallback;
    const body = `${sel.body.slice(0, start)}${before}${selected}${after}${sel.body.slice(end)}`;
    patchDoc(sel.id, { body });
    setToolsOpen(false);
    requestAnimationFrame(() => {
      textarea.focus();
      const selectionStart = start + before.length;
      textarea.setSelectionRange(selectionStart, selectionStart + selected.length);
    });
  };

  const prefixLines = (prefix: string, fallback: string) => {
    if (!sel || !textareaRef.current) return;
    const textarea = textareaRef.current;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const lineStart = sel.body.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
    const lineEnd = sel.body.indexOf("\n", end);
    const finish = lineEnd === -1 ? sel.body.length : lineEnd;
    const chosen = sel.body.slice(lineStart, finish) || fallback;
    const formatted = chosen.split("\n").map((line) => `${prefix}${line}`).join("\n");
    patchDoc(sel.id, { body: `${sel.body.slice(0, lineStart)}${formatted}${sel.body.slice(finish)}` });
    setToolsOpen(false);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(lineStart + prefix.length, lineStart + formatted.length);
    });
  };

  /* ————— file operations ————— */

  const exportJson = () => {
    const payload = {
      app: "inscription",
      exportVersion: 1,
      exportedAt: new Date().toISOString(),
      project: { title: project, docs },
    };
    download(`${project}.inscription.json`, JSON.stringify(payload, null, 2), "application/json");
    setFileMenu(false);
  };

  const compileMarkdown = () => {
    const lines: string[] = [`# ${project}`, ""];
    for (const { doc, depth } of flat) {
      lines.push(`${"#".repeat(Math.min(depth + 2, 6))} ${doc.title}`, "");
      if (doc.body.trim()) lines.push(doc.body.trim(), "");
    }
    download(`${project}.md`, lines.join("\n").replace(/\n{3,}/g, "\n\n"), "text/markdown");
    setFileMenu(false);
  };

  const onImportFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    const res = await importProject(projectId, text);
    if (!res.ok) alert(res.error);
    else router.refresh();
    setFileMenu(false);
  };

  /* ————— layout ————— */

  const isFlow = prefs.template === "flow";
  const sheetWidth = prefs.template === "novel" ? 576 : prefs.template === "ms" ? 816 : "100%";
  const sheetPad = prefs.template === "novel" ? 72 : prefs.template === "ms" ? 96 : "48px 24px";
  const showBar = focus ? barShown : true;

  if (!sel) {
    return (
      <div style={{ display: "grid", placeItems: "center", minHeight: "100vh" }}>
        <div className="col" style={{ gap: 10, alignItems: "center" }}>
          <div className="dim">This project has no documents.</div>
          <button className="ghost" onClick={() => startTx(() => createDoc(projectId, null, false))}>
            Create one
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="editor-shell"
      style={{
        minHeight: "100vh",
        position: "relative",
        display: "grid",
        gridTemplateColumns: focus ? "minmax(0,1fr)" : "240px minmax(0,1fr) 260px",
      }}
    >
      {!focus && (
        <aside
          className={`chrome col editor-sidebar editor-sidebar-left mobile-editor-nav${mobileNav ? " is-open" : ""}`}
          style={{
            position: "sticky",
            top: 0,
            height: "100vh",
            borderRight: "1px solid var(--border)",
            padding: "18px 14px 14px",
            gap: 22,
            overflowY: "auto",
          }}
        >
          <div className="editor-brand-row">
            <Brand />
            <div className="row" style={{ width: "100%" }}>
              <span>Text editor</span>
              <button className="ghost mobile-nav-close" style={{ marginLeft: "auto" }} onClick={() => setMobileNav(false)}>Close</button>
            </div>
          </div>
          <div>
            <input
              value={project}
              onChange={(e) => setProject(e.target.value)}
              onBlur={() => startTx(() => renameProject(projectId, project))}
              style={{
                width: "100%",
                border: 0,
                background: "transparent",
                color: "var(--text)",
                fontSize: 15,
                padding: "2px 4px",
                borderRadius: 4,
                outline: "none",
              }}
            />
            <div className="meta" style={{ padding: "0 4px" }}>
              {commaNumber(wordStats.total)} words · {docs.length} document{docs.length === 1 ? "" : "s"}
            </div>
            {projects.length > 1 && (
              <select
                className="field"
                style={{ marginTop: 8 }}
                value={projectId}
                onChange={(e) => router.push(`/write?project=${e.target.value}`)}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="col" style={{ gap: 6 }}>
            <div className="row" style={{ padding: "0 4px" }}>
              <div className="label">Content</div>
              <button
                className="ghost"
                style={{ marginLeft: "auto" }}
                title="New document"
                onClick={() => startTx(() => createDoc(projectId, null, false))}
              >
                +
              </button>
            </div>
            <div className="col" style={{ gap: 1 }}>
              {flat.map(({ doc, depth, hasKids }) => (
                <div
                  key={doc.id}
                  draggable
                  onDragStart={() => setDrag(doc.id)}
                  onDragEnd={() => {
                    setDrag(null);
                    setOver(null);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    const r = e.currentTarget.getBoundingClientRect();
                    const y = (e.clientY - r.top) / r.height;
                    const mode = y < 0.25 ? "before" : y > 0.75 ? "after" : "into";
                    if (over?.id !== doc.id || over?.mode !== mode) setOver({ id: doc.id, mode });
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const src = drag;
                    const target = over;
                    setDrag(null);
                    setOver(null);
                    if (src && target && src !== target.id) {
                      startTx(async () => {
                        await moveDoc(src, target.id, target.mode);
                        router.refresh();
                      });
                    }
                  }}
                  onClick={() => selectDoc(doc.id)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "3px 6px",
                    paddingLeft: 6 + depth * 14,
                    borderRadius: 3,
                    cursor: "pointer",
                    fontSize: depth ? 13 : 14,
                    color: selId === doc.id ? "var(--text)" : "var(--text-dim)",
                    background: selId === doc.id ? "var(--bg-active)" : "transparent",
                    boxShadow:
                      over?.id === doc.id && drag !== doc.id
                        ? over.mode === "before"
                          ? "inset 0 2px 0 var(--accent)"
                          : over.mode === "after"
                            ? "inset 0 -2px 0 var(--accent)"
                            : "inset 0 0 0 1px var(--accent)"
                        : "none",
                  }}
                >
                  <span
                    onClick={(e) => {
                      if (!hasKids) return;
                      e.stopPropagation();
                      setCollapsed((c) => ({ ...c, [doc.id]: !c[doc.id] }));
                    }}
                    style={{ width: 10, color: "var(--text-dim)", fontSize: 10 }}
                  >
                    {hasKids ? (collapsed[doc.id] ? "▸" : "▾") : ""}
                  </span>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {doc.title || "Untitled"}
                  </span>
                  <span className="meta" style={{ marginLeft: "auto" }}>
                    {commaNumber(wordStats.subtree.get(doc.id) ?? 0)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="col" style={{ gap: 6 }}>
            <div className="row" style={{ padding: "0 4px" }}>
              <div className="label">Notes</div>
              <button
                className="ghost"
                style={{ marginLeft: "auto" }}
                title="New note"
                onClick={() => startTx(() => createDoc(projectId, null, true))}
              >
                +
              </button>
            </div>
            <div className="col" style={{ gap: 1 }}>
              {notes.length === 0 && (
                <div className="meta" style={{ padding: "2px 6px" }}>
                  No notes.
                </div>
              )}
              {notes.map((d) => (
                <div
                  key={d.id}
                  onClick={() => selectDoc(d.id)}
                  style={{
                    padding: "3px 6px 3px 22px",
                    borderRadius: 3,
                    fontSize: 13,
                    cursor: "pointer",
                    color: selId === d.id ? "var(--text)" : "var(--text-dim)",
                    background: selId === d.id ? "var(--bg-active)" : "transparent",
                  }}
                >
                  {d.title || "Untitled"}
                </div>
              ))}
            </div>
          </div>

          <div
            ref={footerRef}
            style={{
              marginTop: "auto",
              position: "relative",
              display: "flex",
              alignItems: "center",
              gap: 2,
              paddingTop: 10,
              borderTop: "1px solid var(--border)",
            }}
          >
            <Link href="/" className="ghost">Feed</Link>
            <button className="ghost" onClick={() => setDrawer((d) => !d)}>
                Format
            </button>
            <button className={`ghost${info ? " on" : ""}`} onClick={() => setInfo((i) => !i)}>
              Info
            </button>
            <button className={`ghost${fileMenu ? " on" : ""}`} onClick={() => setFileMenu((f) => !f)}>
              File
            </button>
            <div
              className="glass fly col"
              style={{
                position: "absolute",
                left: 4,
                bottom: "100%",
                width: 208,
                zIndex: 30,
                padding: 6,
                borderRadius: 12,
                boxShadow: "0 4px 16px var(--shade)",
                opacity: fileMenu ? 1 : 0,
                transform: fileMenu ? "translateY(0)" : "translateY(6px)",
                visibility: fileMenu ? "visible" : "hidden",
                gap: 1,
              }}
            >
              <MenuItem onClick={exportJson}>Export JSON</MenuItem>
              <MenuItem onClick={() => fileInputRef.current?.click()}>Import JSON</MenuItem>
              <MenuItem onClick={compileMarkdown}>Compile to Markdown</MenuItem>
              <div style={{ height: 1, background: "var(--border)", margin: "3px 0" }} />
              <MenuItem
                onClick={() => {
                  const title = prompt("New project name");
                  if (title) startTx(() => createProject(title));
                }}
              >
                New project…
              </MenuItem>
              <MenuItem
                danger
                onClick={() => {
                  if (confirm(`Delete “${project}” and everything in it?`)) {
                    startTx(() => deleteProject(projectId));
                  }
                }}
              >
                Delete project
              </MenuItem>
            </div>
            <input
              ref={fileInputRef}
              type="file"
                accept=".json,.inscription.json"
              style={{ display: "none" }}
              onChange={(e) => onImportFile(e.target.files?.[0])}
            />
          </div>
        </aside>
      )}

      <main
        className="editor-main"
        style={{
          minWidth: 0,
          position: "relative",
          display: "flex",
          flexDirection: "column",
          background: isFlow ? "var(--bg)" : "var(--bg-panel)",
        }}
      >
        {/* In focus mode the bar comes back when the pointer nears the top edge. */}
        <div
          onMouseEnter={() => focus && setBarShown(true)}
          style={{ position: "absolute", top: 0, left: 0, right: 0, height: 14, zIndex: 6 }}
        />
        <div
          className="chrome row fly editor-toolbar"
          style={{
            position: "sticky",
            top: 0,
            zIndex: 5,
            padding: "8px 18px",
            borderBottom: "1px solid var(--border)",
            opacity: showBar ? 1 : 0,
            transform: showBar ? "translateY(0)" : "translateY(-8px)",
            visibility: showBar ? "visible" : "hidden",
          }}
        >
          <input
            value={sel.title}
            onChange={(e) => patchDoc(sel.id, { title: e.target.value })}
            style={{
              flex: 1,
              minWidth: 0,
              border: 0,
              background: "transparent",
              color: "var(--text)",
              font: "600 16px/1.4 system-ui, -apple-system, sans-serif",
              padding: "2px 4px",
              borderRadius: 4,
              outline: "none",
            }}
          />
          <span className="meta">{commaNumber(countWords(sel.body))} words</span>
          <span className="divider" />
          <button className="ghost editor-docs-trigger" onClick={() => setMobileNav((open) => !open)}>
            Documents
          </button>
          <button className="ghost editor-format-trigger" onClick={() => setDrawer((d) => !d)}>
            Format
          </button>
          <div style={{ position: "relative" }}>
            <button className={`ghost editor-tools-trigger${toolsOpen ? " on" : ""}`} onClick={() => setToolsOpen((open) => !open)} aria-expanded={toolsOpen}>
              Tools
            </button>
            <div className="glass fly col editor-tools-menu" style={{ opacity: toolsOpen ? 1 : 0, transform: toolsOpen ? "translateY(0)" : "translateY(-5px)", visibility: toolsOpen ? "visible" : "hidden" }}>
              <MenuItem onClick={() => insertMarkdown("**")}>Bold <span className="menu-key">⌘B</span></MenuItem>
              <MenuItem onClick={() => insertMarkdown("*")}>Italic <span className="menu-key">⌘I</span></MenuItem>
              <MenuItem onClick={() => prefixLines("# ", "Heading")}>Heading</MenuItem>
              <MenuItem onClick={() => prefixLines("> ", "A thought worth setting apart")}>Quote</MenuItem>
              <MenuItem onClick={() => prefixLines("- ", "List item")}>List</MenuItem>
              <MenuItem onClick={() => insertMarkdown("[", "](https://)", "Link text")}>Link</MenuItem>
            </div>
          </div>
          <button className="ghost" onClick={() => startTx(() => toggleDocRole(sel.id))}>
            {sel.is_note ? "Add to Content" : "Move to Notes"}
          </button>
          {!sel.is_note && (
            <button className="ghost" onClick={() => startTx(() => createDoc(projectId, sel.id, false))}>
              + Subdoc
            </button>
          )}
          <button className={`ghost${preview ? " on" : ""}`} onClick={() => setPreview((p) => !p)}>
            {preview ? "Edit" : "Preview"}
          </button>
          <button className="ghost" onClick={() => setPublishing(true)}>
            Publish…
          </button>
          <button className="ghost" onClick={() => setFocus((f) => (setBarShown(f), !f))}>
            Focus
          </button>
          <button
            className="ghost danger"
            onClick={() => {
              if (docs.length <= 1) return alert("A project keeps at least one document.");
              if (confirm(`Delete “${sel.title}”?`)) {
                const nextId = docs.find((d) => d.id !== sel.id)?.id ?? "";
                selectDoc(nextId);
                startTx(() => deleteDoc(sel.id));
              }
            }}
          >
            Delete
          </button>
          <Link href={`/u/${handle}`} className="ghost">
            Profile
          </Link>
        </div>

        <div className="editor-canvas" style={{ flex: 1, overflowY: "auto", padding: isFlow ? "40px 24px 0" : "40px 24px 64px" }}>
          <div
            className="editor-sheet"
            style={{
              margin: "0 auto",
              position: "relative",
              width: sheetWidth,
              maxWidth: "100%",
              padding: sheetPad,
              background: isFlow ? "transparent" : "var(--bg)",
              border: isFlow ? 0 : "1px solid var(--border)",
              borderRadius: 2,
              boxShadow: isFlow ? "none" : "0 8px 32px var(--shade)",
            }}
          >
            {preview ? (
              <div
                className="reader col"
                style={{
                  fontFamily: fontStack,
                  fontSize: prefs.size,
                  lineHeight: prefs.lh,
                  maxWidth: isFlow ? `${prefs.measure}ch` : "100%",
                  margin: "0 auto",
                  gap: prefs.para === "spaced" ? 18 : 0,
                  textIndent: prefs.para === "indented" ? "2em" : 0,
                  paddingBottom: "40vh",
                }}
              >
                <Prose source={sel.body} />
              </div>
            ) : (
              <textarea
                className="writing-area"
                ref={textareaRef}
                value={sel.body}
                spellCheck
                placeholder="Start writing…"
                onChange={(e) => {
                  patchDoc(sel.id, { body: e.target.value });
                  detectWiki(e.target.value, e.target.selectionStart);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  const mod = e.metaKey || e.ctrlKey;
                  if (mod && e.key.toLowerCase() === "s") {
                    e.preventDefault();
                    void persistDoc(sel, revisionRef.current);
                    return;
                  }
                  if (mod && e.key.toLowerCase() === "b") {
                    e.preventDefault();
                    insertMarkdown("**");
                    return;
                  }
                  if (mod && e.key.toLowerCase() === "i") {
                    e.preventDefault();
                    insertMarkdown("*");
                    return;
                  }
                  if (!wiki || wikiMatches.length === 0) return;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setWikiIdx((i) => (i + 1) % wikiMatches.length);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setWikiIdx((i) => (i - 1 + wikiMatches.length) % wikiMatches.length);
                  } else if (e.key === "Enter" || e.key === "Tab") {
                    e.preventDefault();
                    acceptWiki(wikiMatches[wikiIdx].title);
                  }
                }}
                onClick={(e) => detectWiki(sel.body, e.currentTarget.selectionStart)}
                onSelect={(e) => detectWiki(sel.body, e.currentTarget.selectionStart)}
                onCompositionEnd={(e) => detectWiki(e.currentTarget.value, e.currentTarget.selectionStart)}
                style={{
                  display: "block",
                  width: "100%",
                  minHeight: "60vh",
                  border: 0,
                  outline: "none",
                  resize: "none",
                  background: "transparent",
                  color: "var(--text)",
                  fontFamily: fontStack,
                  fontSize: prefs.size,
                  lineHeight: prefs.lh,
                  maxWidth: isFlow ? `${prefs.measure}ch` : "100%",
                  margin: "0 auto",
                  paddingBottom: "40vh",
                }}
              />
            )}

            {wiki && wikiMatches.length > 0 && !preview && (
              <div
                className="glass col"
                style={{
                  position: "absolute",
                  left: 24,
                  bottom: 24,
                  width: 240,
                  zIndex: 20,
                  padding: 5,
                  borderRadius: 12,
                  boxShadow: "0 4px 16px var(--shade)",
                  gap: 1,
                  font: "14px/1.5 system-ui, -apple-system, sans-serif",
                }}
              >
                <div className="label" style={{ padding: "3px 8px 5px" }}>
                  Link to
                </div>
                {wikiMatches.map((m, i) => (
                  <div
                    key={m.id}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      acceptWiki(m.title);
                    }}
                    style={{
                      padding: "4px 8px",
                      borderRadius: 4,
                      fontSize: 13,
                      cursor: "pointer",
                      color: i === wikiIdx ? "var(--text)" : "var(--text-dim)",
                      background: i === wikiIdx ? "var(--bg-active)" : "transparent",
                    }}
                  >
                    {m.title}
                  </div>
                ))}
                <div className="meta" style={{ padding: "4px 8px" }}>
                  ↵ to link · esc to dismiss
                </div>
              </div>
            )}

            <div className="meta" style={{ textAlign: "right", paddingTop: 4 }}>
              {status}
            </div>
          </div>
        </div>
      </main>

      {!focus && (
        <aside
          className="chrome col editor-sidebar editor-sidebar-right"
          style={{
            position: "sticky",
            top: 0,
            height: "100vh",
            borderLeft: "1px solid var(--border)",
            padding: "18px 16px",
            gap: 20,
            overflowY: "auto",
          }}
        >
          <div className="label">Backlinks · {backlinks.length}</div>
          <div className="col" style={{ gap: 14 }}>
            {backlinks.length === 0 ? (
              <div className="meta">
                Nothing links here yet. Type <code>[[</code> in a document to link.
              </div>
            ) : (
              backlinks.map((b) => (
                <div key={b.id} onClick={() => selectDoc(b.id)} style={{ cursor: "pointer" }}>
                  <div style={{ font: "700 12px/1.4 system-ui, sans-serif", color: "var(--text)" }}>
                    {b.title}
                  </div>
                  <div
                    className="meta"
                    style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                  >
                    {b.snippet}
                  </div>
                </div>
              ))
            )}
          </div>
        </aside>
      )}

      <SettingsDrawer
        title="Format"
        open={drawer}
        onClose={() => setDrawer(false)}
        extra={
          <div className="col" style={{ gap: 8 }}>
            <div className="label">Templates</div>
            {TEMPLATES.map((t) => {
              const on = prefs.template === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() =>
                    setPrefs({ template: t.id, font: t.font, size: t.size, lh: t.lh })
                  }
                  className="col"
                  style={{
                    textAlign: "left",
                    padding: "8px 10px",
                    border: `1px solid ${on ? "var(--accent)" : "var(--border)"}`,
                    borderRadius: 6,
                    background: "transparent",
                    cursor: "pointer",
                    gap: 2,
                  }}
                >
                  <span
                    style={{
                      display: "flex",
                      width: "100%",
                      font: "600 13px/1.4 system-ui, sans-serif",
                      color: on ? "var(--accent)" : "var(--text)",
                    }}
                  >
                    {t.label}
                    <span style={{ marginLeft: "auto" }}>{on ? "✓" : ""}</span>
                  </span>
                  <span className="meta">{t.desc}</span>
                </button>
              );
            })}
            <div className="meta">
              Templates set formatting only. They never add structure to your project.
            </div>
          </div>
        }
      />

      {info && (
        <div
          className="glass fly col"
          style={{
            position: "fixed",
            top: 0,
            right: 0,
            bottom: 0,
            width: 280,
            zIndex: 40,
            padding: "18px 18px 24px",
            overflowY: "auto",
            borderRadius: "12px 0 0 12px",
            borderRight: 0,
            boxShadow: "-8px 0 32px var(--shade)",
            gap: 16,
          }}
        >
          <div className="row">
            <div className="label">Keys</div>
            <button className="ghost" style={{ marginLeft: "auto" }} onClick={() => setInfo(false)}>
              Close
            </button>
          </div>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <tbody>
              {[
                ["⌘/Ctrl ,", "Toggle format settings"],
                ["⌘/Ctrl ⇧ F", "Toggle focus mode"],
                ["Esc", "Close a panel, or leave focus mode"],
                ["[[", "Link to another document"],
                ["↑ ↓ ↵", "Move through link suggestions"],
              ].map(([k, v]) => (
                <tr key={k}>
                  <td style={{ padding: "4px 12px 4px 0", whiteSpace: "nowrap" }}>
                    <kbd
                      style={{
                        font: "11px ui-monospace, monospace",
                        border: "1px solid var(--border)",
                        borderRadius: 4,
                        padding: "1px 5px",
                        background: "var(--bg-active)",
                      }}
                    >
                      {k}
                    </kbd>
                  </td>
                  <td className="dim" style={{ padding: "4px 0" }}>
                    {v}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="meta" style={{ lineHeight: 1.6 }}>
            Documents save half a second after you stop typing. Markdown renders in Preview and when
            published: <code># heading</code>, <code>**bold**</code>, <code>*italic*</code>,{" "}
            <code>&gt; quote</code>, <code>- list</code>, <code>---</code>, <code>[[link]]</code>.
          </div>
        </div>
      )}

      <PublishModal
        open={publishing}
        onClose={() => setPublishing(false)}
        series={series}
        initialTitle={sel.title}
        initialBody={sel.body}
        bodyEditable={false}
      />
    </div>
  );
}

function MenuItem({
  children,
  onClick,
  danger,
}: {
  children: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      className={`ghost${danger ? " danger" : ""}`}
      style={{ textAlign: "left", fontSize: 13, padding: "4px 8px" }}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
