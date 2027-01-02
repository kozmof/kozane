import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appendFileSync,
  renameSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  readSourceTimings,
  sourceTimingSummary,
  updateBrowserTimings,
  updateSourceTimings,
} from "./source-test-timings.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "kozane-timing-learning-"));
  const directory = join(root, "tmp/source-shards");
  const file = join(root, "tmp/source-test-timings.json");
  mkdirSync(join(root, "packages/kozane/src"), { recursive: true });
  mkdirSync(join(directory, "shard-1"), { recursive: true });
  for (const name of ["passed", "failed", "unfinished", "skipped"])
    writeFileSync(join(root, `packages/kozane/src/${name}.test.ts`), "");
  writeFileSync(
    file,
    JSON.stringify({
      "packages/kozane/src/failed.test.ts": 800,
      "packages/kozane/src/unfinished.test.ts": 900,
    }),
  );
  const suite = (name, status = "passed", assertion = "passed") => ({
    name: join(root, `packages/kozane/src/${name}.test.ts`),
    status,
    startTime: 100,
    endTime: 350,
    assertionResults: [{ status: assertion }],
  });
  const report = (suites, events) => {
    writeFileSync(
      join(directory, "shard-1/results.json"),
      JSON.stringify({ success: false, testResults: suites }),
    );
    writeFileSync(
      join(directory, "shard-1/worker-events.jsonl"),
      events
        .map((name) =>
          JSON.stringify({
            event: "suite-end",
            file: `packages/kozane/src/${name}.test.ts`,
            state: "passed",
          }),
        )
        .join("\n") + '\n{"event":',
    );
  };
  return {
    root,
    directory,
    file,
    suite,
    report,
    read: () => readSourceTimings(file, root),
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("learns completed passing suites from a failed run while retaining earlier estimates", () => {
  const f = fixture();
  try {
    f.report(
      [
        f.suite("passed"),
        f.suite("failed", "failed", "failed"),
        f.suite("unfinished"),
        f.suite("skipped", "passed", "pending"),
      ],
      ["passed", "skipped"],
    );
    assert.deepEqual(updateSourceTimings(f.directory, f), { reports: 1, updated: 1, retained: 2 });
    assert.deepEqual(f.read(), {
      "packages/kozane/src/passed.test.ts": 250,
      "packages/kozane/src/failed.test.ts": 800,
      "packages/kozane/src/unfinished.test.ts": 900,
    });
  } finally {
    f.close();
  }
});

test("refuses failed assertions, invalid durations and missing completion evidence", () => {
  const f = fixture();
  try {
    const invalid = [
      f.suite("passed", "passed", "failed"),
      { ...f.suite("passed"), endTime: 99 },
      { ...f.suite("passed"), endTime: "350" },
      { ...f.suite("passed"), endTime: undefined },
    ];
    for (const suite of invalid) {
      f.report([suite], ["passed"]);
      assert.equal(updateSourceTimings(f.directory, f).updated, 0);
    }
    f.report([f.suite("passed")], []);
    assert.equal(updateSourceTimings(f.directory, f).updated, 0);
    assert.equal(f.read()["packages/kozane/src/failed.test.ts"], 800);
  } finally {
    f.close();
  }
});

test("preserves timings when reports are absent or truncated and ignores unknown suites", () => {
  const f = fixture();
  try {
    assert.equal(updateSourceTimings(f.directory, f).updated, 0);
    f.report([f.suite("unknown")], ["unknown"]);
    assert.equal(updateSourceTimings(f.directory, f).updated, 0);
    writeFileSync(join(f.directory, "shard-1/results.json"), '{"testResults":');
    assert.equal(updateSourceTimings(f.directory, f).updated, 0);
    assert.equal(f.read()["packages/kozane/src/unfinished.test.ts"], 900);
  } finally {
    f.close();
  }
});

test("CI refreshes estimates independently of verification and keeps every gate", () => {
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  const timing = workflow.slice(
    workflow.indexOf("  source-timings:"),
    workflow.indexOf("  # Keep the existing required status names"),
  );
  assert.match(timing, /!cancelled\(\) && needs\.source-plan\.result == 'success'/);
  assert.match(timing, /needs: \[source-plan, source-tests\]/);
  assert.match(timing, /node: \[24, node\]/);
  assert.match(timing, /node-version-file: tmp\/source-node-version\.txt/);
  assert.match(timing, /node scripts\/source-test-timings\.mjs tmp\/source-shards/);
  assert.ok(timing.includes("github.run_id") && timing.includes("github.run_attempt"));
  const verify = workflow.slice(
    workflow.indexOf("  verify:"),
    workflow.indexOf("  browser-capture:"),
  );
  assert.match(verify, /needs: \[package-checks, source-tests, wasm\]/);
  assert.match(verify, /pnpm test:coverage:merge tmp\/source-shards/);
  assert.doesNotMatch(verify, /actions\/cache\/save/);
  assert.doesNotMatch(workflow, /continue-on-error/);
  assert.ok(readFileSync("package.json", "utf8").includes("scripts/source-test-timings.test.mjs"));
});

test("new passing observations smooth existing estimates and leave failed suites alone", () => {
  const f = fixture();
  try {
    f.report([f.suite("unfinished"), f.suite("failed", "failed", "failed")], ["unfinished"]);
    updateSourceTimings(f.directory, f);
    assert.equal(f.read()["packages/kozane/src/unfinished.test.ts"], 900 + (250 - 900) / 3);
    assert.equal(f.read()["packages/kozane/src/failed.test.ts"], 800);
  } finally {
    f.close();
  }
});

test("browser scheduling learns only from successful browser reports", () => {
  const f = fixture();
  try {
    const report = {
      success: true,
      testResults: [
        f.suite("passed"),
        f.suite("failed", "failed", "failed"),
        f.suite("skipped", "passed", "pending"),
      ],
    };
    writeFileSync(join(f.directory, "browser-1.json"), JSON.stringify(report));
    writeFileSync(
      join(f.directory, "browser-2.json"),
      JSON.stringify({
        success: false,
        testResults: [f.suite("unfinished")],
      }),
    );
    const file = join(f.root, "tmp/browser-test-timings.json");
    assert.deepEqual(updateBrowserTimings(f.directory, file, f.root), { updated: 1 });
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
      "packages/kozane/src/passed.test.ts": 250,
    });
    assert.equal(f.read()["packages/kozane/src/passed.test.ts"], undefined);
  } finally {
    f.close();
  }
});

test("uses complete fork time for an isolated suite in shard 10 and resets after a split", () => {
  const f = fixture();
  try {
    const name = "packages/kozane/src/passed.test.ts";
    writeFileSync(join(f.root, name), "x".repeat(100));
    f.report([f.suite("passed")], ["passed"]);
    const shard = join(f.directory, "shard-10");
    renameSync(join(f.directory, "shard-1"), shard);
    const exit = { event: "worker-exit", expected: true, files: [name], elapsedMs: 1200 };
    for (const event of [
      exit,
      { ...exit, expected: false, elapsedMs: 4000 },
      { ...exit, files: [name, "other.test.ts"], elapsedMs: 5000 },
    ])
      appendFileSync(join(shard, "worker-events.jsonl"), "\n" + JSON.stringify(event));
    assert.equal(updateSourceTimings(f.directory, f).updated, 1);
    assert.equal(f.read()[name], 1200);
    writeFileSync(join(f.root, name), "x".repeat(80));
    assert.equal(f.read()[name], 1200);
    writeFileSync(join(f.root, name), "x".repeat(40));
    assert.equal(f.read()[name], undefined);
    appendFileSync(
      join(shard, "worker-events.jsonl"),
      "\n" + JSON.stringify({ ...exit, elapsedMs: 400 }),
    );
    updateSourceTimings(f.directory, f);
    assert.equal(f.read()[name], 400);
  } finally {
    f.close();
  }
});

test("reacts faster to repeated shifts while smoothing a single slow run", () => {
  const f = fixture();
  try {
    const name = "packages/kozane/src/passed.test.ts";
    for (const duration of [300, 1200, 1200]) {
      f.report([{ ...f.suite("passed"), endTime: 100 + duration }], ["passed"]);
      updateSourceTimings(f.directory, f);
      if (duration === 300) assert.equal(f.read()[name], 300);
    }
    assert.equal(f.read()[name], 1000);
    f.report([{ ...f.suite("passed"), endTime: 500 }], ["passed"]);
    updateSourceTimings(f.directory, f);
    assert.equal(f.read()[name], 800);
    updateSourceTimings(f.directory, f);
    assert.equal(f.read()[name], 800 - 800 / 3);
  } finally {
    f.close();
  }
});

test("summarizes forecasts, cold caches and missing manifests independently of coverage", () => {
  const f = fixture();
  try {
    const manifest = { suites: ["a", "b"], measured: 1, predictedMs: 14000, elapsedMs: 17120 };
    writeFileSync(join(f.directory, "shard-1/manifest.json"), JSON.stringify(manifest));
    mkdirSync(join(f.directory, "shard-10"));
    writeFileSync(
      join(f.directory, "shard-10/manifest.json"),
      JSON.stringify({ ...manifest, measured: 0, predictedMs: null }),
    );
    const text = sourceTimingSummary(f.directory);
    assert.ok(text.includes("| 1 | 1/2 | 14s | 17s |"));
    assert.ok(text.includes("| 2 | — | — | incomplete |"));
    assert.ok(text.includes("| 10 | 0/2 | cold cache | 17s |"));
  } finally {
    f.close();
  }
});
