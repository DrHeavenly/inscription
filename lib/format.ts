export function countWords(text: string): number {
  const stripped = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, "$1")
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
  const clean = flat.replace(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, "$1").replace(/[*_`]/g, "");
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
