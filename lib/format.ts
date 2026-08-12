/**
 * `[[target|label]]` reads as its label, so that is what counts and what an
 * excerpt shows. `inline()` in lib/markdown.ts renders the same preference;
 * the two must agree or a piece's word count describes text nobody sees.
 */
const WIKI_LINK = /\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g;
const asShown = (_m: string, target: string, label?: string) => label ?? target;

export function countWords(text: string): number {
  const stripped = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(WIKI_LINK, asShown)
    .replace(/[#>*_`~\-]/g, " ");
  const m = stripped.trim().match(/\S+/g);
  return m ? m.length : 0;
}

export function readingMinutes(words: number): number {
  return Math.max(1, Math.round(words / 238));
}

export function commaNumber(n: number): string {
  return n.toLocaleString("en-US");
}

export function plural(n: number, word: string): string {
  return `${commaNumber(n)} ${word}${n === 1 ? "" : "s"}`;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Deterministic on the server and stable in the client — no locale drift. */
export function relativeTime(ts: number, ref = Date.now()): string {
  const d = ref - ts;
  if (d < MIN) return "just now";
  if (d < HOUR) return `${Math.floor(d / MIN)}m`;
  if (d < DAY) return `${Math.floor(d / HOUR)}h`;
  if (d < 2 * DAY) return "yesterday";
  if (d < 7 * DAY) return `${Math.floor(d / DAY)} days ago`;
  if (d < 14 * DAY) return "last week";
  if (d < 60 * DAY) return `${Math.floor(d / (7 * DAY))} weeks ago`;
  return absoluteDate(ts);
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function absoluteDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function excerpt(body: string, chars = 260): string {
  const flat = body
    .split(/\n{2,}/)
    .map((p) => p.replace(/^[#>\s*-]+/, "").trim())
    .find((p) => p.length > 0) ?? "";
  const clean = flat.replace(WIKI_LINK, asShown).replace(/[*_`]/g, "");
  return clean.length > chars ? clean.slice(0, chars).replace(/\s+\S*$/, "") + "…" : clean;
}

export const GENRES = [
  "Literary fiction",
  "Speculative",
  "Essay",
  "Memoir",
  "Serialized",
  "Poetry",
] as const;

export const REACTIONS = [
  { kind: "held", label: "Held me" },
  { kind: "beautiful", label: "Beautifully written" },
  { kind: "think", label: "Made me think" },
] as const;

/**
 * §2.5's report vocabulary. A slug so the queue can be read at a glance and
 * counted; the reporter's own words go in `detail` beside it. It lives here
 * with the other fixed vocabularies rather than in `app/actions.ts`, which is a
 * `"use server"` module and may export nothing but async functions.
 */
export const REPORT_REASONS = [
  { id: "harassment", label: "Harassment or abuse" },
  { id: "hate", label: "Hate speech" },
  { id: "violence", label: "Threats or violence" },
  { id: "minors", label: "Sexual content involving minors" },
  { id: "self-harm", label: "Self-harm" },
  { id: "spam", label: "Spam or scam" },
  { id: "other", label: "Something else" },
] as const;

/* ————— mentions (§2.4) ————— */

/**
 * `@handle` inside a remark, by exactly the grammar `createUser()` enforces on
 * a handle: two to twenty-four characters of letters, numbers, dot, dash and
 * underscore. The character before the `@` is captured rather than skipped so
 * an email address in a reply is not read as a mention of its domain.
 *
 * The grammar lives here, with the other shared vocabularies, because two very
 * different callers have to agree on it to the character. The server parses a
 * comment with `mentionHandles()` and resolves the results against real
 * accounts before it notifies anyone; the renderer calls `mentionSegments()`
 * with the set the server confirmed and links nothing outside it. A client that
 * parsed the text more generously could therefore only ever produce a handle
 * that is not in that set — which renders as the plain text it always was.
 */
const MENTION = /(^|[^A-Za-z0-9_@/])@([A-Za-z0-9._-]{2,24})/g;

/** A written `@name` reduced to the handle it could be, or "" if it is none.
    Trailing punctuation is dropped: "ask @mira." names mira, not "mira.". */
function candidateHandle(written: string): string {
  const clean = written.toLowerCase().replace(/[._-]+$/, "");
  return /^[a-z0-9._-]{2,24}$/.test(clean) ? clean : "";
}

/**
 * Every distinct handle a body could be naming, for the server to look up.
 *
 * The cap is the point of the `max`: one remark may address a few people, and
 * a remark listing two hundred handles is a broadcast rather than a mention.
 * Whatever is over the cap stays plain text and notifies nobody.
 */
export function mentionHandles(body: string, max = 12): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(MENTION)) {
    const handle = candidateHandle(m[2]);
    if (handle) out.add(handle);
    if (out.size >= max) break;
  }
  return [...out];
}

/** A run of body text, or a confirmed mention of a real account. */
export type MentionSegment = { text: string; handle?: undefined } | { handle: string; text?: undefined };

/**
 * Splits a body into text and mentions, linking only the handles in `known`.
 *
 * The result is rendered as React children — a string is a string and a mention
 * is a `<Link>` — so nothing here is ever interpolated into markup and the
 * escape-first rule in lib/markdown.ts is not involved. A body with no
 * confirmed mention comes back as a single text segment, which is the plain
 * paragraph it was before mentions existed.
 */
export function mentionSegments(body: string, known: readonly string[] = []): MentionSegment[] {
  if (!known.length) return body ? [{ text: body }] : [];
  const set = new Set(known);
  const out: MentionSegment[] = [];
  let cut = 0;
  for (const m of body.matchAll(MENTION)) {
    const handle = candidateHandle(m[2]);
    if (!set.has(handle)) continue;
    // `m.index` points at the character before the `@`, when there is one.
    const at = (m.index ?? 0) + m[1].length;
    if (at > cut) out.push({ text: body.slice(cut, at) });
    out.push({ handle });
    // The handle as written may carry trailing punctuation that is not part of
    // it; resuming at the handle's own length leaves that punctuation as text.
    cut = at + 1 + handle.length;
  }
  if (cut < body.length) out.push({ text: body.slice(cut) });
  return out;
}

/* ————— what a user's string is allowed to be (§2.5) ————— */

/**
 * Every string that reaches the database goes through `normalizeLine()` or
 * `normalizeBody()` first. Two reasons, and neither of them is escaping —
 * escaping happens at
 * render time in `lib/markdown.ts` and is a separate concern:
 *
 *   · Normalisation. Composed and decomposed forms of the same accented
 *     character are different strings to SQLite, so "café" saved from one
 *     keyboard would not equal "café" typed on another. NFC picks one.
 *   · A ceiling. A column with no cap is a column someone will put a megabyte
 *     in. The caps below are generous enough that no honest writer meets them
 *     and small enough that a script cannot fill the disk with one request.
 *
 * Control characters go too. They are invisible, they survive escaping, and a
 * title containing U+0000 or a right-to-left override is a title that renders
 * as something other than what it says.
 */
export const LIMITS = {
  handle: 24,
  bio: 500,
  title: 200,
  /** A whole piece. §5.2 runs a 100k-character body through the renderer; this
      leaves room for five of them before anyone is told no. */
  body: 500_000,
  note: 4_000,
  comment: 10_000,
  tag: 40,
  seriesTitle: 200,
  contentWarning: 140,
  reportDetail: 1_000,
  userAgent: 200,
  docTitle: 200,
} as const;

/** Everything invisible: C0 and C1 controls, and the bidirectional overrides
    that let a string render in an order it is not written in. Tab, newline and
    carriage return are handled by the two functions below rather than here. */
const INVISIBLE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/** A single-line field: a title, a handle, a tag, a content warning. Newlines
    become spaces rather than disappearing, so two words never fuse into one. */
export function normalizeLine(value: unknown, max: number): string {
  return String(value ?? "")
    .normalize("NFC")
    .replace(INVISIBLE, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim()
    .slice(0, max);
}

/**
 * A multi-line field: a piece, a comment, an author's note. Line endings are
 * normalised to `\n` — a CRLF body would otherwise measure and wrap
 * differently from the same text pasted from a different editor.
 *
 * `trim` is off for a draft in the editor. Autosave runs while someone is
 * typing, and stripping the blank line they just made room with would delete
 * their paragraph break every thirty seconds.
 */
export function normalizeBody(value: unknown, max: number, { trim = true } = {}): string {
  const clean = String(value ?? "")
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(INVISIBLE, "");
  return (trim ? clean.trim() : clean).slice(0, max);
}
