import { defineConfig } from "vitest/config";
import base from "./vitest.source-base.config.ts";

// Backend suites keep the real Node globals and avoid loading the Svelte test runtime.
const backend = [
  "packages/kozane/src/{db,services,cli,lib/server,test-utils}/**/*.test.ts",
  "packages/kozane/src/routes/**/server.test.ts",
];

// Keep maxWorkers at the root so the CLI can override the local default for every project.
export const sourceProjects = [
  {
    extends: "./vitest.source-base.config.ts",
    test: { name: "node", environment: "node", include: backend },
  },
  {
    extends: "./vitest.source-base.config.ts",
    test: {
      name: "dom",
      environment: "jsdom",
      include: ["packages/kozane/src/**/*.test.ts", "packages/client/tests/**/*.test.ts"],
      exclude: backend,
      setupFiles: ["packages/kozane/src/test-utils/setup.ts"],
    },
  },
];

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    maxWorkers: 4,
    projects: sourceProjects,
    coverage: {
      provider: "v8",
      include: [
        "packages/kozane/src/**/*.{ts,svelte}",
        "packages/client/src/**/*.{ts,svelte}",
        "packages/core/src/**/*.ts",
      ],
      // Coverage thresholds apply only to files outside the exclusions below.
      //
      // - Svelte components have component and browser tests, but this V8 setup does not
      // attribute their compiled coverage to the source files.
      // - CLI commands run in subprocess tests. This process's coverage does not measure their
      // execution.
      exclude: [
        // Test infrastructure
        "packages/kozane/src/test-utils/**",
        "packages/kozane/src/app.d.ts",
        // CLI subprocess coverage is not collected by this process.
        "packages/kozane/src/cli/index.ts",
        "packages/kozane/src/cli/commands/**",
        // `spec.test.ts` checks the command tree. Action handlers run in CLI subprocess tests.
        "packages/kozane/src/cli/program.ts",
        // Split command registration retains that subprocess-only wiring exclusion.
        // Keep program/parsers.ts measured and directly tested.
        "packages/kozane/src/cli/program/{board,cards,data,structure,workspace}.ts",
        // Filesystem discovery and configuration require isolated CLI integration coverage.
        "packages/kozane/src/cli/lib/config.ts",
        "packages/kozane/src/cli/lib/workspace.ts",
        "packages/kozane/src/cli/lib/taskspace-scan.ts",
        // Workspace setup and failure exits are exercised by CLI subprocess tests.
        "packages/kozane/src/cli/lib/workspace-command.ts",
        // Database setup and schema declarations.
        "packages/kozane/src/db/internal/**",
        "packages/kozane/src/db/client.ts",
        "packages/kozane/src/db/schema.ts",
        "packages/core/src/schema.ts",
        // SvelteKit module wiring.
        "packages/kozane/src/lib/index.ts",
        // Mounts the config page in the browser. `App.test.ts` renders the app itself.
        "packages/kozane/src/config-editor/main.ts",
        // Exclude both page and layout server modules, which require integration coverage.
        "packages/kozane/src/routes/**/*page.server.ts",
        "packages/kozane/src/routes/**/*layout.server.ts",
        // Exclude route and shared Svelte components because this V8 setup does not measure
        // their source coverage.
        "packages/kozane/src/**/*.svelte",
        "packages/client/src/**/*.svelte",
        "packages/client/src/styles/generated/**",
      ],
      reporter: ["text", "html", "lcov"],
      thresholds: {
        lines: 85,
        functions: 85,
        branches: 75,
        statements: 85,
      },
    },
  },
});
