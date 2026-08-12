import { expect, test } from "@playwright/test";
import { STATE } from "./helpers";

/**
 * The §1.8 items that could only ever be argued from CSS until a browser was
 * available, plus the editor behaviours a writer would notice first.
 */

const PUBLIC_ROUTES = ["/", "/login", "/search?q=road", "/u/mirevale"];
const PRIVATE_ROUTES = ["/write", "/library", "/notifications", "/studio", "/account"];

test.describe("§1.8: nothing scrolls sideways at 320px", () => {
  test.use({ viewport: { width: 320, height: 720 } });

  for (const route of PUBLIC_ROUTES) {
    test(`${route} fits 320px`, async ({ page }) => {
      await page.goto(route);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${route} overflows by ${overflow}px`).toBeLessThanOrEqual(0);
    });
  }

  test.describe("signed in", () => {
    test.use({ storageState: STATE });
    for (const route of PRIVATE_ROUTES) {
      test(`${route} fits 320px`, async ({ page }) => {
        await page.goto(route);
        await page.waitForLoadState("networkidle");
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `${route} overflows by ${overflow}px`).toBeLessThanOrEqual(0);
      });
    }
  });
});

test.describe("§1.7: reduced motion is honoured", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  test("no element animates or transitions", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    const moving = await page.evaluate(() => {
      const offenders: string[] = [];
      for (const el of Array.from(document.querySelectorAll("*")).slice(0, 4000)) {
        const s = getComputedStyle(el);
        const dur = (v: string) => v.split(",").some((d) => parseFloat(d) > 0.05);
        if (dur(s.transitionDuration) || dur(s.animationDuration)) {
          offenders.push(`${el.tagName.toLowerCase()}.${(el.className || "").toString().slice(0, 40)}`);
        }
      }
      return offenders.slice(0, 10);
    });
    expect(moving).toEqual([]);
  });
});

test.describe("the three themes each paint", () => {
  for (const theme of ["dusk", "paper", "oled"]) {
    test(`${theme} sets its own ground`, async ({ page }) => {
      await page.goto("/");
      await page.evaluate((t) => {
        localStorage.setItem("inscription:prefs", JSON.stringify({ theme: t }));
      }, theme);
      await page.reload();
      const [attr, bg] = await page.evaluate(() => [
        document.documentElement.getAttribute("data-theme"),
        getComputedStyle(document.body).backgroundColor,
      ]);
      expect(attr).toBe(theme);
      expect(bg).not.toBe("rgba(0, 0, 0, 0)");
    });
  }

  test("a stored theme from the old five migrates rather than falling back", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => {
      localStorage.setItem("inscription:prefs", JSON.stringify({ theme: "midnight" }));
    });
    await page.reload();
    // midnight was a dark theme, so it lands on dusk rather than on paper.
    expect(await page.evaluate(() => document.documentElement.getAttribute("data-theme"))).toBe("dusk");
  });
});

test.describe("the editor", () => {
  test.use({ storageState: STATE });

  test("Tab indents, Shift+Tab outdents, and Escape then Tab still leaves", async ({ page }) => {
    await page.goto("/write");
    const area = page.locator("textarea.writing-area");
    await area.click();
    await area.fill("");
    await page.keyboard.type("She turned back.");
    await page.keyboard.press("Home");
    await page.keyboard.press("Tab");
    expect(await area.inputValue()).toBe("  She turned back.");

    await page.keyboard.press("Shift+Tab");
    expect(await area.inputValue()).toBe("She turned back.");

    // The keyboard trap's way out: Escape arms it, the next Tab moves focus.
    await page.keyboard.press("Escape");
    await page.keyboard.press("Tab");
    expect(await area.evaluate((el) => el === document.activeElement)).toBe(false);
  });

  test("the writing surface has no focus ring drawn round the whole sheet", async ({ page }) => {
    await page.goto("/write");
    const area = page.locator("textarea.writing-area");
    await area.click();
    const outline = await area.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).toBe("none");
  });

  test("Mod+Enter inserts a scene break on its own line", async ({ page }) => {
    await page.goto("/write");
    const area = page.locator("textarea.writing-area");
    await area.click();
    await area.fill("");
    await page.keyboard.type("The door closed.");
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
    const value = await area.inputValue();
    expect(value).toMatch(/\n---\n/);
  });
});
