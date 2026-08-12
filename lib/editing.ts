/**
 * §4.3's fiction feature set, as text rather than as a component.
 *
 * Every keybinding in the editor is the same shape underneath: a body, a
 * selection, and one replacement that answers both. Writing that shape down
 * here — `Edit`, and a function per binding that returns one — is what lets the
 * composer stay a controlled `<textarea>` (resolved decision 4) and still gain
 * scene breaks, dialogue lines, smart punctuation and find-and-replace without
 * a document model. It also means the interesting half is testable in node: a
 * scene break inserted at the end of a paragraph is a string comparison, not a
 * DOM.
 *
 * Nothing in this file touches `document`, `window` or React. The one thing the
 * composer does with an `Edit` that this module cannot is *apply* it, which has
 * to go through the browser's own undo stack — see `applyEdit` in
 * `components/composer.tsx` for why that matters and how it is done.
 */

import { countWords } from "./format";

/**
 * A replacement, and where the caret ends up once it is in.
 *
 * The range is expressed against the body the caller passed in, so an `Edit` is
 * only valid for that exact string; the composer reads the textarea's own value
 * immediately before building one for precisely that reason.
 */
export type Edit = {
  start: number;
  end: number;
  text: string;
  selectionStart: number;
  selectionEnd: number;
};

/* ————— the curly set (§4.3, smart punctuation) ————— */

export const OPEN_DOUBLE = "“";
export const CLOSE_DOUBLE = "”";
export const OPEN_SINGLE = "‘";
export const CLOSE_SINGLE = "’";
export const EN_DASH = "–";
export const EM_DASH = "—";
export const ELLIPSIS = "…";

/**
 * What may stand to the left of an *opening* quote: nothing at all, whitespace,
 * an opening bracket, another opening quote, or a dash.
 *
 * This one character of context is the whole of the contextual rule §4.3 asks
 * for, and it is enough for the two cases that matter in fiction. The apostrophe
 * in `don't` follows `n`, which is not in this set, so it curls closed. The
 * quote in `("Go,` follows `(`, which is, so it curls open.
 */
const BEFORE_OPENING = new RegExp(`[\\s([{<${OPEN_SINGLE}${OPEN_DOUBLE}${EN_DASH}${EM_DASH}-]`);

/* ————— selection-preserving edits ————— */

/** The line the offset sits on, as a `[start, end)` pair over `body`. */
function lineRange(body: string, from: number, to: number): [number, number] {
  const start = body.lastIndexOf("\n", Math.max(0, from - 1)) + 1;
  const nl = body.indexOf("\n", to);
  return [start, nl === -1 ? body.length : nl];
}

/**
 * Bold, italic, and the link that wraps a label around a URL.
 *
 * It toggles rather than only wrapping: `Mod+B` on text that is already bold is
 * a request to stop being bold, and an editor that answers it with `****text****`
 * has made the writer clean up after a shortcut they used correctly. Both spellings
 * are recognised — the markers either side of the selection, and the markers
 * inside it — because which one a writer has selected depends on whether they
 * double-clicked the word or dragged across it.
 */
export function wrapSelection(
  body: string,
  from: number,
  to: number,
  before: string,
  after: string = before,
  fallback = "text",
): Edit {
  const outside = body.slice(from - before.length, from) === before && body.slice(to, to + after.length) === after;
  if (outside) {
    const inner = body.slice(from, to);
    return {
      start: from - before.length,
      end: to + after.length,
      text: inner,
      selectionStart: from - before.length,
      selectionEnd: from - before.length + inner.length,
    };
  }

  const selected = body.slice(from, to);
  if (
    selected.length > before.length + after.length &&
    selected.startsWith(before) &&
    selected.endsWith(after)
  ) {
    const inner = selected.slice(before.length, selected.length - after.length);
    return { start: from, end: to, text: inner, selectionStart: from, selectionEnd: from + inner.length };
  }

  const chosen = selected || fallback;
  const text = `${before}${chosen}${after}`;
  return {
    start: from,
    end: to,
    text,
    // The words, not the markers: whatever was wrapped stays selected so the
    // next keystroke replaces the placeholder or wraps again.
    selectionStart: from + before.length,
    selectionEnd: from + before.length + chosen.length,
  };
}

/**
 * Headings, blockquote and lists: a prefix on every line the selection touches.
 *
 * `family` is the set of prefixes this one belongs to, so `Mod+2` on a line that
 * is already `# ` replaces the marker instead of stacking a second one on it.
 * Pressing the same level again removes it, which is what makes `Mod+1/2/3` a
 * cycle rather than three one-way doors — and the toggle only fires when *every*
 * line in the range already carries the prefix, so extending a heading over a
 * paragraph adds to the paragraph rather than stripping the heading.
 */
export function togglePrefix(
  body: string,
  from: number,
  to: number,
  prefix: string,
  family: RegExp,
  fallback = "",
): Edit {
  const [start, end] = lineRange(body, from, to);
  const region = body.slice(start, end) || fallback;
  const lines = region.split("\n");
  const all = lines.every((line) => line.startsWith(prefix));
  const next = lines
    .map((line) => {
      const bare = line.replace(family, "");
      return all ? bare : `${prefix}${bare}`;
    })
    .join("\n");
  return {
    start,
    end,
    text: next,
    selectionStart: start,
    selectionEnd: start + next.length,
  };
}

/**
 * `Mod+Enter`. §4.3 calls it the single most-used key in a fiction editor, and
 * the reason it earns that is that a scene break is four keystrokes done wrong:
 * a blank line, three hyphens, another blank line, and the discipline to do it
 * the same way every time so the renderer sees a rule rather than a paragraph
 * that starts with dashes.
 *
 * So the rule is normalised on the way in. Whatever run of blank lines and
 * trailing spaces surrounds the caret collapses to exactly one blank line either
 * side, which means pressing it twice in the same place leaves one break rather
 * than two, and pressing it mid-paragraph splits the paragraph cleanly instead
 * of burying `---` inside a sentence. At the very top of a document there is
 * nothing to separate from, so the leading blank line is left off.
 */
export function sceneBreak(body: string, from: number, to: number): Edit {
  const head = body.slice(0, from).replace(/[ \t]+$/, "").replace(/\n+$/, "");
  const tail = body.slice(to);
  const trimmedTail = tail.replace(/^[ \t]+/, "").replace(/^\n+/, "");
  const lead = head.length ? "\n\n" : "";
  const text = `${lead}---\n\n`;
  const start = head.length;
  return {
    start,
    end: to + (tail.length - trimmedTail.length),
    text,
    selectionStart: start + text.length,
    selectionEnd: start + text.length,
  };
}

/**
 * `Mod+Shift+D`. A paragraph break and an opening quote, caret inside it.
 *
 * The quote character is the caller's, not this function's: a writer who turned
 * smart punctuation off in prefs asked for straight quotes everywhere, and a
 * binding that curled one anyway would be the single place their setting did not
 * hold.
 *
 * Only the text *before* the caret is touched. A dialogue line started in the
 * middle of a draft takes whatever follows it along on the same line, which is
 * what a writer inserting a line of speech into an existing scene means; nothing
 * after the caret is deleted or moved.
 */
export function dialogueLine(body: string, from: number, to: number, quote: string): Edit {
  const head = body.slice(0, from).replace(/[ \t]+$/, "").replace(/\n+$/, "");
  const lead = head.length ? "\n\n" : "";
  const text = `${lead}${quote}`;
  const start = head.length;
  return {
    start,
    end: to,
    text,
    selectionStart: start + text.length,
    selectionEnd: start + text.length,
  };
}

/**
 * Smart punctuation, one character at a time.
 *
 * `caret` is the position *after* the character that was just typed, and the
 * character itself is `typed` — this runs after the browser has already inserted
 * it, never instead of the insertion. That ordering is the whole reason a single
 * `Mod+Z` undoes an autocorrection: the typing is one entry on the browser's
 * undo stack and the correction is the next one, so the first undo puts the
 * straight quote back rather than deleting the word. See `applyEdit` in the
 * composer.
 *
 * `null` means leave it alone, which is most keystrokes.
 */
export function smartPunctuation(body: string, caret: number, typed: string): Edit | null {
  const prev = caret >= 2 ? body[caret - 2] : undefined;
  const at = (text: string, back: number): Edit => ({
    start: caret - back,
    end: caret,
    text,
    selectionStart: caret - back + text.length,
    selectionEnd: caret - back + text.length,
  });
  const opening = prev === undefined || BEFORE_OPENING.test(prev);

  if (typed === '"') return at(opening ? OPEN_DOUBLE : CLOSE_DOUBLE, 1);
  if (typed === "'") return at(opening ? OPEN_SINGLE : CLOSE_SINGLE, 1);

  if (typed === "-") {
    // `---` at the start of a line is a scene break and must survive being
    // typed by hand, so a dash run that begins a line is never touched. That
    // also leaves `- ` alone, which is how a list starts.
    const lineStart = body.lastIndexOf("\n", caret - 1) + 1;
    if (/^-+$/.test(body.slice(lineStart, caret))) return null;
    if (prev === "-") return at(EN_DASH, 2);
    // A third hyphen mid-line finishes the gesture the second one started. Left
    // alone it would read `–-`, which is neither dash and is exactly the sort of
    // debris a writer finds three chapters later.
    if (prev === EN_DASH) return at(EM_DASH, 2);
    return null;
  }

  if (typed === "." && body.slice(caret - 3, caret) === "...") return at(ELLIPSIS, 3);

  return null;
}

/**
 * The same rules, applied to a whole block of text rather than to a keystroke.
 *
 * Paste is the other way straight quotes get into a document, and a chapter
 * pasted from elsewhere that keeps its typewriter quotes while everything typed
 * around it curls is worse than either convention held consistently.
 */
export function curlQuotes(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== '"' && ch !== "'") {
      out += ch;
      continue;
    }
    const prev = out[out.length - 1];
    const opening = prev === undefined || BEFORE_OPENING.test(prev);
    out += ch === '"' ? (opening ? OPEN_DOUBLE : CLOSE_DOUBLE) : opening ? OPEN_SINGLE : CLOSE_SINGLE;
  }
  return out;
}

/* ————— paste (§4.3) ————— */

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: EN_DASH,
  mdash: EM_DASH,
  hellip: ELLIPSIS,
  lsquo: OPEN_SINGLE,
  rsquo: CLOSE_SINGLE,
  ldquo: OPEN_DOUBLE,
  rdquo: CLOSE_DOUBLE,
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/**
 * HTML to the Markdown subset, by hand and on purpose.
 *
 * The obvious implementation is `DOMParser` and a walk, and it is the wrong one
 * here for the same structural reason resolved decision 4 gives: the invariant
 * this repo holds is that no HTML document model exists on the writing side, and
 * `lib/markdown.ts` satisfies "never allow raw HTML" by escaping first rather
 * than by sanitising. A tag that survives this function is not a vulnerability —
 * it is text, and it will be escaped at render like any other text — so what is
 * needed is a *converter*, not a sanitiser, and a converter can be a pure
 * function that a node test can drive.
 *
 * What is kept: emphasis, headings, quotes, list items, rules and line breaks.
 * Everything else is dropped, which is what §4.3 means by "formatting
 * simplified" and what the hairline says out loud.
 */
export function htmlToMarkdown(html: string): string {
  let out = html.replace(/<!--[\s\S]*?-->/g, "");
  out = out.replace(/<(script|style|head|title)\b[\s\S]*?<\/\1>/gi, "");
  // Word and Google Docs express emphasis as an inline style on a span rather
  // than as <b> or <i>, so a paste that visibly had bold in it arrives with no
  // bold tag anywhere. These two run first, before the spans are stripped.
  out = out.replace(/<span[^>]*font-weight\s*:\s*(?:bold|[6-9]00)[^>]*>([\s\S]*?)<\/span>/gi, "**$1**");
  out = out.replace(/<span[^>]*font-style\s*:\s*italic[^>]*>([\s\S]*?)<\/span>/gi, "*$1*");
  out = out.replace(/<(b|strong)\b[^>]*>([\s\S]*?)<\/\1>/gi, "**$2**");
  out = out.replace(/<(i|em)\b[^>]*>([\s\S]*?)<\/\1>/gi, "*$2*");
  out = out.replace(/<br\s*\/?>/gi, "\n");
  out = out.replace(/<hr\s*\/?>/gi, "\n\n---\n\n");
  out = out.replace(/<li\b[^>]*>/gi, "\n- ");
  out = out.replace(/<h([1-6])\b[^>]*>/gi, (_m, n: string) => `\n\n${"#".repeat(Math.min(3, Number(n)))} `);
  out = out.replace(/<blockquote\b[^>]*>/gi, "\n\n> ");
  out = out.replace(/<\/(p|div|h[1-6]|blockquote|ul|ol|tr|li|section|article)>/gi, "\n\n");
  out = out.replace(/<[^>]*>/g, "");
  out = decodeEntities(out);
  // Emphasis that ended up wrapped around nothing, which is what a bold span
  // holding only a space becomes.
  out = out.replace(/\*\*(\s+)\*\*/g, "$1").replace(/(^|[^*])\*(\s+)\*(?!\*)/g, "$1$2");
  return out;
}

/** Line endings, the invisible spaces word processors use for kerning, and the
    stack of blank lines a paste from a paginated document arrives with. */
export function collapseWhitespace(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u00a0\u2007\u202f\u200b]/g, " ")
    .replace(/[\u2028\u2029]/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+|\n+$/g, "");
}

export type PastedText = {
  text: string;
  /** Whether anything was actually dropped or rewritten. A paste of plain prose
      that needed nothing said about it should not be told it was simplified. */
  simplified: boolean;
  words: number;
};

/**
 * §4.3's paste normalisation, entire.
 *
 * The HTML flavour of the clipboard is preferred when there is one, because it
 * is the only one that still knows which words were italic — the plain-text
 * flavour of a Word document has already thrown that away.
 */
export function normalizePasted(
  clipboard: { html?: string | null; text: string },
  { smartQuotes = true }: { smartQuotes?: boolean } = {},
): PastedText {
  const html = clipboard.html?.trim();
  const raw = html ? htmlToMarkdown(html) : clipboard.text;
  let text = collapseWhitespace(raw);
  if (smartQuotes) text = curlQuotes(text);
  return {
    text,
    simplified: Boolean(html) || text !== clipboard.text,
    words: countWords(text),
  };
}

/* ————— find and replace (§4.3) ————— */

/**
 * Case matters only when the writer says it does, by typing a capital.
 *
 * This is the convention from `rg` and vim, and it is here rather than as a
 * checkbox because of what replace-all does with the wrong answer. A
 * case-insensitive rename of a character from `Ada` to `Ida` also rewrites the
 * `ada` inside another word; a case-*sensitive* search for `ada` still finds the
 * lowercase ones a writer typing lowercase was looking for. One rule, no
 * control, and find and replace can never disagree about which matches exist.
 */
export function caseSensitive(query: string): boolean {
  return query !== query.toLowerCase();
}

/** Every match's start offset, in document order. */
export function findMatches(body: string, query: string): number[] {
  if (!query) return [];
  const sensitive = caseSensitive(query);
  const haystack = sensitive ? body : body.toLowerCase();
  const needle = sensitive ? query : query.toLowerCase();
  const out: number[] = [];
  let at = haystack.indexOf(needle);
  while (at !== -1) {
    out.push(at);
    at = haystack.indexOf(needle, at + needle.length);
  }
  return out;
}

/**
 * Replace-all as one string, so the composer can apply it as one edit and one
 * undo. Returns the count as well, because the confirmation §4.3 asks for is
 * only meaningful if it names a number.
 */
export function replaceAll(body: string, query: string, replacement: string): { body: string; count: number } {
  const starts = findMatches(body, query);
  if (starts.length === 0) return { body, count: 0 };
  let out = "";
  let cut = 0;
  for (const at of starts) {
    out += body.slice(cut, at) + replacement;
    cut = at + query.length;
  }
  return { body: out + body.slice(cut), count: starts.length };
}
