import { test as setup } from "@playwright/test";
import { STATE, signIn } from "./helpers";

/**
 * Signs in once and saves the session for every signed-in test to reuse.
 *
 * Not merely faster: `signIn` passes through `lib/ratelimit.ts`, so a suite that
 * signed in per test tripped the limiter partway down the list and failed the
 * rest. That was the limiter working — this is the shape of e2e that respects
 * it, and it means the suite exercises the app as a person does, with one
 * sign-in and a session afterwards.
 */
setup("sign in once", async ({ page }) => {
  await signIn(page, "mirevale");
  await page.context().storageState({ path: STATE });
});
