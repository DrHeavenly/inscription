import { describe, expect, it } from "vitest";
import { REVISION_MIN_DIFF, bodyDistance } from "@/lib/revisions";

/**
 * The measure behind §4.3's 200-character gate.
 *
 * It is deliberately not an edit distance: it is the width of the region
 * between the longest common prefix and the longest common suffix, which is a
 * *lower* bound on the real distance. That is the right direction to be wrong
 * in — it never claims more change than there was, so the gate never fires
 * early and a document never accumulates a revision per keystroke.
 */
describe("bodyDistance", () => {
  it("is zero for identical bodies and for two empty ones", () => {
    expect(bodyDistance("", "")).toBe(0);
    expect(bodyDistance("a scene", "a scene")).toBe(0);
  });

  it("counts an insertion as its own length, wherever it lands", () => {
    const added = "x".repeat(240);
    expect(bodyDistance("", added)).toBe(240);
    expect(bodyDistance("head tail", `head ${added}tail`)).toBe(240);
    expect(bodyDistance("head tail", `${added}head tail`)).toBe(240);
    expect(bodyDistance("head tail", `head tail${added}`)).toBe(240);
  });

  it("is symmetric, so a deletion costs what the insertion cost", () => {
    const long = `a ${"word ".repeat(80)}b`;
    expect(bodyDistance(long, "a b")).toBe(bodyDistance("a b", long));
  });

  it("counts a replacement as the wider of the two sides", () => {
    expect(bodyDistance("start MIDDLE end", "start A end")).toBe(6);
    expect(bodyDistance("start A end", "start MIDDLE end")).toBe(6);
  });

  it("is not fooled by a body that repeats itself at both ends", () => {
    // The prefix and suffix scans must not overlap and double-count.
    expect(bodyDistance("aaaa", "aa")).toBe(2);
    expect(bodyDistance("aaaa", "aaaa")).toBe(0);
  });

  it("puts a paragraph of ordinary prose over the gate and a typo under it", () => {
    const paragraph =
      "She had gone down to the water before dawn, the way she always did when a scene " +
      "would not come, and stood there long enough for the cold to reach her hands. " +
      "Nothing about the morning was different. That was the part she would remember.";
    expect(paragraph.length).toBeGreaterThan(REVISION_MIN_DIFF);
    expect(bodyDistance("", paragraph)).toBeGreaterThan(REVISION_MIN_DIFF);
    expect(bodyDistance(paragraph, paragraph.replace("cold", "chill"))).toBeLessThan(
      REVISION_MIN_DIFF,
    );
  });
});
