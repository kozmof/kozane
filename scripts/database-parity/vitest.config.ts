import { defineConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";
import { resolve } from "node:path";

const browser = process.env.KOZANE_DB_BROWSER === "1";
export default defineConfig({
  plugins: [
    {
      name: "wasm-database-test-fixture",
      enforce: "pre",
      resolveId(source) {
        if (source === "./driver.js")
          return resolve(`scripts/database-parity/${browser ? "browser" : "node"}-db.ts`);
        if (/test-utils\/db(?:\.js|\.ts)?$/.test(source))
          return resolve(`scripts/database-parity/${browser ? "browser" : "node"}-db.ts`);
        if (/\/(?:db\/)?tx(?:\.js|\.ts)?$/.test(source))
          return resolve("packages/core/src/database.ts");
      },
    },
  ],
  resolve: {
    alias: [
      ...["index", "database", "schema", "services", "migrations", "recovery", "actions"].map(
        (name) => ({
          find: new RegExp("^@kozane/core" + (name === "index" ? "" : "/" + name) + "$"),
          replacement: resolve(`packages/core/src/${name}.ts`),
        }),
      ),
    ],
  },
  test: {
    include: [
      "packages/kozane/src/services/action-connection.test.ts",
      "packages/kozane/src/services/action-projection.test.ts",
      "packages/kozane/src/services/action-row-codec.test.ts",
      "packages/kozane/src/services/action-restoration-plan.test.ts",
      "packages/kozane/src/db/api/**/*.test.ts",
      "packages/kozane/src/lib/server/action-history-image-capture.portable.test.ts",
      "packages/kozane/src/cli/lib/layer-move-action.test.ts",
      "packages/kozane/src/cli/lib/scope-action.test.ts",
      "packages/kozane/src/cli/lib/record-management-action.test.ts",
      "packages/kozane/src/cli/lib/inventory-transfer-action.test.ts",
      "packages/kozane/src/cli/lib/inventory-repair-action.test.ts",
      "packages/kozane/src/cli/lib/db-json/import-action.test.ts",
      "packages/kozane/src/cli/lib/taskspace-prune-action.test.ts",
      "packages/kozane/src/cli/lib/taskspace-reattach-action.test.ts",
      "packages/kozane/src/cli/lib/card-assignment-action.test.ts",
      "packages/kozane/src/cli/lib/card-change-action.test.ts",
      "packages/kozane/src/cli/lib/resource-create-action.test.ts",
      "packages/kozane/src/cli/lib/card-glue-action.test.ts",
      "packages/kozane/src/cli/lib/structure-action.test.ts",
      "packages/kozane/src/cli/lib/card-namespace-action.test.ts",
      "packages/kozane/src/cli/lib/namespace-action.test.ts",
      "packages/kozane/src/cli/lib/namespace-seed-action.test.ts",
      "packages/kozane/src/cli/lib/namespace-delete-action.test.ts",
      "packages/kozane/src/cli/lib/card-create-action.test.ts",
      "packages/kozane/src/cli/lib/card-batch-action.test.ts",
      "packages/kozane/src/cli/lib/card-delete-action.test.ts",
      "scripts/database-parity/*.test.ts",
    ],
    environment: "node",
    maxWorkers: browser ? 2 : 4,
    testTimeout: 30_000,
    ...(!browser
      ? { execArgv: ["--max-old-space-size=768", "--expose-gc", "--v8-pool-size=1"] }
      : {}),
    ...(browser
      ? {
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: "chromium" as const }],
            fileParallelism: true,
          },
        }
      : {}),
  },
});
