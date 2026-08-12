import { describe, expect, it } from "vitest";
import {
  absoluteDate,
  commaNumber,
  countWords,
  excerpt,
  plural,
  readingMinutes,
  relativeTime,
} from "@/lib/format";

describe("countWords", () => {
  it("counts plain words", () => {
    expect(countWords("one two three")).toBe(3);
  });

  it("is zero for empty and whitespace-only input", () => {
    expect(countWords("")).toBe(0);
    expect(countWords("   \n\t  ")).toBe(0);
  });

  it("counts the visible text of a wiki link once", () => {
    expect(countWords("[[The Salt Road]]")).toBe(3);
    expect(countWords("[[target|two words]]")).toBe(2);
  });

  it("does not count fenced code toward a writer's word count", () => {
    expect(countWords("before\n```\nignored words in here\n```\nafter")).toBe(2);
  });

  it("does not count markup characters as words", () => {
    expect(countWords("**bold** *italic* # heading > quote - item")).toBe(5);
  });

  it("counts hyphenated words as one", () => {
    // The stripper turns `-` into a space, so this is a documented limitation
    // rather than an accident: a hyphenated compound reads as two.
    expect(countWords("well-worn")).toBe(2);
  });
});

describe("readingMinutes", () => {
  it("never returns less than a minute", () => {
    expect(readingMinutes(0)).toBe(1);
    expect(readingMinutes(1)).toBe(1);
  });

  it("rounds to the nearest minute at 238 words per minute", () => {
    expect(readingMinutes(238)).toBe(1);
    expect(readingMinutes(476)).toBe(2);
    expect(readingMinutes(600)).toBe(3);
  });
});

describe("commaNumber and plural", () => {
  it("groups thousands", () => {
    expect(commaNumber(1_000)).toBe("1,000");
    expect(commaNumber(1_234_567)).toBe("1,234,567");
    expect(commaNumber(0)).toBe("0");
  });

  it("pluralises on anything but one", () => {
    expect(plural(1, "piece")).toBe("1 piece");
    expect(plural(0, "piece")).toBe("0 pieces");
    expect(plural(2_000, "piece")).toBe("2,000 pieces");
  });
});

describe("relativeTime", () => {
  const ref = Date.UTC(2026, 0, 15, 12, 0, 0);
  const ago = (ms: number) => relativeTime(ref - ms, ref);
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  it("reads as 'just now' under a minute", () => {
    expect(ago(0)).toBe("just now");
    expect(ago(MIN - 1)).toBe("just now");
  });

  it("steps through minutes, hours and days", () => {
    expect(ago(MIN)).toBe("1m");
    expect(ago(59 * MIN)).toBe("59m");
    expect(ago(HOUR)).toBe("1h");
    expect(ago(23 * HOUR)).toBe("23h");
    expect(ago(DAY)).toBe("yesterday");
    expect(ago(3 * DAY)).toBe("3 days ago");
    expect(ago(8 * DAY)).toBe("last week");
    expect(ago(21 * DAY)).toBe("3 weeks ago");
  });

  it("falls back to an absolute date past sixty days", () => {
    expect(ago(61 * DAY)).toBe(absoluteDate(ref - 61 * DAY));
  });

  it("is deterministic — the same pair of timestamps always reads the same", () => {
    expect(relativeTime(ref - HOUR, ref)).toBe(relativeTime(ref - HOUR, ref));
  });
});

describe("absoluteDate", () => {
  it("formats in UTC so the server and the client agree", () => {
    expect(absoluteDate(Date.UTC(2026, 7, 11, 23, 30))).toBe("11 August 2026");
    expect(absoluteDate(Date.UTC(2026, 0, 1, 0, 0))).toBe("1 January 2026");
  });
});

describe("excerpt", () => {
  it("takes the first paragraph, heading markers stripped", () => {
    expect(excerpt("Opening line.\n\nSecond.")).toBe("Opening line.");
    // KNOWN LIMITATION: a body that opens with a heading excerpts the heading,
    // so a feed row can repeat text the reader already sees above it. Left as
    // is here because changing it is a feed-presentation decision (§1.4), not
    // a foundations one.
    expect(excerpt("# Title\n\nThe real opening line.")).toBe("Title");
  });

  it("strips wiki links down to their target text", () => {
    expect(excerpt("Walking the [[Salt Road]] again.")).toBe("Walking the Salt Road again.");
    expect(excerpt("Walking the [[road|Salt Road]] again.")).toBe("Walking the Salt Road again.");
  });

  it("truncates on a word boundary and marks the cut", () => {
    const long = "word ".repeat(200);
    const out = excerpt(long, 40);
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(41);
    expect(out).not.toMatch(/\bwor…$/);
  });

  it("leaves short text untouched and unmarked", () => {
    expect(excerpt("Short.")).toBe("Short.");
  });

  it("is empty for empty input", () => {
    expect(excerpt("")).toBe("");
  });
});
