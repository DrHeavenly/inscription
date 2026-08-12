import { describe, expect, it } from "vitest";
import { mentionHandles, mentionSegments } from "@/lib/format";

/**
 * The mention grammar, which two very different callers share (§2.4).
 *
 * `mentionHandles()` is what the server looks up before it notifies anyone;
 * `mentionSegments()` is what the renderer draws, and it links only what it is
 * told is real. The pair is tested together because the failure that matters is
 * disagreement between them: a body the notifier reads as naming somebody but
 * the renderer draws as plain text, or worse, the reverse.
 */

describe("what counts as naming somebody", () => {
  it("finds a handle at the start, mid-sentence, and after punctuation", () => {
    expect(mentionHandles("@mira")).toEqual(["mira"]);
    expect(mentionHandles("ask @mira about it")).toEqual(["mira"]);
    expect(mentionHandles("(@mira)")).toEqual(["mira"]);
  });

  it("drops trailing punctuation rather than the handle", () => {
    expect(mentionHandles("thank you @mira.")).toEqual(["mira"]);
    expect(mentionHandles("@mira, @ivo-b: yes")).toEqual(["mira", "ivo-b"]);
  });

  it("lower-cases, because a handle is stored lower-cased", () => {
    expect(mentionHandles("@Mira and @MIRA")).toEqual(["mira"]);
  });

  it("does not read an email address as a mention of its domain", () => {
    expect(mentionHandles("write to mira@example.com")).toEqual([]);
  });

  it("refuses what could not be a handle at all", () => {
    // One character, and characters outside the handle grammar.
    expect(mentionHandles("@a @!! @")).toEqual([]);
  });

  it("stops at a ceiling, so one remark cannot address a crowd", () => {
    const many = Array.from({ length: 50 }, (_, i) => `@person${i}`).join(" ");
    expect(mentionHandles(many)).toHaveLength(12);
    expect(mentionHandles(many, 3)).toHaveLength(3);
  });
});

describe("what the renderer is allowed to link", () => {
  it("links only handles the server confirmed", () => {
    const segments = mentionSegments("@mira and @ghost are here", ["mira"]);
    expect(segments).toEqual([
      { handle: "mira" },
      { text: " and @ghost are here" },
    ]);
  });

  it("leaves a body with nothing confirmed exactly as it was", () => {
    expect(mentionSegments("@ghost wrote this", [])).toEqual([{ text: "@ghost wrote this" }]);
    expect(mentionSegments("@ghost wrote this", ["mira"])).toEqual([
      { text: "@ghost wrote this" },
    ]);
  });

  it("puts trailing punctuation back in the text, not in the link", () => {
    expect(mentionSegments("thanks @mira.", ["mira"])).toEqual([
      { text: "thanks " },
      { handle: "mira" },
      { text: "." },
    ]);
  });

  it("rejoins to the original text, so nothing is lost or duplicated", () => {
    const body = "@mira, tell @ivo-b that mira@example.com bounced. @mira again";
    const rebuilt = mentionSegments(body, ["mira", "ivo-b"])
      .map((s) => (s.handle ? `@${s.handle}` : s.text))
      .join("");
    expect(rebuilt).toBe(body);
  });
});
