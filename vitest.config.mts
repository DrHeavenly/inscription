import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  resolve: {
    alias: { "@": root },
  },
  // Next compiles JSX itself, so tsconfig keeps `jsx` at "preserve" and Vite
  // inherits it — which leaves any test that imports a page or a component
  // unable to parse. The automatic runtime is set here rather than in tsconfig,
  // where it would be the framework's business and not the runner's.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    // Unit and integration tiers are node-only. The component tier arrives with
    // its own jsdom project rather than forcing a browser environment on the
    // pure logic, which is most of what is worth testing here.
    environment: "node",
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    setupFiles: ["test/setup.ts"],
    // Integration tests each open their own libSQL file and swap the process
    // client; two of them sharing a process would fight over it.
    pool: "forks",
    fileParallelism: true,
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary", "html"],
      reportsDirectory: "coverage",
      include: ["lib/**/*.ts", "app/actions.ts"],
      exclude: ["lib/**/*.d.ts"],
      // A ratchet, sitting just under what the suite covers today so coverage
      // can only go up. §5.3 asked for 90% on lib/ — the pure logic, where
      // coverage means something — and a 60% overall floor; both are met, and
      // these numbers are what hold them there.
      thresholds: {
        lines: 92,
        functions: 93,
        statements: 90,
        branches: 82,
      },
    },
  },
});
