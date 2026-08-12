import { describe, expect, it } from "vitest";
import {
  DRAFT_PREFIX,
  clearDraft,
  clearDraftIfMatches,
  draftKey,
  readDraft,
  recoverable,
  writeDraft,
  type DraftMirror,
  type StorageLike,
} from "@/lib/draft-store";

/**
 * §4.2's second tier, held still.
 *
 * There is no component tier in this suite yet (§5.1's tier 3 is not installed),
 * so the composer's timers and bars are not reachable from a test. The mirror is
 * the part of the three tiers that does not need a DOM — strings in, strings out
 * — and it is also the part that runs in the keystroke path, where a throw takes
 * the editor down. So the failure modes §4.2 names are exercised here against
 * stores built to fail in exactly those ways.
 */

/** A working store. */
function memory(seed: Record<string, string> = {}): StorageLike & { data: Map<string, string> } {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

/** Safari in a private window: reads fine, throws the moment you write. */
function full(seed: Record<string, string> = {}): StorageLike {
  const store = memory(seed);
  return {
    getItem: store.getItem,
    setItem: () => {
      throw new DOMException("QuotaExceededError");
    },
    removeItem: store.removeItem,
  };
}

const MIRROR: DraftMirror = { body: "the local words", title: "Chapter One", savedAt: 500, baseVersion: 3 };

describe("the localStorage mirror (§4.2)", () => {
  it("keys on the document, exactly as the spec names it", () => {
    expect(draftKey("d_abc")).toBe("inscription:draft:d_abc");
    expect(DRAFT_PREFIX).toBe("inscription:draft:");
  });

  it("round-trips a mirror", () => {
    const store = memory();
    expect(writeDraft(store, "d_one", MIRROR)).toBe(true);
    expect(readDraft(store, "d_one")).toEqual(MIRROR);
  });

  it("keeps documents apart", () => {
    const store = memory();
    writeDraft(store, "d_one", MIRROR);
    writeDraft(store, "d_two", { ...MIRROR, body: "another scene" });
    expect(readDraft(store, "d_one")?.body).toBe("the local words");
    expect(readDraft(store, "d_two")?.body).toBe("another scene");
    clearDraft(store, "d_one");
    expect(readDraft(store, "d_one")).toBeNull();
    expect(readDraft(store, "d_two")?.body).toBe("another scene");
  });

  it("says so rather than throwing when the quota is spent", () => {
    // The whole point: this call sits under a keystroke handler. An unhandled
    // DOMException here takes the editor down in order to report that the
    // *backup* failed.
    expect(() => writeDraft(full(), "d_one", MIRROR)).not.toThrow();
    expect(writeDraft(full(), "d_one", MIRROR)).toBe(false);
  });

  it("keeps the previous mirror when a write fails, rather than deleting it", () => {
    // This asserted the opposite until the data-loss hunt weighed the two
    // outcomes. Deleting on a quota failure was defended as "a mirror silently
    // older than the screen is worse than none" — but the predecessor is one
    // 300ms debounce old, while deleting it costs everything since the last
    // confirmed save. The staleness is not silent either: the recovery bar shows
    // the mirror's own timestamp, so the writer is offered a copy from a
    // specific moment and can judge it. Keep the older words.
    const data = new Map<string, string>();
    const store: StorageLike = {
      getItem: (k) => data.get(k) ?? null,
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: (k) => void data.delete(k),
    };
    data.set(draftKey("d_one"), JSON.stringify({ ...MIRROR, body: "an older paragraph" }));
    expect(writeDraft(store, "d_one", MIRROR)).toBe(false);
    expect(readDraft(store, "d_one")?.body).toBe("an older paragraph");
  });

  it("degrades to server-only when there is no store at all", () => {
    expect(writeDraft(null, "d_one", MIRROR)).toBe(false);
    expect(readDraft(null, "d_one")).toBeNull();
    expect(() => clearDraft(null, "d_one")).not.toThrow();
  });

  it("treats an unreadable or half-shaped entry as absent", () => {
    expect(readDraft(memory({ [draftKey("d_one")]: "{not json" }), "d_one")).toBeNull();
    expect(readDraft(memory({ [draftKey("d_one")]: "null" }), "d_one")).toBeNull();
    expect(readDraft(memory({ [draftKey("d_one")]: '{"body":"x"}' }), "d_one")).toBeNull();
    expect(
      readDraft(memory({ [draftKey("d_one")]: '{"body":"x","title":"y","savedAt":"1","baseVersion":0}' }), "d_one"),
    ).toBeNull();
  });
});

describe("what may be offered for recovery (§4.2)", () => {
  it("offers a mirror newer than the server row whose body differs", () => {
    expect(recoverable(MIRROR, { body: "the server words", updatedAt: 400 })).toEqual(MIRROR);
  });

  it("offers nothing when the bodies match, however new the mirror is", () => {
    // A bar offering text identical to what is on screen teaches the writer to
    // dismiss it unread, which is how it stops working on the day it matters.
    expect(recoverable(MIRROR, { body: MIRROR.body, updatedAt: 1 })).toBeNull();
  });

  it("offers nothing when the server row is newer", () => {
    expect(recoverable(MIRROR, { body: "the server words", updatedAt: 500 })).toBeNull();
    expect(recoverable(MIRROR, { body: "the server words", updatedAt: 900 })).toBeNull();
  });

  it("never deletes on a timestamp comparison — a mirror not offered is a mirror kept", () => {
    const store = memory();
    writeDraft(store, "d_one", MIRROR);
    expect(recoverable(readDraft(store, "d_one"), { body: "newer", updatedAt: 900 })).toBeNull();
    expect(readDraft(store, "d_one")).toEqual(MIRROR);
  });

  it("offers nothing when there is no mirror", () => {
    expect(recoverable(null, { body: "anything", updatedAt: 0 })).toBeNull();
  });
});

/**
 * Regressions from the data-loss hunt. Each of these failed before the fix
 * beside it, and each describes a way a writer's words went missing rather than
 * a way the code looked wrong.
 */
describe("what the data-loss hunt found", () => {
  const memory = (): StorageLike => {
    const data = new Map<string, string>();
    return {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    };
  };

  it("does not let one tab's save delete another tab's unsaved mirror", () => {
    // The key is per document, with no tab in it, so two windows on one chapter
    // share it. Window A has a paragraph whose save has not landed; window B
    // saves the same document. B's success must not retire A's only copy.
    const store = memory();
    writeDraft(store, "d_one", { ...MIRROR, body: "window A's unsaved paragraph" });

    clearDraftIfMatches(store, "d_one", { body: "what window B saved", title: MIRROR.title });

    expect(readDraft(store, "d_one")?.body).toBe("window A's unsaved paragraph");
  });

  it("retires the mirror when it does hold exactly the words that were saved", () => {
    const store = memory();
    writeDraft(store, "d_one", MIRROR);
    clearDraftIfMatches(store, "d_one", { body: MIRROR.body, title: MIRROR.title });
    expect(readDraft(store, "d_one")).toBeNull();
  });

  it("recovers on a device whose clock runs behind the server's", () => {
    // The comparison used to be savedAt > updatedAt: a browser stamp against a
    // database stamp. A laptop a few minutes slow failed it on every crash and
    // was silently offered no recovery at all, forever. `version` is issued by
    // the server and only ever climbs, so it answers the same question without
    // trusting either clock.
    const skewed: DraftMirror = { ...MIRROR, savedAt: 1_000, baseVersion: 7 };
    const server = { body: "the server words", updatedAt: 9_999_999, version: 7 };

    expect(recoverable(skewed, server)).toEqual(skewed);
  });

  it("still refuses a mirror typed on a version the server has moved past", () => {
    // Another device saved later. The server holds the newer text and this
    // mirror cannot say whether its keystrokes were ever committed.
    const stale: DraftMirror = { ...MIRROR, baseVersion: 4 };
    expect(recoverable(stale, { body: "newer", updatedAt: 0, version: 9 })).toBeNull();
  });

  it("falls back to timestamps for a mirror written before versions existed", () => {
    const old: DraftMirror = { ...MIRROR, savedAt: 900, baseVersion: 0 };
    expect(recoverable(old, { body: "server", updatedAt: 100, version: 3 })).toEqual(old);
    expect(recoverable(old, { body: "server", updatedAt: 1_000, version: 3 })).toBeNull();
  });
});
