import { checkSourceShards, sourceTestFiles } from "./check-source-shards.mjs";
import { updateSourceTimings } from "./source-test-timings.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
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
import { sourceWorkerPool } from ${JSON.stringify(join(root, "scripts/source-worker-diagnostics.mjs"))};
export default { ...base, test: { ...base.test,
  projects: base.test.projects.map((project, index) => ({
    ...project,
    test: { ...project.test, include: [${JSON.stringify(directory)} + (index ? "/right.test.mjs" : "/left.test.mjs")] },
  })),
  pool: sourceWorkerPool,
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

test("source worker diagnostics retain the interrupted suite and exit reason without accepting a crash", () => {
  const root = resolve(".");
  // V8's total heap also includes young-generation space, which varies by runtime.
  const heapLimit = Number(
    execFileSync(
      process.execPath,
      ["--max-old-space-size=768", "-p", "require('node:v8').getHeapStatistics().heap_size_limit"],
      { encoding: "utf8" },
    ),
  );
  const directory = mkdtempSync(join(root, "tmp/source-worker-integration-"));
  const output = join(directory, "worker-events.jsonl");
  const fixture = join(directory, "worker.test.mjs");
  const config = join(directory, "config.mjs");
  writeFileSync(
    config,
    `import base from ${JSON.stringify(join(root, "vitest.source-shard.config.ts"))};
export default { ...base, test: { ...base.test, projects: undefined,
  include: [${JSON.stringify(fixture)}], setupFiles: [], environment: 'node',
  coverage: { enabled: false },
} };`,
  );
  try {
    for (const [work, exit, signal] of [
      [
        `expect(process.execArgv).toContain('--max-old-space-size=768'); expect(getHeapStatistics().heap_size_limit).toBe(${heapLimit}); expect(globalThis.gc).toBeTypeOf('function')`,
        0,
        null,
      ],
      ["expect(1).toBe(2)", 1, null],
      // Vitest intercepts process.exit and turns it into a test assertion error.
      ["process.reallyExit(86)", 86, null],
      [
        'await new Promise(resolve => setTimeout(resolve, 5200)); process.kill(process.pid, "SIGKILL")',
        null,
        "SIGKILL",
      ],
    ]) {
      writeFileSync(output, "");
      writeFileSync(
        fixture,
        `import { test, expect } from 'vitest';
import { getHeapStatistics } from 'node:v8';
test('worker boundary', async () => { ${work}; });`,
      );
      const result = spawnSync(
        process.execPath,
        [
          resolve("node_modules/vitest/vitest.mjs"),
          "run",
          "--config",
          config,
          "--maxWorkers=1",
          "--allowOnly=false",
          "--reporter=default",
          "--reporter=./scripts/source-worker-diagnostics.mjs",
        ],
        {
          cwd: root,
          encoding: "utf8",
          timeout: 30_000,
          env: { ...process.env, KOZANE_SOURCE_DIAGNOSTICS: output },
        },
      );
      assert.ifError(result.error);
      assert.equal(result.status, exit === 0 ? 0 : 1, result.stdout + result.stderr);
      const events = readFileSync(output, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const workerExit = events.find((event) => event.event === "worker-exit");
      assert.ok(workerExit, result.stderr);
      const workerRun = events.find((event) => event.event === "worker-run");
      assert.ok(workerRun.execArgv.includes("--max-old-space-size=768"));
      assert.equal(typeof workerRun.pid, "number");
      assert.equal(typeof workerRun.resources, "object");
      assert.equal(workerExit.pid, workerRun.pid);
      assert.equal(typeof workerExit.resourcesAfter, "object");
      assert.equal(typeof workerExit.resourcesLastSample, "object");
      assert.deepEqual(workerExit.files, [fixture.slice(root.length + 1)]);
      assert.equal(
        workerExit.expected,
        exit === 0 || exit === 1,
        JSON.stringify({ work, workerExit, events }) + result.stdout + result.stderr,
      );
      const finished = events.find((event) => event.event === "run-end");
      assert.ok(finished, result.stderr);
      if (exit === 86 || signal) {
        assert.equal(workerExit.signal, signal);
        assert.equal(workerExit.code, exit);
        if (signal) {
          const sample = events.findLast((event) => event.event === "worker-memory");
          assert.ok(sample, result.stderr);
          assert.equal(sample.pid, workerExit.pid);
          assert.deepEqual(workerExit.resourcesLastSample, sample.resources);
        }
        assert.match(result.stderr, /Unexpected exit/);
        assert.match(result.stderr, /Unfinished suite/);
        assert.equal(finished.pending[0].file, fixture.slice(root.length + 1));
        // A hard exit can lose buffered test-start events. The pool still owns the file.
        if (events.some((event) => event.event === "test-start"))
          assert.equal(finished.pending[0].test, "worker boundary");
        assert.ok(finished.errors.length > 0);
        assert.ok(!events.some((event) => event.event === "suite-end" && event.state === "passed"));
      } else {
        assert.deepEqual(finished.pending, []);
        assert.ok(!result.stderr.includes("Unexpected exit"));
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("installed Playwright distributes independent cases across three complete disjoint partitions", () => {
  mkdirSync(resolve("tmp"), { recursive: true });
  const directory = mkdtempSync(resolve("tmp/browser-sharding-integration-"));
  try {
    const config = join(directory, "config.mjs");
    writeFileSync(
      config,
      `export default { testDir: ${JSON.stringify(directory)}, testMatch: '*.spec.mjs', workers: 1 };`,
    );
    for (const name of ["first", "second"])
      writeFileSync(
        join(directory, `${name}.spec.mjs`),
        `import { test } from '@playwright/test';
for (let i = 0; i < 5; i++) test(${JSON.stringify(name)} + i, () => {});`,
      );
    const list = (shard) => {
      const result = JSON.parse(
        execFileSync(
          process.execPath,
          [
            resolve("node_modules/@playwright/test/cli.js"),
            "test",
            "--config",
            config,
            "--list",
            "--fully-parallel",
            "--reporter=json",
            ...(shard ? [`--shard=${shard}/3`] : []),
          ],
          { encoding: "utf8", timeout: 30_000 },
        ),
      );
      assert.deepEqual(result.errors, []);
      const tests = (suites = []) =>
        suites.flatMap((suite) => [
          ...(suite.specs ?? []).map((spec) => spec.id),
          ...tests(suite.suites),
        ]);
      return tests(result.suites);
    };
    const expected = list();
    assert.equal(expected.length, 10);
    const parts = [1, 2, 3].map(list);
    assert.deepEqual(
      parts.map((part) => part.length),
      [4, 3, 3],
    );
    assert.deepEqual(parts.flat().sort(), expected.sort());
    assert.equal(new Set(parts.flat()).size, expected.length);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("source projects partition the inventory and respect the requested worker limit", () => {
  const vitest = resolve("node_modules/vitest/vitest.mjs");
  const config = ["--config", "vitest.source-shard.config.ts"];
  const inventory = JSON.parse(
    execFileSync(process.execPath, [vitest, "list", ...config, "--filesOnly", "--json"], {
      encoding: "utf8",
    }),
  );
  assert.deepEqual(
    inventory.map(({ file }) => file).sort(),
    sourceTestFiles()
      .map((file) => resolve(file))
      .sort(),
  );
  const selected = [
    ["node", "packages/kozane/src/cli/lib/plural.test.ts"],
    ["node", "packages/kozane/src/cli/lib/opening-status.test.ts"],
    ["dom", "packages/client/tests/ClientNotice.test.ts"],
  ];
  for (const [projectName, file] of selected)
    assert.ok(
      inventory.some((entry) => entry.projectName === projectName && entry.file === resolve(file)),
    );
  mkdirSync(resolve("tmp"), { recursive: true });
  const directory = mkdtempSync(resolve("tmp/project-worker-limit-"));
  try {
    const output = join(directory, "events.jsonl");
    execFileSync(
      process.execPath,
      [
        vitest,
        "run",
        ...config,
        "--maxWorkers=1",
        "--reporter=./scripts/source-worker-diagnostics.mjs",
        ...selected.map(([, file]) => file),
      ],
      { encoding: "utf8", env: { ...process.env, KOZANE_SOURCE_DIAGNOSTICS: output } },
    );
    const events = readFileSync(output, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    let active = 0,
      passed = 0;
    for (const event of events) {
      if (event.event === "worker-run") assert.equal(++active, 1);
      if (event.event === "suite-end") {
        assert.equal(event.state, "passed");
        passed++;
        active--;
      }
    }
    assert.equal(passed, selected.length);
    assert.equal(active, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Vitest runs shard 10 and reports its forecast and isolated worker times", () => {
  mkdirSync(resolve("tmp"), { recursive: true });
  const root = mkdtempSync(resolve("tmp/source-shard-ten-"));
  const directory = join(root, "tmp/source-shards");
  const file = join(root, "tmp/source-test-timings.json");
  try {
    for (const folder of ["packages/kozane/src", "packages/client/tests", "tmp", "scripts"])
      mkdirSync(join(root, folder), { recursive: true });
    const timings = {};
    for (let i = 0; i < 20; i++) {
      const name = "packages/kozane/src/suite-" + String(i).padStart(2, "0") + ".test.ts";
      writeFileSync(
        join(root, name),
        'import {it,expect} from "vitest"; it("passes", () => expect(1).toBe(1));',
      );
      timings[name] = 1000;
    }
    writeFileSync(file, JSON.stringify(timings));
    const reporter = JSON.stringify(resolve("scripts/source-worker-diagnostics.mjs"));
    const sequencer = JSON.stringify(resolve("scripts/source-test-sequencer.mjs"));
    writeFileSync(
      join(root, "scripts/source-worker-diagnostics.mjs"),
      `export {default} from ${reporter};`,
    );
    writeFileSync(
      join(root, "vitest.source-shard.config.ts"),
      `
      import Sequencer from ${sequencer};
      import {sourceWorkerPool} from ${reporter};
      export default {test:{pool:sourceWorkerPool,sequence:{sequencer:Sequencer},coverage:{reporter:[]}}};
    `,
    );
    checkSourceShards(["shard", "10", directory], { root });
    const manifest = JSON.parse(readFileSync(join(directory, "shard-10/manifest.json"), "utf8"));
    assert.deepEqual(manifest.suites, [Object.keys(timings)[9], Object.keys(timings)[19]]);
    assert.equal(manifest.predictedMs, 1000);
    assert.equal(manifest.measured, 2);
    assert.ok(manifest.elapsedMs > 0);
    assert.equal(updateSourceTimings(directory, { file, root }).updated, 2);
    const learned = JSON.parse(readFileSync(file, "utf8"));
    const events = readFileSync(join(directory, "shard-10/worker-events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map(JSON.parse);
    for (const suite of manifest.suites) {
      const exit = events.find(
        (event) => event.event === "worker-exit" && event.files.includes(suite),
      );
      assert.ok(exit.expected && exit.elapsedMs > 0);
      assert.equal(learned[suite].sample, exit.elapsedMs);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
