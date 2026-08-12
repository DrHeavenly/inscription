import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { all, run, __setNow } from "@/lib/db";
import { withTestDb } from "../helpers/db";

/**
 * §2.5's two controls where they differ most: at a URL.
 *
 * A block is hard and symmetric — the page itself 404s, both ways round. A mute
 * is soft and one-way — it empties the lists and leaves the link working. The
 * whole design lives in that difference, so every question here is asked of the
 * real page against a real database, and asked twice: once of the list the
 * piece should have left, once of the URL it should not have.
 *
 * `next/headers` is the only mock carrying behaviour — the cookie jar is how a
 * test says who is signed in — so `currentUser()` resolves the session out of
 * this database and the page's own `blockedBetween()` gate genuinely runs.
 * `@/app/prefs` is stubbed for the last section alone: a device-local reading
 * preference is the *input* to the veil, not a check the veil performs.
 */
const stub = vi.hoisted(() => ({ session: null as string | null }));

const nav = vi.hoisted(() => {
  class NotFound extends Error {}
  return { NotFound };
});

const pref = vi.hoisted(() => ({ warnings: "show" as "show" | "blur" }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      stub.session && name === "inscription_session" ? { name, value: stub.session } : undefined,
    set: () => {},
    delete: () => {},
  }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new nav.NotFound("not found");
  },
  redirect: () => {},
  usePathname: () => "/",
}));
vi.mock("@/app/prefs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/prefs")>();
  return {
    ...actual,
    // The provider reads localStorage in an effect, which a static render never
    // runs, so "blur" is unreachable through the real provider off a browser.
    usePrefs: () => ({
      prefs: {
        theme: "dusk",
        font: "var(--font-serif)",
        size: 16,
        lh: 1.8,
        writerFont: "var(--font-serif)",
        writerSize: 17,
        writerLh: 1.8,
        measure: 66,
        para: "spaced" as const,
        template: "novel" as const,
        importedName: null,
        importedData: null,
        warnings: pref.warnings,
      },
      set: () => {},
      fontStack: "var(--font-serif)",
      writerFontStack: "var(--font-serif)",
    }),
  };
});

const StoryPage = (await import("@/app/s/[id]/page")).default;
const CommentsPage = (await import("@/app/s/[id]/comments/page")).default;
const { ContentWarning, ContentWarningEyebrow, WarningVeil } = await import(
  "@/components/content-warning"
);
const { Prose } = await import("@/components/prose");
const { addComment, recordReading, submitReport, toggleBlock, toggleMute } = await import(
  "@/app/actions"
);
const { discover, feed } = await import("@/lib/posts");
const { BUCKETS } = await import("@/lib/ratelimit");

withTestDb();

const NOW = 1_700_000_000_000;
const FAR_FUTURE = 4_000_000_000_000;

let clock = NOW;

async function user(id: string) {
  await run(
    "INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?,?,?,?,?)",
    id, id, "x", "", 1,
  );
  await run(
    "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?)",
    `s_${id}`, id, 1, 1, FAR_FUTURE,
  );
}

const series = (id: string, authorId: string) =>
  run(
    "INSERT INTO series (id, author_id, title, description, created_at) VALUES (?,?,?,'',?)",
    id, authorId, `Series ${id}`, 1,
  );

async function post(
  id: string,
  authorId: string,
  {
    visibility = "public",
    seriesId = null as string | null,
    warning = "",
    spoilerSafe = 0,
  } = {},
) {
  await run(
    `INSERT INTO posts (id, author_id, series_id, part_no, title, body, note, genre, visibility,
                        content_warning, cw_spoiler_safe, comments_enabled, word_count,
                        published_at, created_at, updated_at)
     VALUES (?,?,?,1,?,?,'','fiction',?,?,?,1,900,?,1,1)`,
    id, authorId, seriesId, `Story ${id}`, "the body of the piece", visibility,
    warning, spoilerSafe, visibility === "draft" ? null : 1,
  );
}

const tag = (postId: string, value: string) =>
  run("INSERT INTO post_tags (post_id, tag) VALUES (?,?)", postId, value);

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

/** Every element the page decided to render, in document order. */
function elements(node: ReactNode, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) {
    for (const child of node) elements(child as ReactNode, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  out.push(node);
  return elements((node.props as { children?: ReactNode }).children, out);
}

const story = (id: string) => StoryPage({ params: Promise.resolve({ id }) });
const thread = (id: string) => CommentsPage({ params: Promise.resolve({ id }) });

/** Every string the page put on screen, which is enough to say whether a piece
    opened: a page that 404s never gets this far. */
function text(node: ReactNode, out: string[] = []): string[] {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) text(child as ReactNode, out);
    return out;
  }
  if (isValidElement(node)) return text((node.props as { children?: ReactNode }).children, out);
  return out;
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort();

beforeEach(async () => {
  stub.session = null;
  clock = NOW;
  __setNow(() => clock);
  pref.warnings = "show";
  await user("reader");
  await user("writer");
  await user("stranger");
});

describe("a block shuts the door, from both sides of it", () => {
  beforeEach(async () => {
    await post("theirs", "writer");
    await post("mine", "reader");
    stub.session = "s_reader";
    await toggleBlock("writer", "/u/writer");
  });

  it("404s the blocked writer's piece for the reader who filed the block", async () => {
    await expect(story("theirs")).rejects.toBeInstanceOf(nav.NotFound);
  });

  it("404s the blocker's piece for the writer, who filed nothing", async () => {
    // Symmetric in effect: whoever pressed the button, neither meets the other.
    stub.session = "s_writer";
    await expect(story("mine")).rejects.toBeInstanceOf(nav.NotFound);
  });

  it("404s the thread page too, both ways round", async () => {
    await expect(thread("theirs")).rejects.toBeInstanceOf(nav.NotFound);
    stub.session = "s_writer";
    await expect(thread("mine")).rejects.toBeInstanceOf(nav.NotFound);
  });

  it("leaves both pieces open to everyone else, signed in or out", async () => {
    stub.session = "s_stranger";
    expect(text(await story("theirs")).join(" ")).toContain("Story theirs");
    expect(text(await story("mine")).join(" ")).toContain("Story mine");
    stub.session = null;
    expect(text(await story("theirs")).join(" ")).toContain("Story theirs");
    expect(text(await thread("theirs")).join(" ")).toContain("Story theirs");
  });

  it("takes the reply away with the page", async () => {
    stub.session = "s_writer";
    const refused = await addComment({}, form({ postId: "mine", body: "still here" }));
    expect(refused.error).toBeTruthy();
    expect(await all("SELECT * FROM comments")).toEqual([]);
  });
});

describe("a mute is soft: gone from the lists, still there at its URL", () => {
  beforeEach(async () => {
    await series("s1", "writer");
    await post("byAuthor", "writer");
    await post("inSeries", "stranger", { seriesId: "s1" });
    await post("tagged", "stranger");
    await tag("tagged", "grimdark");
    stub.session = "s_reader";
  });

  it("drops a muted author from the feed and search and still opens their piece", async () => {
    await toggleMute("author", "writer", "/u/writer");

    // The list forgets it …
    expect(ids(await feed({ viewerId: "reader" }))).toEqual(["inSeries", "tagged"]);
    expect(ids(await discover("Story", "reader"))).toEqual(["inSeries", "tagged"]);
    // … and the URL does not. This is the whole difference from a block: the
    // reader asked for less of this writer in passing, not to be kept out.
    const page = await story("byAuthor");
    expect(text(page).join(" ")).toContain("Story byAuthor");
    // The piece itself, not just its furniture: the prose is handed to `Prose`
    // as a source rather than as children, so it is read off the element.
    const prose = elements(page).find((el) => el.type === Prose);
    expect((prose?.props as { source?: string })?.source).toBe("the body of the piece");
  });

  it("does the same for a muted series and a muted tag", async () => {
    await toggleMute("series", "s1", "/s/inSeries");
    await toggleMute("tag", "grimdark", "/s/tagged");

    expect(ids(await feed({ viewerId: "reader" }))).toEqual(["byAuthor"]);
    expect(text(await story("inSeries")).join(" ")).toContain("Story inSeries");
    expect(text(await story("tagged")).join(" ")).toContain("Story tagged");
  });

  it("leaves the thread page open, and the reply box in it working", async () => {
    await toggleMute("author", "writer", "/u/writer");
    expect(text(await thread("byAuthor")).join(" ")).toContain("Story byAuthor");
    const said = await addComment({}, form({ postId: "byAuthor", body: "a remark" }));
    expect(said.error).toBeUndefined();
    expect(await all("SELECT * FROM comments")).toHaveLength(1);
  });

  it("is one reader's filter and nobody else's", async () => {
    await toggleMute("author", "writer", "/u/writer");
    expect(ids(await feed({ viewerId: "stranger" }))).toEqual(["byAuthor", "inSeries", "tagged"]);
    expect(ids(await feed())).toEqual(["byAuthor", "inSeries", "tagged"]);
  });
});

describe("the content warning is above the title, and never the thing that is hidden", () => {
  beforeEach(async () => {
    await post("warned", "writer", { warning: "Drowning, at length." });
    stub.session = "s_reader";
  });

  it("puts the warning before the title on the page", async () => {
    const drawn = elements(await story("warned"));
    const warning = drawn.findIndex((el) => el.type === ContentWarning);
    const title = drawn.findIndex(
      (el) => el.type === "h1" && (el.props as { className?: string }).className === "story-title",
    );
    expect(warning).toBeGreaterThanOrEqual(0);
    expect(title).toBeGreaterThanOrEqual(0);
    // A warning read after the thing it warns about is not a warning.
    expect(warning).toBeLessThan(title);
    expect((drawn[warning].props as { warning: string }).warning).toBe("Drowning, at length.");
  });

  it("veils the prose and leaves the warning outside the veil", async () => {
    const drawn = elements(await story("warned"));
    const veil = drawn.find((el) => el.type === WarningVeil);
    expect(veil).toBeTruthy();
    expect((veil!.props as { warned: boolean }).warned).toBe(true);

    const inside = elements(veil as ReactNode);
    expect(inside.some((el) => el.type === Prose)).toBe(true);
    // The plate is a sibling of the veil, never a child of it — which is what
    // makes "the warning is never hidden" a fact about the markup.
    expect(inside.some((el) => el.type === ContentWarning)).toBe(false);
  });

  it("tells the veil there is nothing to veil on a piece with no warning", async () => {
    await post("quiet", "writer");
    const drawn = elements(await story("quiet"));
    const veil = drawn.find((el) => el.type === WarningVeil);
    expect((veil!.props as { warned: boolean }).warned).toBe(false);
    expect(ContentWarning({ warning: "" })).toBeNull();
  });

  it("shows the warning under either reading preference, and only blurs the prose", async () => {
    // What the page renders, in the page's own order: plate, then veil.
    const page = () =>
      renderToStaticMarkup(
        <div>
          <ContentWarning warning="Drowning, at length." />
          <WarningVeil warned>
            <p>the drowning</p>
          </WarningVeil>
        </div>,
      );

    pref.warnings = "show";
    const shown = page();
    expect(shown).toContain("Drowning, at length.");
    expect(shown).toContain("the drowning");
    expect(shown).not.toContain("cw-veil");

    pref.warnings = "blur";
    const blurred = page();
    // The warning is still legible, and outside the region marked hidden.
    expect(blurred).toContain("Drowning, at length.");
    expect(blurred.indexOf("Drowning, at length.")).toBeLessThan(blurred.indexOf("cw-veiled"));
    expect(blurred).toContain("cw-veiled");
    // The prose stays in the document — a blur is a preference, not a
    // permission, and a reader without JavaScript must still be able to read.
    expect(blurred).toContain("the drowning");
    expect(blurred).toContain("Tap to read");
  });

  it("gives a feed row the wording only when its author called it spoiler-safe", async () => {
    const safe = renderToStaticMarkup(
      <ContentWarningEyebrow warning="Drowning." spoilerSafe />,
    );
    expect(safe).toContain("Content warning · Drowning.");

    const unsafe = renderToStaticMarkup(
      <ContentWarningEyebrow warning="The narrator dies." spoilerSafe={false} />,
    );
    expect(unsafe).toContain("Content warning");
    expect(unsafe).not.toContain("The narrator dies.");

    expect(ContentWarningEyebrow({ warning: "", spoilerSafe: true })).toBeNull();
  });
});

describe("a block is checked before anything is written down", () => {
  it("records no reading between a blocked pair, and does for anyone else", async () => {
    await post("theirs", "writer");
    stub.session = "s_stranger";
    await recordReading({ postId: "theirs", depth: 1, dwellMs: 300_000, wordCount: 900 });
    expect(await all("SELECT * FROM reading_events")).toHaveLength(1);

    stub.session = "s_reader";
    await toggleBlock("writer", "/u/writer");
    await recordReading({ postId: "theirs", depth: 1, dwellMs: 300_000, wordCount: 900 });
    const events = await all<{ user_id: string }>("SELECT user_id FROM reading_events");
    expect(events.map((e) => e.user_id)).toEqual(["stranger"]);
    expect(await all("SELECT * FROM reading_progress WHERE user_id = 'reader'")).toEqual([]);
  });
});

describe("the rate limits limit, and then let go", () => {
  beforeEach(async () => {
    await post("p1", "writer");
    stub.session = "s_reader";
  });

  it("spends a reader's reply budget and refuses the one after it", async () => {
    for (let i = 0; i < BUCKETS.addComment.limit; i++) {
      const said = await addComment({}, form({ postId: "p1", body: `remark ${i}` }));
      expect(said.error).toBeUndefined();
    }
    const refused = await addComment({}, form({ postId: "p1", body: "one too many" }));
    expect(refused.error).toMatch(/^Too many attempts/);
    expect(await all("SELECT * FROM comments")).toHaveLength(BUCKETS.addComment.limit);
  });

  it("opens the door again in the next window", async () => {
    for (let i = 0; i < BUCKETS.addComment.limit + 1; i++) {
      await addComment({}, form({ postId: "p1", body: `remark ${i}` }));
    }
    clock = NOW + BUCKETS.addComment.windowMs;
    const said = await addComment({}, form({ postId: "p1", body: "later that evening" }));
    expect(said.error).toBeUndefined();
    expect(await all("SELECT * FROM comments")).toHaveLength(BUCKETS.addComment.limit + 1);
  });

  it("counts one person's replies against that person alone", async () => {
    for (let i = 0; i < BUCKETS.addComment.limit + 1; i++) {
      await addComment({}, form({ postId: "p1", body: `remark ${i}` }));
    }
    stub.session = "s_stranger";
    const said = await addComment({}, form({ postId: "p1", body: "my first" }));
    expect(said.error).toBeUndefined();
  });

  it("caps how much of a moderator's day one reporter can take", async () => {
    const budget = BUCKETS.report.limit;
    for (let i = 0; i <= budget; i++) await post(`r${i}`, "writer");
    for (let i = 0; i < budget; i++) {
      const filed = await submitReport({}, form({
        targetType: "post", targetId: `r${i}`, reason: "spam",
      }));
      expect(filed.message).toBeTruthy();
    }
    const refused = await submitReport({}, form({
      targetType: "post", targetId: `r${budget}`, reason: "spam",
    }));
    expect(refused.error).toMatch(/^Too many attempts/);
    expect(await all("SELECT * FROM reports")).toHaveLength(budget);

    clock = NOW + BUCKETS.report.windowMs;
    const later = await submitReport({}, form({
      targetType: "post", targetId: `r${budget}`, reason: "spam",
    }));
    expect(later.message).toBeTruthy();
  });

  it("tells the reported writer nothing, however many complaints are filed", async () => {
    await submitReport({}, form({ targetType: "post", targetId: "p1", reason: "spam" }));
    stub.session = "s_stranger";
    await submitReport({}, form({ targetType: "post", targetId: "p1", reason: "hate" }));
    await submitReport({}, form({ targetType: "user", targetId: "writer", reason: "spam" }));
    expect(await all("SELECT * FROM reports")).toHaveLength(3);
    expect(await all("SELECT * FROM notifications")).toEqual([]);
  });
});
