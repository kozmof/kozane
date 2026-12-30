/** Run partial coverage in CI, then require complete test and coverage evidence. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  sourceCoveragePlan,
  verifySourceCoverageResults,
  verifySuccessfulSourceResults,
} from "./check-source-coverage.mjs";
import { forecastSourceShard } from "./source-test-sequencer.mjs";
import { readSourceTimings, sourceShardCount } from "./source-test-timings.mjs";
export { sourceShardCount };
const repository = resolve(import.meta.dirname, "..");
const digest = (value) => createHash("sha256").update(value).digest("hex");

export function sourceTestFiles(root = repository) {
  function walk(directory) {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const file = join(directory, entry.name);
      return entry.isDirectory()
        ? walk(file)
        : entry.isFile() && entry.name.endsWith(".test.ts")
          ? [relative(root, file)]
          : [];
    });
  }
  return ["packages/kozane/src", "packages/client/tests"]
    .flatMap((directory) => walk(join(root, directory)))
    .sort();
}

function inventory(report, root) {
  verifySuccessfulSourceResults(report);
  return report.testResults.map((suite) => relative(root, resolve(suite.name))).sort();
}

export function verifySourceInventory(actual, expected) {
  if (
    actual.length !== expected.length ||
    new Set(actual).size !== expected.length ||
    expected.some((file) => !actual.includes(file))
  )
    throw new Error("Source shard inventory has missing, duplicate or unexpected suites");
}

export function sourceShardIdentity(root, env) {
  const versionFile = join(root, "tmp/source-node-version.txt");
  if (existsSync(versionFile)) {
    const planned = readFileSync(versionFile, "utf8").trim();
    if (planned !== process.versions.node)
      throw new Error(
        `Source Node version mismatch: expected ${planned}, received ${process.versions.node}`,
      );
  }
  const files = sourceTestFiles(root);
  return {
    version: 1,
    count: sourceShardCount,
    revision: env.GITHUB_SHA ?? "local",
    node: process.version,
    inventoryDigest: digest(
      JSON.stringify(files.map((file) => [file, digest(readFileSync(join(root, file)))])),
    ),
  };
}

export function checkSourceShard(
  index,
  directory,
  { run = execFileSync, env = process.env, root = repository } = {},
) {
  if (!Number.isInteger(index) || index < 1 || index > sourceShardCount)
    throw new Error("Invalid source shard index");
  const identity = sourceShardIdentity(root, env);
  const timings = readSourceTimings(join(root, "tmp/source-test-timings.json"), root);
  const timingsDigest = digest(JSON.stringify(timings));
  const output = join(resolve(directory), `shard-${index}`);
  mkdirSync(resolve(directory), { recursive: true });
  // Refuse stale evidence instead of mixing two test attempts.
  mkdirSync(output);
  const plan = sourceCoveragePlan(env);
  const args = [...plan.args];
  args[args.indexOf("--config") + 1] = "vitest.source-shard.config.ts";
  const started = performance.now();
  run(
    process.execPath,
    [
      ...args,
      `--shard=${index}/${sourceShardCount}`,
      "--reporter=default",
      "--reporter=json",
      "--reporter=blob",
      "--reporter=./scripts/source-worker-diagnostics.mjs",
      "--outputFile.json=" + join(output, "results.json"),
      "--outputFile.blob=" + join(output, "blob.json"),
    ],
    {
      cwd: root,
      env: { ...plan.env, KOZANE_SOURCE_DIAGNOSTICS: join(output, "worker-events.jsonl") },
      stdio: "inherit",
    },
  );
  const elapsedMs = Math.round(performance.now() - started);
  const results = join(output, "results.json");
  const report = JSON.parse(readFileSync(results, "utf8"));
  const suites = inventory(report, root);
  if (
    !suites.length ||
    new Set(suites).size !== suites.length ||
    !statSync(join(output, "blob.json")).size
  )
    throw new Error("Source shard produced empty or duplicate evidence");
  // The blob is the coverage input. Keep all assertions and timings for independent checks.
  if (report.coverageMap) {
    delete report.coverageMap;
    writeFileSync(results, JSON.stringify(report));
  }
  const { measured, predictedMs } = forecastSourceShard(
    suites,
    timings,
    (file) => statSync(join(root, file)).size,
    2,
  );
  writeFileSync(
    join(output, "manifest.json"),
    JSON.stringify(
      { ...identity, index, timingsDigest, suites, measured, predictedMs, elapsedMs },
      null,
      2,
    ),
  );
  console.log(`Source shard ${index}/${sourceShardCount} completed ${suites.length} suites`);
}

export function mergeSourceShards(
  directory,
  { run = execFileSync, env = process.env, root = repository } = {},
) {
  const expected = sourceTestFiles(root);
  const identity = sourceShardIdentity(root, env);
  const shards = Array.from({ length: sourceShardCount }, (_, index) => `shard-${index + 1}`);
  const entries = new Set(readdirSync(directory));
  if (entries.size !== shards.length || shards.some((shard) => !entries.has(shard)))
    throw new Error("Missing or unexpected source shard artifacts");
  let timingsDigest;
  const suites = [];
  const temporary = mkdtempSync(join(tmpdir(), "kozane-coverage-merge-"));
  try {
    for (const [offset, shard] of shards.entries()) {
      const input = join(directory, shard);
      const manifest = JSON.parse(readFileSync(join(input, "manifest.json"), "utf8"));
      for (const [key, value] of Object.entries({ ...identity, index: offset + 1 }))
        if (manifest[key] !== value)
          throw new Error(
            `Source shard ${shard} has mismatched ${key}: expected ${JSON.stringify(value)}, received ${JSON.stringify(manifest[key])}`,
          );
      if (
        typeof manifest.timingsDigest !== "string" ||
        (timingsDigest && timingsDigest !== manifest.timingsDigest)
      )
        throw new Error("Source shards used different timing inputs");
      timingsDigest = manifest.timingsDigest;
      const report = JSON.parse(readFileSync(join(input, "results.json"), "utf8"));
      const actual = inventory(report, root);
      if (JSON.stringify(actual) !== JSON.stringify(manifest.suites))
        throw new Error("Source shard manifest differs from its report");
      suites.push(...actual);
      if (!statSync(join(input, "blob.json")).size) throw new Error("Empty source coverage blob");
      copyFileSync(join(input, "blob.json"), join(temporary, shard + ".json"));
    }
    verifySourceInventory(suites, expected);
    const output = join(root, "tmp/source-merged");
    mkdirSync(output, { recursive: true });
    const reportFile = join(output, "results.json");
    rmSync(reportFile, { force: true });
    const plan = sourceCoveragePlan(env);
    run(
      process.execPath,
      [
        ...plan.args,
        "--merge-reports=" + temporary,
        "--reporter=default",
        "--reporter=json",
        "--outputFile=" + reportFile,
      ],
      { cwd: root, env: plan.env, stdio: "inherit" },
    );
    const report = JSON.parse(readFileSync(reportFile, "utf8"));
    verifySourceInventory(inventory(report, root), expected);
    verifySourceCoverageResults(report);
    const timings = Object.fromEntries(
      report.testResults
        .map((suite) => [
          relative(root, resolve(suite.name)),
          Math.max(1, suite.endTime - suite.startTime),
        ])
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
    if (Object.values(timings).some((value) => !Number.isFinite(value)))
      throw new Error("Missing source suite durations");
    writeFileSync(join(root, "tmp/source-test-timings.json"), JSON.stringify(timings, null, 2));
    console.log(`Merged ${sourceShardCount} source shards and verified ${expected.length} suites`);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

export function checkSourceShards(args, options) {
  if (
    args.length === 3 &&
    args[0] === "shard" &&
    /^[1-9]\d*$/.test(args[1]) &&
    Number(args[1]) <= sourceShardCount
  )
    return checkSourceShard(Number(args[1]), args[2], options);
  if (args.length === 2 && args[0] === "merge") return mergeSourceShards(args[1], options);
  throw new Error(
    `Usage: check-source-shards.mjs shard <1-${sourceShardCount}> <directory> | merge <directory>`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    checkSourceShards(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = Number.isInteger(error.status) && error.status > 0 ? error.status : 1;
  }
}
