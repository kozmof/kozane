/** Reuse full source coverage results to enforce the fixed native capture gate. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { captureSuites, verifyCaptureResults } from "./check-action-capture.mjs";

const repository = resolve(fileURLToPath(new URL("..", import.meta.url)));
const nativeFiles = new Set(captureSuites.map((file) => resolve(repository, file)));

export function sourceCoveragePlan(environment = process.env) {
  return {
    args: [
      resolve(repository, "node_modules/vitest/vitest.mjs"),
      "run",
      "--config",
      "vitest.source.config.ts",
      "--maxWorkers=2",
      "--bail=1",
      "--allowOnly=false",
      "--coverage",
    ],
    cwd: repository,
    env: { ...environment, KOZANE_DB_BROWSER: "0" },
  };
}

export function verifySuccessfulSourceResults(report) {
  if (
    report?.success !== true ||
    report.numFailedTests !== 0 ||
    !(report.numPassedTests > 0) ||
    !Array.isArray(report.testResults) ||
    report.testResults.some(
      (suite) =>
        typeof suite.name !== "string" ||
        suite.status === "failed" ||
        !Array.isArray(suite.assertionResults) ||
        suite.assertionResults.some((test) => test.status === "failed"),
    )
  )
    throw new Error("Source coverage did not complete successfully");
}

export function verifySourceCoverageResults(report) {
  verifySuccessfulSourceResults(report);
  verifyCaptureResults(
    {
      ...report,
      // Unrelated source suites have platform-dependent skips. The fixed native
      // inventory must have only passed assertions, which the gate checks below.
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: report.testResults.filter((suite) => nativeFiles.has(resolve(suite.name))),
    },
    "native",
  );
}

export function checkSourceCoverage(args, { run = execFileSync, env = process.env } = {}) {
  if (args.length !== 0) throw new Error("Usage: check-source-coverage.mjs");
  const { args: parameters, ...options } = sourceCoveragePlan(env);
  const temporary = mkdtempSync(join(tmpdir(), "kozane-source-coverage-"));
  try {
    const report = join(temporary, "results.json");
    run(
      process.execPath,
      [...parameters, "--reporter=default", "--reporter=json", "--outputFile=" + report],
      { ...options, stdio: "inherit" },
    );
    verifySourceCoverageResults(JSON.parse(readFileSync(report, "utf8")));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    checkSourceCoverage(process.argv.slice(2));
  } catch (error) {
    if (Number.isInteger(error.status) && error.status > 0) process.exitCode = error.status;
    else {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
