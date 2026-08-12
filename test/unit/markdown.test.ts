import { describe, expect, it } from "vitest";
import { inline, parseBlocks, wikiTargets } from "@/lib/markdown";

/**
 * The complete set of tags lib/markdown.ts is allowed to emit. It is a closed
 * set because the renderer escapes first and then inserts only its own literal
 * tags — so the honest invariant is not "no <script>" but "nothing except
 * these six", which no payload can widen.
 */
const ALLOWED_TAGS = new Set([
  "strong",
  "/strong",
  "em",
  "/em",
  "code",
  "/code",
  'span class="wikilink"',
  "/span",
]);

function assertNoRawHtml(html: string) {
  for (const [, tag] of html.matchAll(/<([^>]*)>/g)) {
    expect(ALLOWED_TAGS.has(tag), `renderer emitted an unexpected tag: <${tag}>`).toBe(true);
  }
}

function render(src: string): string {
  return parseBlocks(src)
    .map((b) => {
      if (b.type === "ul" || b.type === "ol") return b.items.join("\n");
      if (b.type === "hr") return "";
      return b.html;
    })
    .join("\n");
}

describe("escaping — AGENTS.md invariant: never allow raw HTML", () => {
  // §5.2's payload table. Each entry must survive as text, not as markup.
  const payloads: [name: string, src: string][] = [
    ["script tag", `<script>alert(1)</script>`],
    ["img onerror", `<img src=x onerror=alert(1)>`],
    ["javascript: url", `<a href="javascript:alert(1)">click</a>`],
    ["iframe", `<iframe src="https://evil.example"></iframe>`],
    ["svg onload", `<svg onload=alert(1)></svg>`],
    ["unclosed tag", `<div class="oops`],
    ["html entity", `&lt;script&gt;alert(1)&lt;/script&gt;`],
    ["ampersand entity", `&amp;&#60;script&#62;`],
    ["style tag", `<style>body{display:none}</style>`],
    ["comment escape", `<!-- --><script>alert(1)</script>`],
    ["attribute breakout", `" onmouseover="alert(1)`],
    ["nested emphasis", `**bold *and italic* together**`],
    ["mismatched emphasis", `*unclosed **also unclosed`],
    ["backtick code with markup", "`<script>alert(1)</script>`"],
    ["script inside heading", `# <script>alert(1)</script>`],
    ["script inside quote", `> <script>alert(1)</script>`],
    ["script inside list", `- <script>alert(1)</script>`],
    ["script inside wiki link", `[[<script>alert(1)</script>]]`],
    ["wiki link with label markup", `[[target|<img src=x onerror=alert(1)>]]`],
  ];

  for (const [name, src] of payloads) {
    it(`neutralises ${name}`, () => {
      const html = render(src);
      assertNoRawHtml(html);
      // The dangerous characters must arrive as entities, not as syntax.
      if (src.includes("<")) expect(html).toContain("&lt;");
      if (src.includes('"')) expect(html).toContain("&quot;");
      expect(html.toLowerCase()).not.toContain("<script");
      expect(html.toLowerCase()).not.toContain("<img");
      expect(html.toLowerCase()).not.toContain("<iframe");
    });
  }

  it("survives an oversized wiki link without hanging", () => {
    const src = `[[${"a".repeat(50_000)}]]`;
    const html = render(src);
    assertNoRawHtml(html);
    expect(html).toContain("wikilink");
  });

  it("handles a 100k-character body", () => {
    const src = Array.from({ length: 2_000 }, (_, i) => `Paragraph ${i} with <b>markup</b>.`).join(
      "\n\n",
    );
    expect(src.length).toBeGreaterThan(60_000);
    const blocks = parseBlocks(src);
    expect(blocks).toHaveLength(2_000);
    assertNoRawHtml(blocks.map((b) => ("html" in b ? b.html : "")).join("\n"));
  });

  it("escapes the four characters it claims to escape", () => {
    const [block] = parseBlocks(`a & b < c > d " e`);
    expect(block).toMatchObject({ type: "p", html: "a &amp; b &lt; c &gt; d &quot; e" });
  });

  it("escapes before applying inline rules, so markup cannot be reassembled", () => {
    // A payload that would produce a tag if inline ran before escaping.
    const html = render(`**<script>**`);
    expect(html).toBe("<strong>&lt;script&gt;</strong>");
  });
});

describe("block parsing", () => {
  it("parses the three heading levels", () => {
    expect(parseBlocks("# One\n\n## Two\n\n### Three")).toEqual([
      { type: "h", level: 1, html: "One" },
      { type: "h", level: 2, html: "Two" },
      { type: "h", level: 3, html: "Three" },
    ]);
  });

  it("does not treat four hashes as a heading", () => {
    expect(parseBlocks("#### Four")).toEqual([{ type: "p", html: "#### Four" }]);
  });

  it("joins wrapped lines into one paragraph and splits on a blank line", () => {
    expect(parseBlocks("one\ntwo\n\nthree")).toEqual([
      { type: "p", html: "one two" },
      { type: "p", html: "three" },
    ]);
  });

  it("recognises the three horizontal rule forms", () => {
    for (const rule of ["---", "***", "___", "-----"]) {
      expect(parseBlocks(rule)).toEqual([{ type: "hr" }]);
    }
  });

  it("collects consecutive quote lines into one blockquote", () => {
    expect(parseBlocks("> one\n> two\n\nafter")).toEqual([
      { type: "quote", html: "one two" },
      { type: "p", html: "after" },
    ]);
  });

  it("collects bullet and ordered lists", () => {
    expect(parseBlocks("- a\n- b")).toEqual([{ type: "ul", items: ["a", "b"] }]);
    expect(parseBlocks("1. a\n2. b")).toEqual([{ type: "ol", items: ["a", "b"] }]);
    expect(parseBlocks("1) a\n2) b")).toEqual([{ type: "ol", items: ["a", "b"] }]);
  });

  it("normalises CRLF and lone CR line endings", () => {
    expect(parseBlocks("one\r\n\r\ntwo")).toEqual([
      { type: "p", html: "one" },
      { type: "p", html: "two" },
    ]);
    expect(parseBlocks("one\r\rtwo")).toEqual([
      { type: "p", html: "one" },
      { type: "p", html: "two" },
    ]);
  });

  it("returns nothing for empty and whitespace-only input", () => {
    expect(parseBlocks("")).toEqual([]);
    expect(parseBlocks("   \n\n  \t ")).toEqual([]);
  });
});

describe("inline", () => {
  it("renders bold, italic and code", () => {
    expect(inline("**b**")).toBe("<strong>b</strong>");
    expect(inline("*i*")).toBe("<em>i</em>");
    expect(inline("`c`")).toBe("<code>c</code>");
  });

  it("renders a wiki link, using the label when one is given", () => {
    expect(inline("[[Target]]")).toBe(`<span class="wikilink">Target</span>`);
    expect(inline("[[Target|Shown]]")).toBe(`<span class="wikilink">Shown</span>`);
  });

  it("leaves an unclosed wiki link as text", () => {
    expect(inline("[[Target")).toBe("[[Target");
  });
});

describe("wikiTargets", () => {
  it("collects targets, de-duplicated, ignoring labels", () => {
    expect(wikiTargets("[[A]] and [[B|shown]] and [[A]]")).toEqual(["A", "B"]);
  });

  it("returns nothing when there are no links", () => {
    expect(wikiTargets("plain text")).toEqual([]);
  });
});
