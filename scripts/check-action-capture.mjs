/** Run the fixed capture gate without inherited adapter selection or test filters. */
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { balanceSourceSuites, readSourceTimings } from "./source-test-sequencer.mjs";

const repository = resolve(fileURLToPath(new URL("..", import.meta.url)));
export const captureSuites = Object.freeze([
  "packages/kozane/src/services/action-connection.test.ts",
  "packages/kozane/src/services/action-projection.test.ts",
  "packages/kozane/src/services/action-row-codec.test.ts",
  "packages/kozane/src/services/action-restoration-plan.test.ts",
  "packages/kozane/src/db/api/action-codec-compatibility.test.ts",
  "packages/kozane/src/db/api/action-execution.test.ts",
  "packages/kozane/src/db/api/action-replay.test.ts",
  "packages/kozane/src/db/api/action-composition.test.ts",
  "packages/kozane/src/db/api/action-contract-compatibility.test.ts",
  "packages/kozane/src/db/api/card-timestamp-migration.test.ts",
  "packages/kozane/src/db/api/recovery-action-history.test.ts",
  "packages/kozane/src/db/api/action-history-recovery-bundle.test.ts",
  "packages/kozane/src/db/api/action-history-archive-assets.test.ts",
  "packages/kozane/src/db/api/action-history-archives.test.ts",
  "packages/kozane/src/db/api/action-history-checkpoint-assets.test.ts",
  "packages/kozane/src/db/api/action-history-checkpoint-store.test.ts",
  "packages/kozane/src/db/api/action-history-checkpoint.test.ts",
  "packages/kozane/src/db/api/action-history-reader.test.ts",
  "packages/kozane/src/db/api/action-recording.test.ts",
  "packages/kozane/src/lib/server/action-history-image-capture.portable.test.ts",
  "packages/kozane/src/db/api/action-history-capture.test.ts",
  "packages/kozane/src/db/api/action-workspace-enrollment.test.ts",
  "packages/kozane/src/db/api/action-history-later.test.ts",
  "packages/kozane/src/db/api/action-history-writer.test.ts",
  "packages/kozane/src/db/api/action-history-schema.test.ts",
  "packages/kozane/src/db/api/local-recovery-installation.test.ts",
  "packages/kozane/src/db/api/shared-recovery-installation.test.ts",
  "packages/kozane/src/db/api/shared-only-recovery-installation.test.ts",
  "packages/kozane/src/db/api/action-capture.test.ts",
  "packages/kozane/src/db/api/action-capture-integration.test.ts",
  "packages/kozane/src/db/api/action-import-shared.test.ts",
  "packages/kozane/src/db/api/action-import-registry.test.ts",
  "packages/kozane/src/db/api/taskspace-label-action.test.ts",
  "packages/kozane/src/db/api/taskspace-action.test.ts",
  "packages/kozane/src/db/api/taskspace-removal-action.test.ts",
  "packages/kozane/src/db/api/managed-taskspace-removal-action.test.ts",
  "packages/kozane/src/db/api/managed-taskspace-creation-action.test.ts",
  "packages/kozane/src/db/api/taskspace-exact-creation-action.test.ts",
  "packages/kozane/src/db/api/layer-action.test.ts",
  "packages/kozane/src/db/api/partition-action.test.ts",
  "packages/kozane/src/db/api/warp-action.test.ts",
  "packages/kozane/src/db/api/inventory-action.test.ts",
  "packages/kozane/src/db/api/glue-action.test.ts",
  "packages/kozane/src/db/api/scope-action.test.ts",
  "packages/kozane/src/db/api/namespace-action.test.ts",
  "packages/kozane/src/db/api/card-placement-action.test.ts",
  "packages/kozane/src/db/api/card-namespace-action.test.ts",
  "packages/kozane/src/db/api/card-squash-action.test.ts",
  "packages/kozane/src/db/api/card-creation-action.test.ts",
  "packages/kozane/src/db/api/card-update-action.test.ts",
  "packages/kozane/src/db/api/card-deletion-action.test.ts",
  "packages/kozane/src/cli/lib/layer-move-action.test.ts",
  "packages/kozane/src/cli/lib/scope-action.test.ts",
  "packages/kozane/src/cli/lib/record-management-action.test.ts",
  "packages/kozane/src/cli/lib/inventory-transfer-action.test.ts",
  "packages/kozane/src/cli/lib/inventory-repair-action.test.ts",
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
  "packages/kozane/src/db/api/action-restoration.test.ts",
  "packages/kozane/src/db/api/action-restoration-receipts.test.ts",
  "packages/kozane/src/db/api/action-restoration-validation.test.ts",
  "packages/kozane/src/db/api/action-validation-preflight.test.ts",
  "packages/kozane/src/db/api/action-preparation-reentrancy.test.ts",
  "packages/kozane/src/db/api/local-recovery.test.ts",
  "packages/kozane/src/db/api/local-recovery-validation.test.ts",
  "packages/kozane/src/db/api/recovery-catalog-publication.test.ts",
  "packages/kozane/src/db/api/action-asset-history.test.ts",
  "packages/kozane/src/db/api/action-asset-publication.test.ts",
  "packages/kozane/src/db/api/action-epochs.test.ts",
  "packages/kozane/src/db/api/action-initialization.test.ts",
  "packages/kozane/src/db/api/recovery-checkpoint-capture.test.ts",
  "packages/kozane/src/db/api/image-upload.test.ts",
  "packages/kozane/src/db/api/image-upload-completion.test.ts",
  "packages/kozane/src/db/api/asset-manifest.test.ts",
  "packages/kozane/src/db/api/asset-manifest-publication.test.ts",
]);
export const browserCaptureShardCount = 4;
export function actionCapturePlan(adapter, environment = process.env, shard) {
  if (!["native", "wasm", "browser"].includes(adapter))
    throw new Error("Usage: check-action-capture.mjs <native | wasm | browser>");
  if (
    shard !== undefined &&
    (adapter !== "browser" ||
      !Number.isInteger(shard) ||
      shard < 1 ||
      shard > browserCaptureShardCount)
  )
    throw new Error("Usage: check-action-capture.mjs browser <1-4>");
  const parity = adapter !== "native";
  const inventory = [
    ...captureSuites,
    ...(parity ? ["scripts/database-parity/concurrency.test.ts"] : []),
  ];
  const files =
    shard === undefined
      ? inventory
      : balanceSourceSuites(
          inventory,
          browserCaptureShardCount,
          environment.KOZANE_BROWSER_TIMINGS
            ? readSourceTimings(environment.KOZANE_BROWSER_TIMINGS)
            : {},
          (file) => statSync(resolve(repository, file)).size,
          2,
        )[shard - 1];
  return {
    args: [
      resolve(repository, "node_modules/vitest/vitest.mjs"),
      "run",
      "--config",
      parity ? "scripts/database-parity/vitest.config.ts" : "vitest.source.config.ts",
      `--maxWorkers=${adapter === "wasm" ? 4 : adapter === "browser" ? 2 : 1}`,
      "--allowOnly=false",
      ...files,
    ],
    cwd: repository,
    env: {
      ...environment,
      UV_THREADPOOL_SIZE: environment.UV_THREADPOOL_SIZE ?? "1",
      TOKIO_WORKER_THREADS: environment.TOKIO_WORKER_THREADS ?? "1",
      KOZANE_DB_BROWSER: adapter === "browser" ? "1" : "0",
    },
  };
}
/** A successful process must also prove that every required file ran without skipped checks. */
export function verifyCaptureResults(report, adapter, shard, environment = {}) {
  const expected = actionCapturePlan(adapter, environment, shard)
    .args.filter((arg) => arg.endsWith(".test.ts"))
    .map((file) => resolve(repository, file));
  if (
    !report.success ||
    report.numFailedTests !== 0 ||
    report.numPassedTests < 1 ||
    report.numPendingTests > 0 ||
    report.numTodoTests > 0 ||
    !Array.isArray(report.testResults)
  )
    throw new Error("Capture gate did not complete every required check");
  const actual = report.testResults.map((suite) => resolve(suite.name));
  if (
    actual.length !== expected.length ||
    new Set(actual).size !== expected.length ||
    expected.some((file) => !actual.includes(file))
  )
    throw new Error("Capture gate suite inventory is incomplete or changed");
  for (const suite of report.testResults)
    if (
      suite.status !== "passed" ||
      !Array.isArray(suite.assertionResults) ||
      suite.assertionResults.length === 0 ||
      suite.assertionResults.some((test) => test.status !== "passed")
    )
      throw new Error("Capture gate contains failed, skipped or empty suites");
}
export function checkActionCapture(args, { run = execFileSync, env = process.env } = {}) {
  if (args.length !== 1 && !(args.length === 2 && args[0] === "browser" && /^[1-4]$/.test(args[1])))
    throw new Error(
      "Usage: check-action-capture.mjs <native | wasm | browser> [browser shard 1-4]",
    );
  const shard = args.length === 2 ? Number(args[1]) : undefined;
  const { args: parameters, ...options } = actionCapturePlan(args[0], env, shard);
  const temporary = mkdtempSync(join(tmpdir(), "kozane-capture-gate-"));
  try {
    const directory = env.KOZANE_CAPTURE_REPORT_DIRECTORY;
    if (directory) mkdirSync(resolve(directory), { recursive: true });
    const report = directory
      ? resolve(directory, `${args[0]}${shard === undefined ? "" : "-" + shard}.json`)
      : join(temporary, "results.json");
    // A process that fails before producing JSON must not leave an earlier report.
    rmSync(report, { force: true });
    run(
      process.execPath,
      [...parameters, "--reporter=default", "--reporter=json", "--outputFile=" + report],
      { ...options, stdio: "inherit" },
    );
    verifyCaptureResults(JSON.parse(readFileSync(report, "utf8")), args[0], shard, env);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    checkActionCapture(process.argv.slice(2));
  } catch (error) {
    if (Number.isInteger(error.status) && error.status > 0) process.exitCode = error.status;
    else {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
