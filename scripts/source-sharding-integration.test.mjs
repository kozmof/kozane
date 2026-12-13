import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

test("installed Vitest merges shard coverage and enforces the original global thresholds", () => {
  const root = resolve(".");
  mkdirSync(join(root, "tmp"), { recursive: true });
  const directory = mkdtempSync(join(root, "tmp/source-sharding-integration-"));
  const write = (name, contents) => writeFileSync(join(directory, name), contents);
  const run = (args) =>
    execFileSync(process.execPath, [resolve("node_modules/vitest/vitest.mjs"), ...args], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, KOZANE_DB_BROWSER: "0" },
    });
  try {
    write(
      "calculation.mjs",
      "export function left() { return 1; }\nexport function right() { return 2; }\n",
    );
    for (const [name, expected] of [
      ["left", 1],
      ["right", 2],
    ])
      write(
        `${name}.test.mjs`,
        `import { test, expect } from 'vitest';\nimport { ${name} } from './calculation.mjs';\ntest('${name}', () => expect(${name}()).toBe(${expected}));\n`,
      );
    const configuration = `import base from ${JSON.stringify(join(root, "vitest.source.config.ts"))};
import Sequencer from ${JSON.stringify(join(root, "scripts/source-test-sequencer.mjs"))};
export default { ...base, test: { ...base.test,
  include: [${JSON.stringify(join(directory, "*.test.mjs"))}], setupFiles: [], environment: 'node',
  sequence: { sequencer: Sequencer },
  coverage: { ...base.test.coverage, include: [${JSON.stringify(join(directory, "calculation.mjs"))}], exclude: [],
    reportsDirectory: ${JSON.stringify(join(directory, "coverage"))}, reporter: ['json-summary'],
    thresholds: THRESHOLDS,
  },
} };`;
    write("shard.config.mjs", configuration.replace("THRESHOLDS", "undefined"));
    write("merge.config.mjs", configuration.replace("THRESHOLDS", "base.test.coverage.thresholds"));
    const blobs = join(directory, "blobs");
    mkdirSync(blobs);
    for (let index = 1; index <= 2; index++)
      run([
        "run",
        "--config",
        join(directory, "shard.config.mjs"),
        `--shard=${index}/2`,
        "--maxWorkers=1",
        "--allowOnly=false",
        "--coverage",
        "--reporter=blob",
        "--outputFile=" + join(blobs, `${index}.json`),
      ]);
    run([
      "run",
      "--config",
      join(directory, "merge.config.mjs"),
      "--coverage",
      "--merge-reports=" + blobs,
      "--reporter=json",
      "--outputFile=" + join(directory, "merged.json"),
    ]);
    const results = JSON.parse(readFileSync(join(directory, "merged.json"), "utf8"));
    assert.equal(results.success, true);
    assert.equal(results.numPassedTests, 2);
    assert.equal(results.testResults.length, 2);
    const coverage = JSON.parse(
      readFileSync(join(directory, "coverage/coverage-summary.json"), "utf8"),
    );
    assert.equal(coverage.total.functions.pct, 100);
    const partial = join(directory, "partial");
    mkdirSync(partial);
    copyFileSync(join(blobs, "1.json"), join(partial, "1.json"));
    assert.throws(
      () =>
        run([
          "run",
          "--config",
          join(directory, "merge.config.mjs"),
          "--coverage",
          "--merge-reports=" + partial,
          "--reporter=json",
        ]),
      (error) =>
        error.status === 1 &&
        /Coverage for (functions|lines|statements|branches).*threshold/.test(error.stderr),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
