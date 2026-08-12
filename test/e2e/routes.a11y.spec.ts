import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { STATE } from "./helpers";

/** @axe-core/playwright is built against an older Playwright Page type, which
    has fewer methods than the one this project resolves. The cast is the seam
    between the two versions and nothing more. */
const axe = (page: Page) =>
  new AxeBuilder({ page: page as never }).withTags([
    "wcag2a",
    "wcag2aa",
    "wcag21a",
    "wcag21aa",
  ]);

/**
 * §5.1's tier 5: axe on every route, with zero serious or critical violations.
 *
 * Only serious and critical fail the build. Minor and moderate findings are
 * reported by axe but include judgement calls a rule cannot make well — the
 * point of a gate is that a red build means something is genuinely wrong, and a
 * gate that cries wolf gets disabled.
 */

const PUBLIC_ROUTES = ["/", "/login", "/search?q=road", "/u/mirevale"];
const PRIVATE_ROUTES = ["/write", "/library", "/notifications", "/studio", "/account"];

async function scan(page: Page, route: string) {
  await page.goto(route);
  await page.waitForLoadState("networkidle");
  const results = await axe(page).analyze();
  const blocking = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  const detail = blocking
    .map((v) => `${v.id} (${v.impact}) — ${v.help}\n    ${v.nodes.map((n) => n.target.join(" ")).join("\n    ")}`)
    .join("\n  ");
  expect(blocking, `${route}\n  ${detail}`).toEqual([]);
}

for (const route of PUBLIC_ROUTES) {
  test(`${route} has no serious axe violations`, async ({ page }) => {
    await scan(page, route);
  });
}

test.describe("signed in", () => {
  test.use({ storageState: STATE });
  for (const route of PRIVATE_ROUTES) {
    test(`${route} has no serious axe violations`, async ({ page }) => {
      await scan(page, route);
    });
  }
});

test("a story page has no serious axe violations", async ({ page }) => {
  await page.goto("/");
  await page.locator("main a[href^='/s/']").first().click();
  await page.waitForLoadState("networkidle");
  const results = await axe(page).analyze();
  const blocking = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(blocking.map((v) => v.id)).toEqual([]);
});
