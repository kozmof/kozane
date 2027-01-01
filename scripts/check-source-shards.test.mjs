import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import SourceWorkerDiagnostics from "./source-worker-diagnostics.mjs";
import {
  balanceSourceSuites,
  forecastSourceShard,
  readSourceTimings,
  weightedSuites,
} from "./source-test-sequencer.mjs";
import {
  checkSourceShard,
  checkSourceShards,
  mergeSourceShards,
  sourceShardCount,
  sourceShardIdentity,
  sourceTestFiles,
} from "./check-source-shards.mjs";

function report(files) {
  return {
    success: true,
    numFailedTests: 0,
    numPassedTests: files.length,
    numPendingTests: 0,
    numTodoTests: 0,
    testResults: files.map((file) => ({
      name: resolve(file),
      status: "passed",
      assertionResults: [{ status: "passed" }],
      startTime: 100,
      endTime: 200,
    })),
  };
}

test("timed sharding is deterministic, complete and spreads the longest suites", () => {
  const files = Array.from({ length: 24 }, (_, index) => `suite-${index}`);
  const timings = Object.fromEntries(files.map((file, index) => [file, index < 6 ? 100 : 10]));
  const balanced = balanceSourceSuites(files, 6, timings, () => 1);
  assert.deepEqual(
    balanced,
    balanceSourceSuites([...files].reverse(), 6, timings, () => 1),
  );
  assert.deepEqual(balanced.flat().sort(), [...files].sort());
  for (const shard of balanced)
    assert.equal(
      shard.reduce((sum, file) => sum + timings[file], 0),
      130,
    );
  assert.deepEqual(
    forecastSourceShard(files, {}, () => 10, 2),
    { measured: 0, predictedMs: null },
  );
  assert.deepEqual(
    forecastSourceShard(files, timings, () => 10, 2),
    { measured: 24, predictedMs: 390 },
  );
  const first = balanceSourceSuites(files, 6, {}, (file) => Number(file.slice(6)) + 1);
  assert.deepEqual(first.flat().sort(), [...files].sort());
  assert.throws(() => balanceSourceSuites(files, 0), /Invalid shard count/);
});

test("worker-aware sharding reduces the execution tail without dropping or duplicating suites", () => {
  const durations = [19, 18, 17, 14, 14, 13, 13, 12, 10, 7, 1, 1];
  const files = durations.map((_, index) => `suite-${index}`);
  const timings = Object.fromEntries(files.map((file, index) => [file, durations[index]]));
  const elapsed = (shards) =>
    Math.max(
      ...shards.map((files) => {
        const lanes = [0, 0];
        for (const file of [...files].sort((a, b) => timings[b] - timings[a])) {
          const worker = lanes[0] <= lanes[1] ? 0 : 1;
          lanes[worker] += timings[file];
        }
        return Math.max(...lanes);
      }),
    );
  const balanced = balanceSourceSuites(files, 3, timings, () => 1, 2);
  assert.deepEqual(balanced.flat().sort(), [...files].sort());
  assert.deepEqual(
    balanced,
    balanceSourceSuites([...files].reverse(), 3, timings, () => 1, 2),
  );
  assert.ok(elapsed(balanced) < elapsed(balanceSourceSuites(files, 3, timings, () => 1)));
  assert.throws(() => balanceSourceSuites(files, 3, timings, () => 1, 0), /Invalid worker count/);
});

test("timings reject corrupt inputs and allow a cold cache", () => {
  const directory = mkdtempSync(join(tmpdir(), "kozane-shard-timings-"));
  const file = join(directory, "timings.json");
  try {
    assert.deepEqual(readSourceTimings(file), {});
    for (const invalid of [[], null, { suite: -1 }, { suite: "100" }]) {
      writeFileSync(file, JSON.stringify(invalid));
      assert.throws(() => readSourceTimings(file), /Invalid source test timings/);
    }
    writeFileSync(file, JSON.stringify({ suite: 100 }));
    assert.deepEqual(readSourceTimings(file), { suite: 100 });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("source execution requires the exact planned runtime before running expensive checks", () => {
  const root = mkdtempSync(join(tmpdir(), "kozane-shard-node-plan-"));
  try {
    for (const path of ["packages/kozane/src", "packages/client/tests", "tmp"])
      mkdirSync(join(root, path), { recursive: true });
    const versionFile = join(root, "tmp/source-node-version.txt");
    assert.equal(sourceShardIdentity(root, {}).node, process.version);
    writeFileSync(versionFile, process.versions.node + "\n");
    assert.equal(sourceShardIdentity(root, {}).node, process.version);
    for (const planned of ["24.0.0-unplanned", "27.0.0-alpha.0.unplanned", ""]) {
      writeFileSync(versionFile, planned + "\n");
      for (const run of [
        () => sourceShardIdentity(root, {}),
        () =>
          checkSourceShard(1, join(root, "output"), {
            root,
            env: {},
            run: () => assert.fail("Wrong runtime must fail before tests"),
          }),
        () =>
          mergeSourceShards(join(root, "output"), {
            root,
            env: {},
            run: () => assert.fail("Wrong runtime must fail before merging"),
          }),
      ])
        assert.throws(run, {
          message: `Source Node version mismatch: expected ${planned}, received ${process.versions.node}`,
        });
      assert.equal(existsSync(join(root, "output")), false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("shards retain partial evidence and never accept filters, stale outputs or zero-exit failures", () => {
  const directory = mkdtempSync(join(tmpdir(), "kozane-shard-run-"));
  try {
    let called = 0;
    const run = (command, args, options) => {
      called++;
      assert.equal(command, process.execPath);
      assert.equal(options.env.KOZANE_DB_BROWSER, "0");
      assert.equal(args[args.indexOf("--config") + 1], "vitest.source-shard.config.ts");
      assert.ok(args.includes("--coverage"));
      assert.ok(args.includes("--allowOnly=false"));
      assert.ok(args.includes("--shard=1/10"));
      assert.ok(args.includes("--reporter=./scripts/source-worker-diagnostics.mjs"));
      assert.equal(
        options.env.KOZANE_SOURCE_DIAGNOSTICS,
        join(directory, "shard-1/worker-events.jsonl"),
      );
      assert.ok(!args.some((arg) => arg.includes("thresholds")));
      const output = (name) =>
        args
          .find((arg) => arg.startsWith(`--outputFile.${name}=`))
          .split("=")
          .slice(1)
          .join("=");
      writeFileSync(
        output("json"),
        JSON.stringify({ ...report(sourceTestFiles().slice(0, 2)), coverageMap: { heavy: true } }),
      );
      writeFileSync(output("blob"), "coverage");
    };
    checkSourceShard(1, directory, { run, env: {} });
    assert.equal(JSON.parse(readFileSync(join(directory, "shard-1/manifest.json"))).index, 1);
    const compact = JSON.parse(readFileSync(join(directory, "shard-1/results.json")));
    assert.ok(!("coverageMap" in compact));
    assert.equal(compact.testResults.length, 2);
    assert.equal(readFileSync(join(directory, "shard-1/blob.json"), "utf8"), "coverage");
    assert.throws(() => checkSourceShard(1, directory, { run, env: {} }), /EEXIST/);
    assert.equal(called, 1);
    assert.throws(() => checkSourceShard(2, directory, { run() {} }), /ENOENT/);
    assert.equal(existsSync(join(directory, "shard-2/manifest.json")), false);
    for (const args of [
      [],
      ["shard", "0", directory],
      ["shard", "11", directory],
      ["shard", "01", directory],
      ["shard", "1", directory, "--testNamePattern=x"],
      ["merge", directory, "--coverage=false"],
    ])
      assert.throws(
        () =>
          checkSourceShards(args, {
            run() {
              assert.fail("Must refuse before running");
            },
          }),
        /Usage/,
      );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("merge requires all source suites and compatible shard evidence before invoking Vitest", () => {
  const directory = mkdtempSync(join(tmpdir(), "kozane-shard-merge-"));
  const files = sourceTestFiles();
  const identity = sourceShardIdentity(resolve("."), {});
  function seed() {
    rmSync(directory, { recursive: true, force: true });
    mkdirSync(directory);
    for (let index = 1; index <= sourceShardCount; index++) {
      const suites = files.filter((_, offset) => offset % sourceShardCount === index - 1);
      const output = join(directory, `shard-${index}`);
      mkdirSync(output);
      writeFileSync(join(output, "results.json"), JSON.stringify(report(suites)));
      writeFileSync(
        join(output, "manifest.json"),
        JSON.stringify({ ...identity, index, timingsDigest: "same", suites }),
      );
      writeFileSync(join(output, "blob.json"), "coverage");
    }
  }
  function mutate(file, change) {
    const path = join(directory, file);
    const value = JSON.parse(readFileSync(path));
    change(value);
    writeFileSync(path, JSON.stringify(value));
  }
  try {
    seed();
    mutate("shard-4/manifest.json", (value) => {
      value.node = "v27.0.0-alpha.0.different";
    });
    assert.throws(
      () =>
        mergeSourceShards(directory, {
          env: {},
          run: () => assert.fail("Mixed runtimes must never merge"),
        }),
      {
        message: `Source shard shard-4 has mismatched node: expected ${JSON.stringify(process.version)}, received "v27.0.0-alpha.0.different"`,
      },
    );
    for (const damage of [
      () => rmSync(join(directory, `shard-${sourceShardCount}`), { recursive: true }),
      () =>
        mutate("shard-1/manifest.json", (value) => {
          value.index = 2;
        }),
      () =>
        mutate("shard-1/manifest.json", (value) => {
          value.revision = "stale";
        }),
      () =>
        mutate("shard-1/manifest.json", (value) => {
          value.node = "different";
        }),
      () =>
        mutate("shard-1/manifest.json", (value) => {
          value.inventoryDigest = "different";
        }),
      () =>
        mutate("shard-2/manifest.json", (value) => {
          value.timingsDigest = "different";
        }),
      () =>
        mutate("shard-1/results.json", (value) => {
          value.success = false;
        }),
      () =>
        mutate("shard-1/results.json", (value) => {
          value.testResults.pop();
        }),
      () => writeFileSync(join(directory, "shard-1/blob.json"), ""),
      () => {
        const source = JSON.parse(readFileSync(join(directory, "shard-1/results.json")));
        const suites = source.testResults.map((suite) => suite.name);
        writeFileSync(join(directory, "shard-2/results.json"), JSON.stringify(source));
        mutate("shard-2/manifest.json", (value) => {
          value.suites = suites.map((file) => file.slice(resolve(".").length + 1)).sort();
        });
      },
    ]) {
      seed();
      damage();
      assert.throws(() =>
        mergeSourceShards(directory, {
          env: {},
          run() {
            assert.fail("Invalid evidence must never merge");
          },
        }),
      );
    }
    seed();
    const failure = Object.assign(new Error("coverage threshold failed"), { status: 1 });
    let mergeDirectory;
    assert.throws(
      () =>
        mergeSourceShards(directory, {
          env: {},
          run(command, args) {
            assert.equal(command, process.execPath);
            assert.equal(args[args.indexOf("--config") + 1], "vitest.source.config.ts");
            assert.ok(args.includes("--coverage"));
            assert.ok(!args.some((arg) => arg.includes("thresholds")));
            mergeDirectory = args.find((arg) => arg.startsWith("--merge-reports=")).slice(16);
            throw failure;
          },
        }),
      (error) => error === failure,
    );
    assert.equal(existsSync(mergeDirectory), false);
    const timingsFile = resolve("tmp/source-test-timings.json");
    const previous = existsSync(timingsFile) ? readFileSync(timingsFile) : undefined;
    try {
      mergeSourceShards(directory, {
        env: {},
        run(_command, args) {
          writeFileSync(
            args.find((arg) => arg.startsWith("--outputFile=")).slice(13),
            JSON.stringify(report(files)),
          );
        },
      });
      assert.equal(Object.keys(readSourceTimings(timingsFile)).length, files.length);
    } finally {
      if (previous) writeFileSync(timingsFile, previous);
      else rmSync(timingsFile, { force: true });
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("shard progress shows unfinished work during a stall and stops after the run", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "kozane-shard-progress-"));
  const output = join(directory, "worker-events.jsonl");
  const previous = process.env.KOZANE_SOURCE_DIAGNOSTICS;
  t.after(() => {
    if (previous === undefined) delete process.env.KOZANE_SOURCE_DIAGNOSTICS;
    else process.env.KOZANE_SOURCE_DIAGNOSTICS = previous;
    rmSync(directory, { recursive: true, force: true });
  });
  process.env.KOZANE_SOURCE_DIAGNOSTICS = output;
  t.mock.timers.enable({ apis: ["setInterval"] });
  const log = t.mock.method(console, "log", () => {});
  const reporter = new SourceWorkerDiagnostics();
  reporter.onInit({ config: { root: directory } });
  const first = { moduleId: join(directory, "first.test.ts"), state: () => "passed" };
  const second = { moduleId: join(directory, "second.test.ts") };
  const active = { module: first, fullName: "slow case" };
  reporter.onTestModuleStart(first);
  reporter.onTestModuleQueued(second);
  reporter.onTestCaseReady(active);
  reporter.onHookStart({ entity: active, name: "beforeEach" });
  t.mock.timers.tick(60_000);
  reporter.onHookEnd({ entity: active, name: "beforeEach" });
  reporter.onTestCaseResult(active);
  t.mock.timers.tick(60_000);
  reporter.onTestModuleEnd(first);
  t.mock.timers.tick(60_000);
  reporter.onTestModuleStart(second);
  reporter.onTestModuleEnd({ ...second, state: () => "passed" });
  reporter.onTestRunEnd([], [], "passed");
  t.mock.timers.tick(60_000);
  const snapshots = readFileSync(output, "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse)
    .filter((event) => event.event === "shard-progress");
  assert.equal(log.mock.callCount(), 3);
  assert.match(log.mock.calls[0].arguments[0], /slow case/);
  const loading = { file: "second.test.ts", phase: "loading" };
  const running = { file: "first.test.ts", phase: "running" };
  assert.deepEqual(
    snapshots.map(({ completed, pending }) => [completed, pending]),
    [
      [0, [{ ...running, test: "slow case", hook: "beforeEach" }, loading]],
      [0, [running, loading]],
      [1, [loading]],
    ],
  );
});

test("CI runs ten source shards per Node version and requires every parallel check before merging", () => {
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  const section = (name, next) =>
    workflow.slice(workflow.indexOf(`  ${name}:`), workflow.indexOf(`  ${next}:`));
  const source = section("source-tests", "wasm");
  assert.match(source, /node: \[24, node\]/);
  assert.equal(sourceShardCount, 10);
  assert.match(source, /shard: \[1, 2, 3, 4, 5, 6, 7, 8, 9, 10\]/);
  assert.match(source, /needs: source-plan/);
  assert.match(
    source,
    /timeout --verbose --kill-after=30s 30m pnpm test:coverage:shard \$\{\{ matrix.shard \}\} tmp\/source-shards/,
  );
  assert.match(source, /name: source-timing-input-\$\{\{ matrix.node \}\}/);
  assert.match(source, /if-no-files-found: error/);
  assert.match(source, /if: \$\{\{ !cancelled\(\) \}\}/);
  assert.match(section("wasm", "verify"), /pnpm test:capture:wasm/);
  const verify = section("verify", "browser-e2e");
  assert.match(verify, /needs: \[package-checks, source-tests, wasm\]/);
  for (const result of ["PACKAGE_RESULT", "SOURCE_RESULT", "WASM_RESULT"])
    assert.ok(verify.includes(`test "$${result}" = success`));
  assert.match(verify, /pnpm test:coverage:merge tmp\/source-shards/);
  assert.match(verify, /pattern: source-\$\{\{ matrix.node \}\}-\*/);
  assert.match(verify, /source-test-timings.json/);
  const plan = section("source-plan", "source-tests");
  assert.match(plan, /node-version: \$\{\{ matrix.node \}\}/);
  assert.match(plan, /node -p 'process.versions.node' > tmp\/source-node-version.txt/);
  assert.match(plan, /path: \|\s+tmp\/source-test-timings.json\s+tmp\/source-node-version.txt/);
  for (const consumer of [source, verify]) {
    assert.match(consumer, /node-version-file: tmp\/source-node-version.txt/);
    assert.doesNotMatch(consumer, /node-version: \$\{\{ matrix.node \}\}/);
    const download = consumer.indexOf("name: source-timing-input-${{ matrix.node }}");
    assert.ok(download > 0 && download < consumer.indexOf("uses: actions/setup-node@"));
  }
  assert.ok(!workflow.includes("continue-on-error"));
});

test("unmeasured suites use nearby timing samples before the global fallback", () => {
  const files = [
    "slow/a",
    "slow/b",
    "slow/c",
    "slow/d",
    "fast/a",
    "fast/b",
    "fast/c",
    "fast/d",
    "fast/e",
    "other/x",
  ];
  const timings = {
    "slow/a": 100,
    "slow/b": 110,
    "slow/c": 9000,
    "fast/a": 1,
    "fast/b": 2,
    "fast/c": 3,
    "fast/d": 4,
  };
  const weighted = Object.fromEntries(
    weightedSuites(files, timings, () => 2).map(({ file, cost }) => [file, cost]),
  );
  assert.equal(weighted["slow/d"], 110);
  assert.equal(weighted["fast/e"], 3);
  assert.equal(weighted["other/x"], 4);
  assert.equal(weighted["slow/c"], 9000);
});
