import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import config from "@/next.config";

/**
 * §2.5: "Server Actions get Next's built-in origin check, but confirm it is not
 * disabled in `next.config.ts`."
 *
 * Next refuses a Server Action whose `Origin` does not match the host it is
 * being served from — the CSRF defence the whole "no REST API" architecture
 * leans on. It is on by default and there is exactly one way to widen it:
 * `experimental.serverActions.allowedOrigins`, which names hosts that may post
 * actions to this deployment. This test asserts nobody has.
 *
 * It reads the file as text as well as importing it, because a widened origin
 * list could be built at runtime from an environment variable and never appear
 * in the exported object under test conditions.
 */
describe("the Server Actions origin check", () => {
  const source = readFileSync(path.join(__dirname, "..", "..", "next.config.ts"), "utf8");

  it("is not widened in the exported config", () => {
    const experimental = (config as { experimental?: Record<string, unknown> }).experimental;
    const serverActions = experimental?.serverActions as
      | { allowedOrigins?: unknown; allowedForwardedHosts?: unknown }
      | undefined;
    expect(serverActions?.allowedOrigins).toBeUndefined();
    expect(serverActions?.allowedForwardedHosts).toBeUndefined();
  });

  it("is not widened anywhere in the file", () => {
    expect(source).not.toMatch(/allowedOrigins/);
    expect(source).not.toMatch(/allowedForwardedHosts/);
  });
});
