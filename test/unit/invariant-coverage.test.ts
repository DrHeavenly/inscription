import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * §3.8's ten invariants, and the audit that each one still has a named test.
 *
 * §3.8 does not say "the invariants hold"; it says **"Invariants, each a named
 * test."** That is a claim about the *suite*, and no assertion inside any one
 * test file can make it. A ranking invariant loses its test the ordinary way —
 * a file is split, a `describe` is renamed while its body is refactored, a
 * fixture is folded into a neighbour — and every remaining test still passes.
 * So the coverage is checked here, by reading the suite, rather than asserted in
 * a handoff note nobody can re-run.
 *
 * **What this proves and what it does not.** It proves that for each of the ten
 * there is a test whose *name* claims it, which is what makes the mapping
 * auditable: a reviewer can go straight from a number to a sentence to a body.
 * It cannot prove the body checks what the name says — nothing can — and it is
 * deliberately not a substitute for reading the test. What it catches is the
 * silent kind of loss: a number that stops being anybody's job.
 *
 * **How to satisfy it when it fails.** Write the test, and name it after the
 * invariant it is about — "§3.8 invariant 6 — …", or "invariants 2, 3, 4 and 10
 * over a seeded corpus". Do not rename an unrelated test to make this pass; the
 * audit is the cheapest part of the promise and the only worthless way to keep
 * it green.
 *
 * This file excludes itself from the scan, so the statements below cannot be
 * their own evidence.
 */

const TEST_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const SELF = "invariant-coverage.test.ts";

/** §3.8, verbatim, so a failure names the promise rather than an index. */
const INVARIANTS: Readonly<Record<number, string>> = Object.freeze({
  1: "rank() is deterministic: same inputs → same output, including tie order.",
  2: "No post appears twice in one session's pages (feed_seen honoured).",
  3: "No muted tag, muted author, or blocked user's post ever appears.",
  4: "No draft, no unlisted post, and no post with published_at IS NULL ever appears.",
  5: "At most 2 posts per author and 1 per series on any page.",
  6: "A reader mid-series sees part n+1 and never parts n+2…n+k.",
  7: "A reader who has never touched a series sees only part 1.",
  8: "trust = 0 reduces the output exactly to the cold ordering.",
  9: "Every returned row has a non-empty \"why\" reason.",
  10: "Ranking never surfaces the reader's own posts.",
});

function testFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...testFiles(full));
    else if (/\.test\.tsx?$/.test(entry.name) && entry.name !== SELF) out.push(full);
  }
  return out.sort();
}

type Named = { file: string; line: number; title: string; invariants: number[] };

/**
 * A `describe(…)` or `it(…)` title, and the invariant numbers it claims.
 *
 * Line-oriented because every title in this suite is written on the line of the
 * call that takes it, and a parser that went looking for the general case would
 * be a second TypeScript to maintain for no additional promise kept.
 */
function namedTests(file: string): Named[] {
  const out: Named[] = [];
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    const call = /^\s*(?:describe|it|test)(?:\.\w+)*\(\s*(["'`])((?:\\.|(?!\1).)*)\1/.exec(line);
    if (!call) return;
    const title = call[2];
    // "invariant 8", "invariants 6 and 7", "invariants 2, 3, 4 and 10".
    const claim = /invariants?\s+(\d+(?:\s*(?:,|and|,\s*and)\s*\d+)*)/i.exec(title);
    if (!claim) return;
    const numbers = (claim[1].match(/\d+/g) ?? []).map(Number);
    out.push({ file: path.relative(TEST_ROOT, file), line: i + 1, title, invariants: numbers });
  });
  return out;
}

const FILES = testFiles(TEST_ROOT);
const NAMED = FILES.flatMap(namedTests);

/** Invariant number → the named tests claiming it, for the failure message. */
const COVERAGE = new Map<number, Named[]>();
for (const named of NAMED) {
  for (const n of named.invariants) {
    const held = COVERAGE.get(n);
    if (held) held.push(named);
    else COVERAGE.set(n, [named]);
  }
}

function table(): string {
  return [...COVERAGE.keys()]
    .sort((a, b) => a - b)
    .map((n) => `  ${n}: ${COVERAGE.get(n)!.map((t) => `${t.file}:${t.line}`).join(", ")}`)
    .join("\n");
}

describe("§3.8 — every ranking invariant has a named test", () => {
  it("reads the whole suite, so an empty scan cannot pass as full coverage", () => {
    // The audit's own failure mode: a moved directory or a changed extension
    // makes `FILES` empty and every assertion below vacuously true.
    expect(FILES.length).toBeGreaterThan(30);
    expect(NAMED.length).toBeGreaterThan(10);
  });

  for (const [n, statement] of Object.entries(INVARIANTS)) {
    const number = Number(n);
    it(`covers §3.8's ${number}. ${statement}`, () => {
      const covering = COVERAGE.get(number) ?? [];
      expect(
        covering.length,
        `§3.8's invariant ${number} — "${statement}" — has no test whose name claims it.\n` +
          `Name the test after the invariant it is about. Coverage today:\n${table()}`,
      ).toBeGreaterThan(0);
    });
  }

  it("claims no invariant §3.8 does not have", () => {
    // A title reading "invariant 11" is a typo or a promise nobody wrote down,
    // and either way it is a number this audit would otherwise count as covered.
    const unknown = [...COVERAGE.keys()].filter((n) => !(n in INVARIANTS));
    expect(unknown, `named tests claim invariants outside §3.8: ${unknown.join(", ")}`).toEqual([]);
  });

  it("spreads the ten across the unit and the integration tier", () => {
    // Each invariant is a claim about `rank()`'s arithmetic *and* about the
    // rows a reader is actually handed, and the two can disagree — a pure-side
    // test cannot see a pool window and a fetched-side test cannot isolate a
    // term. So the suite owes several of them both, and owes every one of them
    // at least the tier where it can be decided.
    const tiers = (n: number) =>
      new Set((COVERAGE.get(n) ?? []).map((t) => t.file.split(path.sep)[0]));
    for (const n of Object.keys(INVARIANTS).map(Number)) {
      expect(tiers(n).has("integration"), `invariant ${n} is never checked end to end`).toBe(true);
    }
  });
});
