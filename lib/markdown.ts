/**
 * A deliberately small Markdown subset — the same set the text editor renders live:
 * headings, bold, italic, blockquote, bullet/ordered lists, horizontal rules,
 * and [[wiki links]]. No HTML passes through; everything is escaped first.
 */

export type Block =
  | { type: "h"; level: 1 | 2 | 3; html: string }
  | { type: "p"; html: string }
  | { type: "quote"; html: string }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] }
  | { type: "hr" };

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Inline pass. Input must already be HTML-escaped. */
export function inline(text: string): string {
  return text
    .replace(/\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g, (_m, target: string, label?: string) => {
      const shown = (label ?? target).trim();
      return `<span class="wikilink">${shown}</span>`;
    })
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/`([^`\n]+)`/g, "<code>$1</code>");
}

export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];

  const flushPara = () => {
    if (para.length) {
      blocks.push({ type: "p", html: inline(escapeHtml(para.join(" ").trim())) });
      para = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      flushPara();
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushPara();
      blocks.push({ type: "hr" });
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(trimmed);
    if (h) {
      flushPara();
      blocks.push({
        type: "h",
        level: h[1].length as 1 | 2 | 3,
        html: inline(escapeHtml(h[2].trim())),
      });
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      flushPara();
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        buf.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      i--;
      blocks.push({ type: "quote", html: inline(escapeHtml(buf.join(" "))) });
      continue;
    }
    if (/^[-*+]\s+/.test(trimmed)) {
      flushPara();
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(inline(escapeHtml(lines[i].trim().replace(/^[-*+]\s+/, ""))));
        i++;
      }
      i--;
      blocks.push({ type: "ul", items });
      continue;
    }
    if (/^\d+[.)]\s+/.test(trimmed)) {
      flushPara();
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(inline(escapeHtml(lines[i].trim().replace(/^\d+[.)]\s+/, ""))));
        i++;
      }
      i--;
      blocks.push({ type: "ol", items });
      continue;
    }
    para.push(trimmed);
  }
  flushPara();
  return blocks;
}

/** Extracts [[targets]] for the text editor's backlink index. */
export function wikiTargets(src: string): string[] {
  const out = new Set<string>();
  for (const m of src.matchAll(/\[\[([^\]|]+?)(?:\|[^\]]+?)?\]\]/g)) {
    out.add(m[1].trim());
  }
  return [...out];
}
