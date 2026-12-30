import { defineConfig } from "vitest/config";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import path from "path";
import { fileURLToPath } from "url";

// Use libsql's Node entry for in-memory SQLite tests. The browser condition is needed for
// Svelte but would select libsql's browser client.
const libsqlNodeEntry = fileURLToPath(
  new URL("./node_modules/@libsql/client/lib-esm/node.js", import.meta.url),
);

export default defineConfig({
  plugins: [
    svelte({
      compilerOptions: { runes: true },
    }),
  ],
  resolve: {
    conditions: ["browser"],
    // Setup and package tests must share the render registry that cleanup empties.
    dedupe: ["@testing-library/svelte"],
    alias: [
      ...["index", "ui", "board", "tags", "map", "editor", "testing", "host"].map((name) => ({
        find: new RegExp("^@kozane/client" + (name === "index" ? "" : "/" + name) + "$"),
        replacement: path.resolve("./packages/client/src/" + name + ".ts"),
      })),
      {
        find: "@kozane/client/base.css",
        replacement: path.resolve("./packages/client/src/styles/base.css"),
      },
      ...["index", "database", "schema", "services", "migrations", "recovery", "actions"].map(
        (name) => ({
          find: new RegExp("^@kozane/core" + (name === "index" ? "" : "/" + name) + "$"),
          replacement: path.resolve("./packages/core/src/" + name + ".ts"),
        }),
      ),
      ...Object.entries({
        $lib: path.resolve("./packages/kozane/src/lib"),
        // Mirror the route aliases from `svelte.config.js`.
        $db: path.resolve("./packages/kozane/src/db"),
        "styled-system": path.resolve("./styled-system"),
        "@libsql/client": libsqlNodeEntry,
        // Stub the virtual modules supplied by SvelteKit builds.
        "$app/paths": path.resolve("./packages/kozane/src/test-utils/app-paths.ts"),
        "$app/navigation": path.resolve("./packages/kozane/src/test-utils/app-navigation.ts"),
        "$app/environment": path.resolve("./packages/kozane/src/test-utils/app-environment.ts"),
        "$app/state": path.resolve("./packages/kozane/src/test-utils/app-state.ts"),
        "$app/forms": path.resolve("./packages/kozane/src/test-utils/app-forms.ts"),
      }).map(([find, replacement]) => ({ find, replacement })),
    ],
  },
  test: {
    // Bound each fork independently so CI's two coverage workers leave room for
    // Vite, native SQLite buffers and CLI subprocesses on the runner.
    execArgv: ["--max-old-space-size=768", "--expose-gc"],
    // Limit each test's runtime. This does not bound the whole run. Redirect output to a file
    // before filtering it so a consumer that exits early cannot leave the runner running
    // unattended.
    testTimeout: 10_000,
  },
});
