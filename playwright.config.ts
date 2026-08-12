import { defineConfig, devices } from "@playwright/test";

/**
 * §5.1's tiers 4 and 5, standing on the production build rather than the dev
 * server.
 *
 * Dev serves different HTML — React's development build, its overlays, and no
 * minification — so a suite run against it proves things about a bundle nobody
 * ships. The cost is a build before the first test; the gain is that a console
 * error seen here is one a reader would have seen.
 *
 * The clock is pinned through the environment so anything recency-sensitive
 * renders the same on every run. `lib/db.ts`'s `now()` is the single seam that
 * reads it.
 */
const PORT = 3210;

export default defineConfig({
  testDir: "test/e2e",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? "list" : [["list"]],
  timeout: 30_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "setup",
      testMatch: /auth\.setup\.ts$/,
      use: { ...devices["Desktop Chrome"], channel: process.env.CI ? undefined : "chrome" },
    },
    {
      name: "e2e",
      dependencies: ["setup"],
      // The Chrome already on the machine, rather than Playwright's own
      // download. Set CI=1 (or run `npx playwright install chromium`) to use the
      // pinned build instead; this keeps the suite runnable without a 150MB
      // fetch, and it is the browser most readers actually have.
      use: { ...devices["Desktop Chrome"], channel: process.env.CI ? undefined : "chrome" },
      testIgnore: [/\.a11y\.spec\.ts$/, /auth\.setup\.ts$/],
    },
    {
      name: "a11y",
      dependencies: ["setup"],
      // The Chrome already on the machine, rather than Playwright's own
      // download. Set CI=1 (or run `npx playwright install chromium`) to use the
      // pinned build instead; this keeps the suite runnable without a 150MB
      // fetch, and it is the browser most readers actually have.
      use: { ...devices["Desktop Chrome"], channel: process.env.CI ? undefined : "chrome" },
      testMatch: /\.a11y\.spec\.ts$/,
    },
  ],
  webServer: {
    // Its own database, thrown away and reseeded each run.
    //
    // Sharing `data/inscription.db` with development was quietly wrong in both
    // directions: the suite signs in repeatedly and `lib/ratelimit.ts` is real,
    // so a run left the developer's own account locked out and the next run
    // failed at its first sign-in. And a suite that publishes and deletes should
    // not be editing the database someone is reading in another window.
    //
    // `TURSO_DATABASE_URL` is how `connectionUrl()` is pointed somewhere else; a
    // `file:` URL is as valid there as a remote one, and `npm run seed` fills a
    // fresh file with the same examples development uses.
    command:
      `rm -f data/e2e.db && npm run build && ` +
      `TURSO_DATABASE_URL=file:data/e2e.db npm run seed && ` +
      `TURSO_DATABASE_URL=file:data/e2e.db PORT=${PORT} npm run start`,
    port: PORT,
    reuseExistingServer: false,
    timeout: 240_000,
    env: {
      CRON_SECRET: "playwright-cron-secret",
    },
  },
});
