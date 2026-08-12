import { expect, test } from "@playwright/test";
import { STATE, watchConsole } from "./helpers";

/**
 * Every route, loaded in a real browser, with the console read.
 *
 * This tier exists because nothing below it can see a hydration mismatch, an
 * invalid DOM nesting, or a key warning: those are produced by React at runtime
 * and are invisible to a unit test, an integration test and a server log alike.
 */

const PUBLIC_ROUTES = ["/", "/login", "/search?q=road", "/search?q=road&in=text", "/u/mirevale"];
const PRIVATE_ROUTES = ["/write", "/library", "/library/history", "/notifications", "/studio", "/account"];

test.describe("public routes are clean in the console", () => {
  for (const route of PUBLIC_ROUTES) {
    test(`${route} logs nothing`, async ({ page }) => {
      const seen = watchConsole(page);
      await page.goto(route);
      await page.waitForLoadState("networkidle");
      expect(seen.errors, `console errors on ${route}`).toEqual([]);
      expect(seen.warnings, `console warnings on ${route}`).toEqual([]);
    });
  }
});

test.describe("signed-in routes are clean in the console", () => {
  // One sign-in for the whole block, reused as a saved session — see
  // auth.setup.ts for why signing in per test is the wrong shape here.
  test.use({ storageState: STATE });

  for (const route of PRIVATE_ROUTES) {
    test(`${route} logs nothing`, async ({ page }) => {
      const seen = watchConsole(page);
      await page.goto(route);
      await page.waitForLoadState("networkidle");
      expect(seen.errors, `console errors on ${route}`).toEqual([]);
      expect(seen.warnings, `console warnings on ${route}`).toEqual([]);
    });
  }
});

test("a story page is clean, including its reading beacon", async ({ page }) => {
  const seen = watchConsole(page);
  await page.goto("/");
  const first = page.locator("main a[href^='/s/']").first();
  await first.click();
  await page.waitForLoadState("networkidle");
  // The beacon mounts listeners and emits on a heartbeat; give it a scroll.
  await page.mouse.wheel(0, 1200);
  await page.waitForTimeout(500);
  expect(seen.errors).toEqual([]);
  expect(seen.warnings).toEqual([]);
});
