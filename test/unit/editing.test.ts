import { describe, expect, it } from "vitest";
import {
  CLOSE_DOUBLE,
  CLOSE_SINGLE,
  ELLIPSIS,
  EM_DASH,
  EN_DASH,
  OPEN_DOUBLE,
  OPEN_SINGLE,
  caseSensitive,
  collapseWhitespace,
  curlQuotes,
  dialogueLine,
  findMatches,
  htmlToMarkdown,
  normalizePasted,
  replaceAll,
  sceneBreak,
  smartPunctuation,
  togglePrefix,
  wrapSelection,
  type Edit,
} from "@/lib/editing";
import { parseBlocks } from "@/lib/markdown";

/**
 * §4.3's keybindings, measured as strings.
 *
 * The composer applies an `Edit` through the browser's undo stack and nothing
 * here can see that, so what these tests hold still is the other half: given a
 * body and a caret, exactly which characters change and where the caret lands.
 * That is the half a writer notices — a scene break that leaves three blank
 * lines, an apostrophe that curls the wrong way in "don't" — and it is the half
 * that has to keep working when the composer is refactored around it.
 */

/** Applies an edit the way the composer does, so a test can read the result. */
function apply(body: string, edit: Edit): { body: string; caret: number } {
  return {
    body: body.slice(0, edit.start) + edit.text + body.slice(edit.end),
    caret: edit.selectionStart,
  };
}

/** `|` marks the caret, `[…]` a selection. Reading tests is easier than counting. */
function at(marked: string): { body: string; from: number; to: number } {
  if (marked.includes("[")) {
    const from = marked.indexOf("[");
    const to = marked.indexOf("]") - 1;
    return { body: marked.replace("[", "").replace("]", ""), from, to };
  }
  return { body: marked.replace("|", ""), from: marked.indexOf("|"), to: marked.indexOf("|") };
}

describe("scene break — Mod+Enter", () => {
  it("puts the rule on its own line with one blank line either side", () => {
    const { body, from, to } = at("She closed the door.|");
    const out = apply(body, sceneBreak(body, from, to));
    expect(out.body).toBe("She closed the door.\n\n---\n\n");
    expect(out.caret).toBe(out.body.length);
  });

  it("renders as the ornament the reading surface draws", () => {
    const { body, from, to } = at("She closed the door.|");
    const out = apply(body, sceneBreak(body, from, to));
    expect(parseBlocks(out.body).map((b) => b.type)).toEqual(["p", "hr"]);
  });

  it("leaves off the leading blank line at the top of an empty document", () => {
    const out = apply("", sceneBreak("", 0, 0));
    expect(out.body).toBe("---\n\n");
    expect(out.caret).toBe(5);
  });

  it("collapses whatever run of blank lines the caret is sitting in", () => {
    const body = "One.\n\n\n\n";
    const out = apply(body, sceneBreak(body, body.length, body.length));
    expect(out.body).toBe("One.\n\n---\n\n");
  });

  it("is idempotent — pressing it twice in the same place leaves one break", () => {
    const first = apply("One.", sceneBreak("One.", 4, 4));
    const second = apply(first.body, sceneBreak(first.body, first.caret, first.caret));
    expect(second.body).toBe("One.\n\n---\n\n---\n\n");
    // The second break is a second break, not a doubled one: still exactly one
    // blank line between them, so the renderer sees two rules and no stray
    // paragraph of dashes.
    expect(parseBlocks(second.body).map((b) => b.type)).toEqual(["p", "hr", "hr"]);
  });

  it("splits a paragraph cleanly when the caret is inside one", () => {
    const { body, from, to } = at("Before. |After.");
    expect(apply(body, sceneBreak(body, from, to)).body).toBe("Before.\n\n---\n\nAfter.");
  });
});

describe("dialogue line — Mod+Shift+D", () => {
  it("breaks the paragraph and opens a quote with the caret inside it", () => {
    const { body, from, to } = at("He looked up.|");
    const out = apply(body, dialogueLine(body, from, to, OPEN_DOUBLE));
    expect(out.body).toBe(`He looked up.\n\n${OPEN_DOUBLE}`);
    expect(out.caret).toBe(out.body.length);
  });

  it("opens no paragraph break at the very start of a document", () => {
    expect(apply("", dialogueLine("", 0, 0, OPEN_DOUBLE)).body).toBe(OPEN_DOUBLE);
  });

  it("takes the writer's quote character, so prefs still hold", () => {
    const out = apply("Said.", dialogueLine("Said.", 5, 5, '"'));
    expect(out.body).toBe('Said.\n\n"');
  });

  it("leaves the text after the caret where it is", () => {
    const { body, from, to } = at("Ada waited.|\n\nThe door opened.");
    const out = apply(body, dialogueLine(body, from, to, OPEN_DOUBLE));
    expect(out.body).toBe(`Ada waited.\n\n${OPEN_DOUBLE}\n\nThe door opened.`);
  });
});

describe("smart punctuation", () => {
  const type = (marked: string, typed: string) => {
    const { body, from } = at(marked);
    const edit = smartPunctuation(body, from, typed);
    return edit ? apply(body, edit).body : null;
  };

  it("opens a double quote after a space and closes one after a word", () => {
    expect(type('She said, "|', '"')).toBe(`She said, ${OPEN_DOUBLE}`);
    expect(type('“Go home."|', '"')).toBe(`${OPEN_DOUBLE}Go home.${CLOSE_DOUBLE}`);
  });

  it("opens a quote after an opening bracket", () => {
    expect(type('("|', '"')).toBe(`(${OPEN_DOUBLE}`);
  });

  it("curls the apostrophe in don't closed, not open", () => {
    expect(type("don'|", "'")).toBe(`don${CLOSE_SINGLE}`);
    expect(type("'|", "'")).toBe(OPEN_SINGLE);
  });

  it("turns -- into an en dash and --- into an em dash mid-line", () => {
    expect(type("wait--|", "-")).toBe(`wait${EN_DASH}`);
    expect(type(`wait${EN_DASH}-|`, "-")).toBe(`wait${EM_DASH}`);
  });

  it("leaves a dash run that starts a line alone, so --- stays a scene break", () => {
    expect(type("One.\n\n--|", "-")).toBeNull();
    expect(type("One.\n\n---|", "-")).toBeNull();
    // And what it leaves alone really is a rule when it reaches the renderer.
    expect(parseBlocks("One.\n\n---").map((b) => b.type)).toEqual(["p", "hr"]);
  });

  it("turns three dots into an ellipsis and stops there", () => {
    expect(type("Well...|", ".")).toBe(`Well${ELLIPSIS}`);
    expect(type(`Well${ELLIPSIS}|`, ".")).toBeNull();
  });

  it("says nothing about ordinary characters", () => {
    expect(type("word|", "d")).toBeNull();
    expect(type("end.|", ".")).toBeNull();
  });

  it("replaces only the characters it is about", () => {
    const { body, from } = at("wait--|");
    const edit = smartPunctuation(body, from, "-");
    expect(edit).toEqual({ start: 4, end: 6, text: EN_DASH, selectionStart: 5, selectionEnd: 5 });
  });
});

describe("curly quotes over a block of text", () => {
  it("applies the same contextual rule a keystroke gets", () => {
    expect(curlQuotes(`"It isn't," she said, "mine."`)).toBe(
      `${OPEN_DOUBLE}It isn${CLOSE_SINGLE}t,${CLOSE_DOUBLE} she said, ${OPEN_DOUBLE}mine.${CLOSE_DOUBLE}`,
    );
  });

  it("leaves quotes that are already curly exactly as they are", () => {
    const already = `${OPEN_DOUBLE}Word.${CLOSE_DOUBLE}`;
    expect(curlQuotes(already)).toBe(already);
  });
});

describe("wrap and prefix", () => {
  it("wraps a selection and keeps the words selected", () => {
    const { body, from, to } = at("make [this] bold");
    const edit = wrapSelection(body, from, to, "**");
    const out = apply(body, edit);
    expect(out.body).toBe("make **this** bold");
    expect(body.slice(from, to)).toBe("this");
    expect(out.body.slice(edit.selectionStart, edit.selectionEnd)).toBe("this");
  });

  it("unwraps when the markers are outside the selection", () => {
    const { body, from, to } = at("make **[this]** bold");
    expect(apply(body, wrapSelection(body, from, to, "**")).body).toBe("make this bold");
  });

  it("unwraps when the markers are inside the selection", () => {
    const { body, from, to } = at("make [**this**] bold");
    expect(apply(body, wrapSelection(body, from, to, "**")).body).toBe("make this bold");
  });

  it("cycles a heading between levels and off again", () => {
    const family = /^#{1,6} +/;
    const one = apply("Chapter", togglePrefix("Chapter", 0, 0, "# ", family));
    expect(one.body).toBe("# Chapter");
    const two = apply(one.body, togglePrefix(one.body, 0, 0, "## ", family));
    expect(two.body).toBe("## Chapter");
    const off = apply(two.body, togglePrefix(two.body, 0, 0, "## ", family));
    expect(off.body).toBe("Chapter");
  });

  it("quotes every line the selection touches, and only those", () => {
    const body = "First.\nSecond.\nThird.";
    const out = apply(body, togglePrefix(body, 0, 10, "> ", /^> ?/));
    expect(out.body).toBe("> First.\n> Second.\nThird.");
  });

  it("adds rather than strips when only some of the lines carry the prefix", () => {
    const body = "> First.\nSecond.";
    expect(apply(body, togglePrefix(body, 0, body.length, "> ", /^> ?/)).body).toBe(
      "> First.\n> Second.",
    );
  });
});

describe("paste normalisation", () => {
  it("strips HTML and keeps emphasis as Markdown", () => {
    const html = "<p>She <strong>ran</strong> and <em>ran</em>.</p><p>Then stopped.</p>";
    expect(htmlToMarkdown(html).trim()).toBe("She **ran** and *ran*.\n\nThen stopped.");
  });

  it("keeps the bold Google Docs expresses as an inline style", () => {
    const html = '<span style="font-weight:700">Ada</span> waited.';
    expect(htmlToMarkdown(html)).toContain("**Ada**");
  });

  it("converts headings, quotes, breaks and list items", () => {
    const html = "<h2>One</h2><blockquote>A line</blockquote><ul><li>first</li><li>second</li></ul>";
    const out = collapseWhitespace(htmlToMarkdown(html));
    expect(out).toBe("## One\n\n> A line\n\n- first\n\n- second");
  });

  it("drops everything else — scripts, styles, attributes, tags", () => {
    const html = '<div class="x"><script>alert(1)</script><style>p{}</style>Word<img src="x">.</div>';
    expect(collapseWhitespace(htmlToMarkdown(html))).toBe("Word.");
  });

  it("decodes entities, including the ones Word writes", () => {
    expect(htmlToMarkdown("Tom&nbsp;&amp;&nbsp;Ada&mdash;&#8220;yes&#8221;")).toBe(
      `Tom ${"&"} Ada${EM_DASH}${OPEN_DOUBLE}yes${CLOSE_DOUBLE}`,
    );
  });

  it("cannot smuggle markup past the renderer, because the renderer escapes", () => {
    // The converter is a converter, not a sanitiser: what survives it is text,
    // and lib/markdown.ts escapes text. This is the invariant that lets the
    // whole paste path be a pure string function.
    const pasted = normalizePasted({ html: "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>", text: "" });
    const rendered = parseBlocks(pasted.text)
      .map((b) => ("html" in b ? b.html : ""))
      .join("");
    expect(rendered).not.toContain("<script>");
    expect(rendered).toContain("&lt;script&gt;");
  });

  it("collapses CRLF, blank-line stacks and the spaces a word processor pads with", () => {
    expect(collapseWhitespace("One.\r\n\r\n\r\n\r\nTwo. Three.  \r\n")).toBe(
      "One.\n\nTwo. Three.",
    );
  });

  it("counts the words it pasted and says whether anything was simplified", () => {
    const rich = normalizePasted({ html: "<p><b>Two</b> words</p>", text: "Two words" });
    expect(rich.words).toBe(2);
    expect(rich.simplified).toBe(true);

    const plain = normalizePasted({ html: "", text: "Two words" });
    expect(plain.text).toBe("Two words");
    expect(plain.simplified).toBe(false);
  });

  it("curls the quotes in pasted text unless the writer turned that off", () => {
    expect(normalizePasted({ text: `"Go."` }).text).toBe(`${OPEN_DOUBLE}Go.${CLOSE_DOUBLE}`);
    expect(normalizePasted({ text: `"Go."` }, { smartQuotes: false }).text).toBe(`"Go."`);
  });
});

describe("find and replace", () => {
  const body = "Ada walked. ada waited. Nevada.";

  it("is case-insensitive until the query says otherwise", () => {
    expect(caseSensitive("ada")).toBe(false);
    expect(caseSensitive("Ada")).toBe(true);
    expect(findMatches(body, "ada")).toEqual([0, 12, 27]);
    expect(findMatches(body, "Ada")).toEqual([0]);
  });

  it("counts overlapping-free matches in document order", () => {
    expect(findMatches("aaaa", "aa")).toEqual([0, 2]);
    expect(findMatches(body, "")).toEqual([]);
    expect(findMatches(body, "nothing")).toEqual([]);
  });

  it("renames a character without touching the word that contains her name", () => {
    // The whole reason the case rule is what it is: a lowercase replace-all
    // would have rewritten "Nevada" too.
    expect(replaceAll(body, "Ada", "Ida")).toEqual({ body: "Ida walked. ada waited. Nevada.", count: 1 });
  });

  it("returns the body untouched when there is nothing to replace", () => {
    expect(replaceAll(body, "zzz", "x")).toEqual({ body, count: 0 });
  });

  it("replaces every match when the query is lowercase", () => {
    expect(replaceAll("ada ada", "ada", "ida")).toEqual({ body: "ida ida", count: 2 });
  });
});
