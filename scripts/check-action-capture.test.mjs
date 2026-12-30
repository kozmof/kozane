import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import {
  actionCapturePlan,
  captureSuites,
  checkActionCapture,
  verifyCaptureResults,
  browserCaptureShardCount,
} from "./check-action-capture.mjs";

test("retained capture reports preserve runner failures and remove stale output", () => {
  const directory = mkdtempSync(join(tmpdir(), "kozane-capture-report-"));
  const env = { KOZANE_CAPTURE_REPORT_DIRECTORY: directory };
  const failure = Object.assign(new Error("WASM runner failed"), { status: 7 });
  const file = join(directory, "wasm.json");
  try {
    assert.throws(
      () =>
        checkActionCapture(["wasm"], {
          env,
          run(_command, args) {
            assert.ok(args.includes("--outputFile=" + file));
            writeFileSync(file, JSON.stringify({ success: false, numFailedTests: 1 }));
            throw failure;
          },
        }),
      (error) => error === failure,
    );
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
      success: false,
      numFailedTests: 1,
    });
    assert.throws(
      () =>
        checkActionCapture(["wasm"], {
          env,
          run() {
            throw failure;
          },
        }),
      (error) => error === failure,
    );
    assert.equal(existsSync(file), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("retained reports still require a complete passing inventory after a zero exit", () => {
  const directory = mkdtempSync(join(tmpdir(), "kozane-capture-report-"));
  const env = { KOZANE_CAPTURE_REPORT_DIRECTORY: directory };
  const files = actionCapturePlan("wasm", {}).args.filter((arg) => arg.endsWith(".test.ts"));
  const report = {
    success: true,
    numFailedTests: 0,
    numPassedTests: files.length,
    numPendingTests: 0,
    numTodoTests: 0,
    testResults: files.map((name) => ({
      name: resolve(name),
      status: "passed",
      assertionResults: [{ status: "passed" }],
    })),
  };
  const run = (_command, args) => {
    writeFileSync(
      args.find((arg) => arg.startsWith("--outputFile=")).slice(13),
      JSON.stringify(report),
    );
  };
  try {
    checkActionCapture(["wasm"], { env, run });
    assert.deepEqual(JSON.parse(readFileSync(join(directory, "wasm.json"), "utf8")), report);
    report.testResults.pop();
    assert.throws(() => checkActionCapture(["wasm"], { env, run }), /Capture gate/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("all adapters retain the complete capture, restoration, asset and epoch gate", () => {
  assert.ok(Object.isFrozen(captureSuites));
  for (const suite of [
    "services/action-connection",
    "services/action-projection",
    "services/action-row-codec",
    "services/action-restoration-plan",
    "db/api/action-codec-compatibility",
    "db/api/action-execution",
    "db/api/action-replay",
    "db/api/action-composition",
  ])
    assert.ok(captureSuites.includes(`packages/kozane/src/${suite}.test.ts`));
  assert.ok(
    captureSuites.includes("packages/kozane/src/db/api/action-contract-compatibility.test.ts"),
  );
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/card-timestamp-migration.test.ts"));
  assert.ok(
    captureSuites.includes("packages/kozane/src/db/api/taskspace-exact-creation-action.test.ts"),
  );
  assert.ok(
    captureSuites.includes("packages/kozane/src/db/api/managed-taskspace-creation-action.test.ts"),
  );
  assert.ok(
    captureSuites.includes("packages/kozane/src/db/api/managed-taskspace-removal-action.test.ts"),
  );
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/taskspace-removal-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/taskspace-action.test.ts"));
  assert.equal(new Set(captureSuites).size, 87);
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/recovery-action-history.test.ts"));
  assert.ok(
    captureSuites.includes("packages/kozane/src/db/api/action-history-recovery-bundle.test.ts"),
  );
  assert.ok(
    captureSuites.includes("packages/kozane/src/db/api/action-history-archive-assets.test.ts"),
  );
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/action-history-archives.test.ts"));
  assert.ok(
    captureSuites.includes("packages/kozane/src/db/api/action-history-checkpoint-assets.test.ts"),
  );
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/action-history-schema.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/action-history-reader.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/action-recording.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/action-history-checkpoint.test.ts"));
  assert.ok(
    captureSuites.includes("packages/kozane/src/db/api/action-history-checkpoint-store.test.ts"),
  );
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/action-history-writer.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/action-history-later.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/action-history-capture.test.ts"));
  assert.ok(
    captureSuites.includes(
      "packages/kozane/src/lib/server/action-history-image-capture.portable.test.ts",
    ),
  );
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/namespace-seed-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/card-deletion-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/layer-move-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/scope-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/record-management-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/card-assignment-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/card-change-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/resource-create-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/card-glue-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/structure-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/card-namespace-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/namespace-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/namespace-delete-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/card-create-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/card-batch-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/card-delete-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/inventory-repair-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/taskspace-label-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/layer-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/partition-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/warp-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/inventory-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/glue-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/scope-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/namespace-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/card-placement-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/card-namespace-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/card-squash-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/card-creation-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/db/api/card-update-action.test.ts"));
  assert.ok(captureSuites.includes("packages/kozane/src/cli/lib/taskspace-prune-action.test.ts"));
  assert.ok(
    captureSuites.includes("packages/kozane/src/cli/lib/taskspace-reattach-action.test.ts"),
  );
  assert.ok(
    captureSuites.includes("packages/kozane/src/cli/lib/inventory-transfer-action.test.ts"),
  );
  for (const file of [
    "local-recovery",
    "local-recovery-validation",
    "recovery-catalog-publication",
    "action-validation-preflight",
    "action-preparation-reentrancy",
    "action-import-shared",
    "action-import-registry",
    "action-restoration-receipts",
    "action-asset-publication",
    "image-upload",
    "image-upload-completion",
    "asset-manifest",
    "asset-manifest-publication",
  ])
    assert.ok(captureSuites.includes(`packages/kozane/src/db/api/${file}.test.ts`));
  for (const suite of captureSuites) assert.ok(existsSync(suite), `Missing capture suite ${suite}`);
  for (const adapter of ["native", "wasm", "browser"]) {
    const { args } = actionCapturePlan(adapter, {});
    assert.equal(args[1], "run");
    assert.equal(
      args[args.indexOf("--config") + 1],
      adapter === "native" ? "vitest.source.config.ts" : "scripts/database-parity/vitest.config.ts",
    );
    assert.ok(
      args.includes(`--maxWorkers=${adapter === "wasm" ? 4 : adapter === "browser" ? 2 : 1}`),
    );
    assert.ok(args.includes("--allowOnly=false"));
    for (const suite of captureSuites) assert.ok(args.includes(suite));
    assert.equal(
      args.includes("scripts/database-parity/concurrency.test.ts"),
      adapter !== "native",
    );
    assert.ok(
      !args.some(
        (arg) =>
          arg.includes("/lib/server/") &&
          arg !== "packages/kozane/src/lib/server/action-history-image-capture.portable.test.ts",
      ),
      "Browser gate must not load Node host fixtures",
    );
    assert.ok(!args.includes("--passWithNoTests"));
  }
});
test("a zero exit cannot substitute for missing, skipped, duplicate or failed browser suites", () => {
  const files = actionCapturePlan("browser", {}).args.filter((arg) => arg.endsWith(".test.ts"));
  const complete = {
    success: true,
    numFailedTests: 0,
    numPassedTests: files.length,
    numPendingTests: 0,
    numTodoTests: 0,
    testResults: files.map((file) => ({
      name: resolve(file),
      status: "passed",
      assertionResults: [{ status: "passed" }],
    })),
  };
  verifyCaptureResults(complete, "browser");
  for (const change of [
    (report) => {
      report.success = false;
    },
    (report) => {
      report.testResults.pop();
    },
    (report) => {
      report.testResults[0] = report.testResults[1];
    },
    (report) => {
      report.numPendingTests = 1;
    },
    (report) => {
      report.testResults[0].assertionResults[0].status = "pending";
    },
    (report) => {
      report.testResults[0].assertionResults = [];
    },
    (report) => {
      report.testResults[0].status = "failed";
    },
  ]) {
    const report = structuredClone(complete);
    change(report);
    assert.throws(() => verifyCaptureResults(report, "browser"), /Capture gate/);
  }
});
test("four browser partitions cover the fixed inventory exactly once and enforce each complete report", () => {
  assert.equal(browserCaptureShardCount, 4);
  const expected = actionCapturePlan("browser", {}).args.filter((arg) => arg.endsWith(".test.ts"));
  const actual = [];
  const combined = [];
  for (let shard = 1; shard <= browserCaptureShardCount; shard++) {
    const files = actionCapturePlan("browser", {}, shard).args.filter((arg) =>
      arg.endsWith(".test.ts"),
    );
    assert.ok(files.length > 0 && files.length < expected.length);
    actual.push(...files);
    const report = {
      success: true,
      numFailedTests: 0,
      numPassedTests: files.length,
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: files.map((file) => ({
        name: resolve(file),
        status: "passed",
        assertionResults: [{ status: "passed" }],
      })),
    };
    verifyCaptureResults(report, "browser", shard);
    combined.push(...report.testResults);
    for (const damage of [
      (copy) => copy.testResults.pop(),
      (copy) => {
        copy.testResults[0].assertionResults[0].status = "pending";
      },
      (copy) => {
        copy.testResults[0].name = resolve(expected.find((file) => !files.includes(file)));
      },
    ]) {
      const copy = structuredClone(report);
      damage(copy);
      assert.throws(() => verifyCaptureResults(copy, "browser", shard), /Capture gate/);
    }
    let invoked = false;
    checkActionCapture(["browser", String(shard)], {
      env: {},
      run(command, args, options) {
        invoked = true;
        assert.equal(command, process.execPath);
        assert.equal(options.env.KOZANE_DB_BROWSER, "1");
        assert.deepEqual(
          args.filter((arg) => arg.endsWith(".test.ts")),
          files,
        );
        writeFileSync(
          args.find((arg) => arg.startsWith("--outputFile=")).slice(13),
          JSON.stringify(report),
        );
      },
    });
    assert.ok(invoked);
  }
  assert.deepEqual([...actual].sort(), [...expected].sort());
  verifyCaptureResults(
    {
      success: true,
      numFailedTests: 0,
      numPassedTests: actual.length,
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: combined,
    },
    "browser",
  );
  for (const adapter of ["native", "wasm"])
    assert.throws(() => actionCapturePlan(adapter, {}, 1), /Usage/);
});

test("explicit adapter choice overrides ambient browser flags without mutating the host environment", () => {
  const env = {
    KOZANE_DB_BROWSER: "1",
    NODE_OPTIONS: "--v8-pool-size=1",
    TEST_SENTINEL: "retained",
  };
  assert.equal(actionCapturePlan("native", env).env.KOZANE_DB_BROWSER, "0");
  assert.equal(actionCapturePlan("wasm", env).env.KOZANE_DB_BROWSER, "0");
  const browser = actionCapturePlan("browser", { ...env, KOZANE_DB_BROWSER: "0" });
  assert.equal(browser.env.KOZANE_DB_BROWSER, "1");
  assert.equal(browser.env.NODE_OPTIONS, env.NODE_OPTIONS);
  assert.equal(browser.env.TEST_SENTINEL, env.TEST_SENTINEL);
  assert.equal(env.KOZANE_DB_BROWSER, "1");
});
test("capture commands use the installed Vitest entry and propagate test process failures", () => {
  const failure = new Error("Vitest failed");
  failure.status = 7;
  assert.throws(
    () =>
      checkActionCapture(["browser"], {
        env: {},
        run(command, args, options) {
          assert.equal(command, process.execPath);
          assert.equal(args[0], resolve("node_modules/vitest/vitest.mjs"));
          assert.equal(options.cwd, resolve("."));
          assert.equal(options.stdio, "inherit");
          assert.equal(options.env.KOZANE_DB_BROWSER, "1");
          throw failure;
        },
      }),
    (error) => error === failure,
  );
});
test("gate commands refuse filters, alternate configs and unsupported adapters before running tests", () => {
  for (const args of [
    [],
    ["unknown"],
    ["browser", "--testNamePattern=absent"],
    ["browser", "0"],
    ["browser", "5"],
    ["browser", "1", "--testNamePattern=absent"],
    ["native", "1"],
    ["wasm", "1"],
    ["wasm", "--passWithNoTests"],
    ["native", "--config=other.ts"],
  ]) {
    let invoked = false;
    assert.throws(
      () =>
        checkActionCapture(args, {
          run() {
            invoked = true;
          },
        }),
      /Usage/,
    );
    assert.equal(invoked, false);
  }
  const result = spawnSync(process.execPath, ["scripts/check-action-capture.mjs", "invalid"], {
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage/);
});
test("CI splits browser capture and browser test groups while requiring one shared build", () => {
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  const section = (name, next) =>
    workflow.slice(
      workflow.indexOf(`  ${name}:`),
      next ? workflow.indexOf(`  ${next}:`) : undefined,
    );
  const capture = section("browser-capture", "browser-build");
  assert.match(capture, /shard: \[1, 2, 3, 4\]/);
  assert.match(capture, /fail-fast: false/);
  assert.match(capture, /pnpm test:capture:browser \$\{\{ matrix.shard \}\}/);
  assert.ok(
    capture.indexOf("pnpm test:capture:browser") >
      capture.indexOf("playwright install --with-deps chromium"),
  );
  const build = section("browser-build", "browser-tests");
  assert.match(build, /pnpm build:packages --output=tmp\/browser-packages/);
  assert.match(
    build,
    /node scripts\/check-core-package.mjs --client-package --client-browser-harness --restoration-harness --artifacts=tmp\/browser-packages/,
  );
  assert.ok(!build.includes("playwright install"));
  for (const path of [
    "packages/core/dist",
    "packages/client/dist",
    "packages/kozane/build",
    "packages/kozane/dist",
    "packages/kozane/drizzle",
    "tmp/client-package-harness",
    "tmp/restoration-harness",
  ])
    assert.ok(build.includes(path));
  assert.match(build, /include-hidden-files: true/);
  assert.match(build, /if-no-files-found: error/);
  const tests = section("browser-tests", "browser-e2e");
  assert.match(tests, /needs: browser-build/);
  assert.match(tests, /suite: application\s+command: pnpm test:e2e/);
  for (const shard of [1, 2, 3])
    assert.ok(
      tests.includes(
        `suite: restoration-${shard}\n            command: pnpm exec playwright test --config scripts/restoration-harness/playwright.config.ts --fully-parallel --shard=${shard}/3`,
      ),
    );
  assert.equal([...tests.matchAll(/- suite:/g)].length, 5);
  assert.match(
    tests,
    /suite: client\s+command: pnpm exec playwright test --config scripts\/client-package\/playwright.config.ts/,
  );
  assert.match(tests, /run: \$\{\{ matrix.command \}\}/);
  assert.match(tests, /fail-fast: false/);
  assert.match(tests, /name: browser-build/);
  assert.ok(!tests.includes("pnpm build"));
  const gate = section("browser-e2e");
  assert.match(gate, /needs: \[browser-capture, browser-build, browser-tests\]/);
  assert.match(gate, /if: \$\{\{ !cancelled\(\) \}\}/);
  for (const result of ["CAPTURE_RESULT", "BUILD_RESULT", "TEST_RESULT"])
    assert.ok(gate.includes(`test "$${result}" = success`));
  assert.ok(!workflow.includes("continue-on-error"));
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  for (const adapter of ["native", "wasm", "browser"])
    assert.equal(
      pkg.scripts[`test:capture:${adapter}`],
      `node scripts/check-action-capture.mjs ${adapter}`,
    );
});

test("browser shards use the same timing snapshot for scheduling and admission", () => {
  const directory = mkdtempSync(join(tmpdir(), "browser-timings-"));
  try {
    const env = { KOZANE_BROWSER_TIMINGS: join(directory, "timings.json") };
    const files = (shard) =>
      actionCapturePlan("browser", env, shard).args.filter((arg) => arg.endsWith(".test.ts"));
    const inventory = files();
    const expensive = files(4)[0];
    writeFileSync(
      env.KOZANE_BROWSER_TIMINGS,
      JSON.stringify(
        Object.fromEntries(inventory.map((file) => [file, file === expensive ? 50000 : 1])),
      ),
    );
    const groups = [1, 2, 3, 4].map(files);
    assert.ok(groups[0].includes(expensive));
    assert.deepEqual(groups.flat().sort(), inventory.sort());
    const report = {
      success: true,
      numFailedTests: 0,
      numPassedTests: groups[0].length,
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: groups[0].map((file) => ({
        name: resolve(file),
        status: "passed",
        assertionResults: [{ status: "passed" }],
      })),
    };
    verifyCaptureResults(report, "browser", 1, env);
    assert.throws(() => verifyCaptureResults(report, "browser", 1), /inventory/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("CI forbids focused Playwright tests across all browser checks", () => {
  for (const directory of [".", "scripts/client-package", "scripts/restoration-harness"]) {
    assert.match(
      readFileSync(join(directory, "playwright.config.ts"), "utf8"),
      /forbidOnly: !!process.env.CI/,
    );
  }
});
