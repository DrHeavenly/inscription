import { one, run } from "./db";

/**
 * The preferences that belong to an account rather than to a browser.
 *
 * `app/prefs.tsx` is the other half and the larger one: type size, measure,
 * theme, the warnings veil — everything about how a page *looks*, kept in
 * `localStorage` because `AGENTS.md` makes formatting device-local. This file
 * holds the ones that decide what a page *contains*, which cannot live in the
 * browser: §3.7 says the feed tab persists, and a tab restored after hydration
 * would mean the server rendered one feed and the client replaced it with
 * another, which is a flash of somebody else's reading.
 *
 * The table is `prefs (user_id, json)`, from migration 0001, and this module is
 * its only reader and writer. It is a JSON blob rather than a column per
 * setting on purpose: a preference is a small piece of taste, not a fact the
 * database has to be able to query, and a new one should not need a migration.
 * Everything read out of it is therefore checked on the way out — a blob is
 * still input once it has been through a browser.
 */

/** §3.7's three tabs. `top` is not among them: it is a sort the reader asks for
    by name, not a tab the feed remembers them in. */
export const FEED_TABS = ["foryou", "following", "latest"] as const;

export type FeedTab = (typeof FEED_TABS)[number];

export function isFeedTab(value: unknown): value is FeedTab {
  return typeof value === "string" && (FEED_TABS as readonly string[]).includes(value);
}

type PrefsBlob = Record<string, unknown>;

async function readPrefs(userId: string): Promise<PrefsBlob> {
  const row = await one<{ json: string }>("SELECT json FROM prefs WHERE user_id = ?", userId);
  if (!row?.json) return {};
  try {
    const parsed: unknown = JSON.parse(row.json);
    // A blob that is not an object — `null`, an array, a number someone wrote
    // by hand — is not a preference set, and treating it as one would let the
    // patch below turn it into something stranger still.
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as PrefsBlob)
      : {};
  } catch {
    return {};
  }
}

/** The tab this reader last chose, or null if they have not chosen one. */
export async function storedFeedTab(userId: string): Promise<FeedTab | null> {
  const prefs = await readPrefs(userId);
  return isFeedTab(prefs.feedTab) ? prefs.feedTab : null;
}

/**
 * Remember a tab. The row is read, patched and written rather than replaced, so
 * that a preference this build has never heard of survives a reader changing
 * one it has.
 */
export async function storeFeedTab(userId: string, tab: FeedTab): Promise<void> {
  const next = { ...(await readPrefs(userId)), feedTab: tab };
  await run(
    `INSERT INTO prefs (user_id, json) VALUES (?, ?)
     ON CONFLICT(user_id) DO UPDATE SET json = excluded.json`,
    userId,
    JSON.stringify(next),
  );
}
