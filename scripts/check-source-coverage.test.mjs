import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { captureSuites } from "./check-action-capture.mjs";
import {
  checkSourceCoverage,
  sourceCoveragePlan,
  verifySourceCoverageResults,
} from "./check-source-coverage.mjs";

function completeReport() {
  return {
    success: true,
    numFailedTests: 0,
    numPassedTests: captureSuites.length + 1,
    numPendingTests: 0,
    numTodoTests: 0,
    testResults: [...captureSuites, "packages/client/tests/other.test.ts"].map((file) => ({
      name: resolve(file),
      status: "passed",
      assertionResults: [{ status: "passed" }],
    })),
  };
}

test("full source coverage also proves every required native capture suite ran", () => {
  verifySourceCoverageResults(completeReport());
  for (const change of [
    (report) => {
      report.success = false;
    },
    (report) => {
      report.numFailedTests = 1;
    },
    (report) => {
      report.numPassedTests = 0;
    },
    (report) => {
      report.testResults.shift();
    },
    (report) => {
      report.testResults[0] = report.testResults[1];
    },
    (report) => {
      report.testResults[0].status = "failed";
    },
    (report) => {
      report.testResults[0].assertionResults = [];
    },
    (report) => {
      report.testResults[0].assertionResults[0].status = "pending";
    },
    (report) => {
      report.testResults[0].assertionResults[0].status = "todo";
    },
    (report) => {
      report.testResults.at(-1).assertionResults[0].status = "failed";
    },
  ]) {
    const report = completeReport();
    change(report);
    assert.throws(() => verifySourceCoverageResults(report), /Source coverage|Capture gate/);
  }
  assert.throws(() => verifySourceCoverageResults(null), /Source coverage/);
  assert.throws(() => verifySourceCoverageResults({}), /Source coverage/);
});

test("platform skips outside the fixed capture inventory retain source test behavior", () => {
  const report = completeReport();
  report.numPendingTests = 1;
  report.testResults.at(-1).assertionResults[0].status = "pending";
  verifySourceCoverageResults(report);
});

test("source coverage uses the full native source configuration and unchanged thresholds", () => {
  const env = { KOZANE_DB_BROWSER: "1", TEST_SENTINEL: "retained" };
  const plan = sourceCoveragePlan(env);
  assert.deepEqual(plan.args, [
    resolve("node_modules/vitest/vitest.mjs"),
    "run",
    "--config",
    "vitest.source.config.ts",
    "--maxWorkers=2",
    "--bail=1",
    "--allowOnly=false",
    "--coverage",
  ]);
  assert.equal(plan.cwd, resolve("."));
  assert.equal(plan.env.KOZANE_DB_BROWSER, "0");
  assert.equal(plan.env.TEST_SENTINEL, "retained");
  assert.equal(env.KOZANE_DB_BROWSER, "1");
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(
    pkg.scripts["test:coverage:source"],
    "UV_THREADPOOL_SIZE=1 TOKIO_WORKER_THREADS=1 TMPDIR=/tmp node scripts/check-source-coverage.mjs",
  );
});

test("a successful run requires a valid complete report and cleans up temporary evidence", () => {
  for (const report of [completeReport(), {}, "invalid", undefined]) {
    let temporary;
    const run = (command, args, options) => {
      assert.equal(command, process.execPath);
      assert.equal(options.stdio, "inherit");
      assert.equal(options.env.KOZANE_DB_BROWSER, "0");
      const output = args.find((arg) => arg.startsWith("--outputFile=")).slice(13);
      temporary = dirname(output);
      assert.ok(args.includes("--reporter=json"));
      if (report !== undefined)
        writeFileSync(output, typeof report === "string" ? report : JSON.stringify(report));
    };
    if (report?.success) checkSourceCoverage([], { run, env: {} });
    else assert.throws(() => checkSourceCoverage([], { run, env: {} }));
    assert.equal(existsSync(temporary), false);
  }
});

test("source coverage propagates child failures and refuses filters before running", () => {
  const failure = Object.assign(new Error("Coverage threshold failed"), { status: 7 });
  let temporary;
  assert.throws(
    () =>
      checkSourceCoverage([], {
        run(_command, args) {
          temporary = dirname(args.find((arg) => arg.startsWith("--outputFile=")).slice(13));
          throw failure;
        },
      }),
    (error) => error === failure,
  );
  assert.equal(existsSync(temporary), false);
  for (const args of [["--testNamePattern=absent"], ["--config=other.ts"], ["--coverage=false"]])
    assert.throws(
      () =>
        checkSourceCoverage(args, {
          run() {
            assert.fail("Filtered coverage must never run");
          },
        }),
      /Usage/,
    );
});

test("CI audits dependencies before expensive verification", () => {
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  const verify = workflow.slice(
    workflow.indexOf("  package-checks:"),
    workflow.indexOf("  source-plan:"),
  );
  const audit = verify.indexOf("pnpm audit:production");
  assert.ok(audit > verify.indexOf("pnpm install --frozen-lockfile"));
  assert.ok(verify.indexOf("pnpm verify --package-checks-only --output=") > audit);
  assert.match(verify, /pnpm verify .*--skip-browser-tests/);
});
