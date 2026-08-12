import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ALWAYS, and, isMuteKind, notBlocked, notMuted, postScope } from "@/lib/visibility";

/**
 * The mechanism that keeps `lib/visibility.ts` the *only* definition of what a
 * reader may see.
 *
 * A filter implemented per surface is a filter that will be forgotten on the
 * next surface someone adds, and forgetting it is silent: the new page works,
 * looks right, and quietly shows a blocked person's writing to the reader who
 * blocked them. So the rule is checked mechanically. Every exported function in
 * the query modules that reads `posts` or `comments` must either compose a
 * scope from lib/visibility.ts or carry the word `unscoped:` with the reason,
 * in its own comment, where the next person reads it.
 *
 * If this test fails on a function you just wrote, the fix is one of two lines:
 * compose `postScope(viewerId)` into the WHERE, or write down why a URL is not
 * a list.
 */

const ROOT = path.join(__dirname, "..", "..");

/**
 * The modules that answer "what should this reader see" in SQL. A new one
 * belongs here the moment it queries `posts` or `comments`; the list is the
 * only thing that decides what gets checked, so leaving a module off it is the
 * one way to slip past this file.
 *
 * Known limitation, deliberately not papered over: the unit of the check is the
 * exported function, not the statement. A function that composes a scope into
 * one of its queries satisfies the regex for all of them, which is exactly how
 * `recentActivity()` came to list followers without a block filter while its
 * other two statements were scoped. A per-statement check would need a real
 * parser; until then the rule is that a function with more than one query is a
 * function to read rather than to trust this test about.
 */
const QUERY_MODULES = [
  "lib/posts.ts",
  "lib/library.ts",
  "lib/notifications.ts",
  "lib/series.ts",
  "lib/lists.ts",
  "lib/affinity.ts",
  "lib/post-stats.ts",
  "lib/candidates.ts",
];

// Every way a query in lib/ can reach content. Adding a new SQL fragment means
// adding it here too, or this scanner silently stops watching the query that
// uses it — which is precisely what happened when FEED_SELECT was introduced
// for the ranked feed and `feed()` dropped out of the scan unnoticed. The
// "passing vacuously" test below exists to catch exactly that.
const READS_CONTENT =
  /FROM posts|JOIN posts|FROM comments|JOIN comments|POST_SELECT|FEED_SELECT|joinPost\(|INBOX_FROM/;
const CARRIES_SCOPE = /postScope\(|commentScope\(|shelfScope\(|scope\.sql|unscoped:/;

/**
 * Splits a module into one chunk per exported function, with the doc comment
 * above each function attached to it rather than to the one before — which is
 * where an `unscoped:` annotation is actually written.
 *
 * A doc comment is the run of lines directly above the declaration, back to the
 * blank line that separates it from whatever precedes it. The walk only starts
 * when the line above really is the end of a comment, so a function with no
 * comment cannot absorb the tail of the one before it and pass on its scope.
 */
function exportedFunctions(source: string): { name: string; body: string }[] {
  const lines = source.split("\n");
  const starts: { name: string; line: number }[] = [];
  lines.forEach((text, i) => {
    const m = /^export (?:async )?function (\w+)/.exec(text);
    if (!m) return;
    let start = i;
    const above = lines[i - 1]?.trim() ?? "";
    if (above.endsWith("*/") || above.startsWith("//")) {
      while (start > 0 && lines[start - 1].trim() !== "") start--;
    }
    starts.push({ name: m[1], line: start });
  });
  return starts.map((s, i) => ({
    name: s.name,
    body: lines.slice(s.line, starts[i + 1]?.line ?? lines.length).join("\n"),
  }));
}

describe("the visibility seam is composed, not remembered", () => {
  for (const file of QUERY_MODULES) {
    const source = readFileSync(path.join(ROOT, file), "utf8");
    const functions = exportedFunctions(source);

    it(`${file} has exported query functions to check`, () => {
      expect(functions.length).toBeGreaterThan(3);
    });

    for (const fn of functions.filter((f) => READS_CONTENT.test(f.body))) {
      it(`${file}: ${fn.name}() scopes to the reader, or says why not`, () => {
        expect(
          CARRIES_SCOPE.test(fn.body),
          `${fn.name}() in ${file} queries posts or comments without composing a scope from ` +
            `lib/visibility.ts. Add postScope(viewerId) / commentScope(viewerId) to its WHERE, ` +
            `or annotate the function with "unscoped:" and the reason a URL is not a list.`,
        ).toBe(true);
      });
    }
  }

  it("checks something rather than passing vacuously", () => {
    const posts = readFileSync(path.join(ROOT, "lib/posts.ts"), "utf8");
    const checked = exportedFunctions(posts).filter((f) => READS_CONTENT.test(f.body));
    expect(checked.map((f) => f.name)).toEqual(
      expect.arrayContaining(["feed", "discover", "postsByAuthor", "commentTree"]),
    );
  });
});

describe("clause composition", () => {
  it("drops empty clauses and parenthesises the rest", () => {
    const clause = and(ALWAYS, { sql: "a = ?", params: [1] }, { sql: "b = ? OR c = ?", params: [2, 3] });
    expect(clause.sql).toBe("(a = ?) AND (b = ? OR c = ?)");
    expect(clause.params).toEqual([1, 2, 3]);
  });

  it("is the identity clause when there is nothing to say", () => {
    expect(and()).toEqual(ALWAYS);
    expect(and(ALWAYS, ALWAYS)).toEqual(ALWAYS);
  });

  it("asks nothing of the database for a signed-out reader", () => {
    expect(notBlocked(null, "p.author_id")).toEqual(ALWAYS);
    expect(notMuted(undefined)).toEqual(ALWAYS);
    const scope = postScope(null);
    expect(scope.params).toEqual([]);
    expect(scope.sql).toContain("visibility = 'public'");
  });

  it("counts one parameter per ? in the fragment it produces", () => {
    const scope = postScope("reader");
    expect(scope.sql.split("?").length - 1).toBe(scope.params.length);
    const shelf = postScope("reader", { listing: "readable", mutes: false });
    expect(shelf.sql.split("?").length - 1).toBe(shelf.params.length);
  });

  it("names the three mute kinds and refuses anything else", () => {
    expect(isMuteKind("tag")).toBe(true);
    expect(isMuteKind("author")).toBe(true);
    expect(isMuteKind("series")).toBe(true);
    expect(isMuteKind("everything")).toBe(false);
  });
});
