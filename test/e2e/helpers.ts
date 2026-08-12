import path from "node:path";
import type { ConsoleMessage, Page } from "@playwright/test";

export const SEEDED_PASSWORD = "writeslowly";

/** Where the one signed-in session is saved. Playwright forbids a spec importing
    another spec, so the path lives here with the other shared helpers. */
export const STATE = path.join(process.cwd(), "test-results", "auth-state.json");

/**
 * Collects everything the browser complains about while a test runs.
 *
 * A page that renders correctly and logs a React error is a page with a bug
 * somebody has decided to live with, so the suite reads the console rather than
 * only the DOM. Next's dev overlay is absent here — these tests run against the
 * production build — so anything caught is real.
 *
 * Two exclusions, both deliberate: a failed favicon request is noise from the
 * test environment, and React's "Download the React DevTools" notice is an info
 * message the framework prints on every page.
 */
const IGNORED = [
  /favicon/i,
  /Download the React DevTools/i,
];

export function watchConsole(page: Page): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  const record = (msg: ConsoleMessage) => {
    const text = msg.text();
    if (IGNORED.some((re) => re.test(text))) return;
    if (msg.type() === "error") errors.push(text);
    if (msg.type() === "warning") warnings.push(text);
  };

  page.on("console", record);
  page.on("pageerror", (err) => {
    if (!IGNORED.some((re) => re.test(err.message))) errors.push(`pageerror: ${err.message}`);
  });
  // The console text for a failed request does not name the request, so the URL
  // is taken from the response instead — otherwise a 404 on every page reads as
  // "Failed to load resource" and tells you nothing about which resource.
  page.on("response", (res) => {
    if (res.status() < 400) return;
    const url = res.url();
    if (IGNORED.some((re) => re.test(url))) return;
    errors.push(`${res.status()} ${url}`);
  });

  return { errors, warnings };
}

/** Signs in through the real form, which is also a test that the form works. */
export async function signIn(page: Page, handle: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel(/handle/i).fill(handle);
  await page.getByLabel(/password/i).fill(SEEDED_PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15_000 });
}
