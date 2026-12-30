/** Scheduling estimates only. Test and coverage admission remain separate. */
import {
  appendFileSync,
  statSync,
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
export const sourceShardCount = 10;
const validDuration = (value) => Number.isFinite(value) && value >= 0;

// Legacy source caches and browser reports contain only numeric estimates.
function readHistory(file) {
  if (!existsSync(file)) return {};
  const timings = JSON.parse(readFileSync(file, "utf8"));
  if (
    !timings ||
    Array.isArray(timings) ||
    typeof timings !== "object" ||
    Object.values(timings).some(
      (value) =>
        !validDuration(value) &&
        !(
          validDuration(value?.estimate) &&
          validDuration(value.sample) &&
          Number.isSafeInteger(value.bytes) &&
          value.bytes >= 0
        ),
    )
  )
    throw new Error("Invalid source test timings");
  return timings;
}

function comparable(entry, bytes) {
  return typeof entry === "number" || Math.abs(bytes - entry.bytes) <= entry.bytes / 4;
}

export function readSourceTimings(file, root) {
  const estimates = {};
  for (const [name, entry] of Object.entries(readHistory(file))) {
    if (typeof entry === "number") estimates[name] = entry;
    else if (
      !root ||
      (name.startsWith("packages/") &&
        !name.includes("..") &&
        existsSync(join(root, name)) &&
        comparable(entry, statSync(join(root, name)).size))
    )
      estimates[name] = entry.estimate;
  }
  return estimates;
}

// Weight the most recent successful run by one third to limit the effect of runner stalls.
export function estimateDuration(previous, duration) {
  return previous > 0 ? previous + (duration - previous) / 3 : duration;
}

function observe(previous, sample, bytes) {
  // A split suite must not inherit the old file's full cost.
  if (!previous || !comparable(previous, bytes)) return { estimate: sample, sample, bytes };
  const estimate = previous.estimate ?? previous;
  // Respond faster to two consecutive shifts in the same direction.
  const sustained =
    (previous.sample > estimate * 1.25 && sample > estimate * 1.25) ||
    (previous.sample < estimate * 0.75 && sample < estimate * 0.75);
  return {
    estimate: sustained
      ? estimate + (2 * (sample - estimate)) / 3
      : estimateDuration(estimate, sample),
    sample,
    bytes,
  };
}

/** Learn only from completed passing modules, including runs that failed elsewhere. */
export function updateSourceTimings(
  directory,
  {
    root = resolve(import.meta.dirname, ".."),
    file = join(root, "tmp/source-test-timings.json"),
  } = {},
) {
  const timings = readHistory(file);
  const updates = new Map();
  let reports = 0;
  if (existsSync(directory))
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (
        !entry.isDirectory() ||
        !/^shard-[1-9]\d*$/.test(entry.name) ||
        Number(entry.name.slice(6)) > sourceShardCount
      )
        continue;
      const shard = join(directory, entry.name);
      let report, events;
      try {
        report = JSON.parse(readFileSync(join(shard, "results.json"), "utf8"));
        events = readFileSync(join(shard, "worker-events.jsonl"), "utf8")
          .split("\n")
          .flatMap((line) => {
            try {
              return [JSON.parse(line)];
            } catch {
              return [];
            }
          });
      } catch {
        continue;
      }
      if (!Array.isArray(report?.testResults)) continue;
      reports++;
      // Isolated forks include process startup, module imports, hooks and shutdown.
      const workers = new Map();
      for (const event of events)
        if (
          event?.event === "worker-exit" &&
          event.expected === true &&
          Array.isArray(event.files) &&
          event.files.length === 1 &&
          validDuration(event.elapsedMs)
        )
          workers.set(event.files[0], event.elapsedMs);
      const completed = new Set(
        events
          .filter((event) => event?.event === "suite-end" && event.state === "passed")
          .map((event) => event.file),
      );
      for (const suite of report.testResults ?? []) {
        if (typeof suite?.name !== "string") continue;
        const name = relative(root, resolve(suite.name));
        const duration = suite.endTime - suite.startTime;
        if (
          suite.status !== "passed" ||
          !completed.has(name) ||
          ![
            join("packages", "kozane", "src") + sep,
            join("packages", "client", "tests") + sep,
          ].some((prefix) => name.startsWith(prefix)) ||
          !name.endsWith(".test.ts") ||
          !existsSync(join(root, name)) ||
          !Number.isFinite(suite.startTime) ||
          !Number.isFinite(suite.endTime) ||
          !Number.isFinite(duration) ||
          duration <= 0 ||
          !Array.isArray(suite.assertionResults) ||
          !suite.assertionResults.some((result) => result?.status === "passed") ||
          !suite.assertionResults.every((result) =>
            ["passed", "pending", "todo", "skipped"].includes(result?.status),
          )
        )
          continue;
        updates.set(name, Math.max(updates.get(name) ?? 0, duration, workers.get(name) ?? 0));
      }
    }
  for (const [name, duration] of updates)
    timings[name] = observe(timings[name], duration, statSync(join(root, name)).size);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify(
      Object.fromEntries(Object.entries(timings).sort(([a], [b]) => a.localeCompare(b))),
      null,
      2,
    ),
  );
  return { reports, updated: updates.size, retained: Object.keys(timings).length - updates.size };
}
export function updateBrowserTimings(directory, file, root = resolve(import.meta.dirname, "..")) {
  const timings = readSourceTimings(file);
  let updated = 0;
  for (const name of readdirSync(directory)) {
    if (!/^browser-[1-4]\.json$/.test(name)) continue;
    const report = JSON.parse(readFileSync(join(directory, name), "utf8"));
    if (!report.success) continue;
    for (const suite of report.testResults) {
      const path = relative(root, resolve(suite.name));
      const duration = suite.endTime - suite.startTime;
      if (
        suite.status !== "passed" ||
        !suite.assertionResults.length ||
        !suite.assertionResults.every((test) => test.status === "passed") ||
        !Number.isFinite(duration) ||
        duration <= 0 ||
        path.startsWith("..") ||
        !path.endsWith(".test.ts") ||
        !existsSync(join(root, path))
      )
        continue;
      timings[path] = estimateDuration(timings[path], duration);
      updated++;
    }
  }
  writeFileSync(file, JSON.stringify(timings, null, 2));
  return { updated };
}

export function sourceTimingSummary(directory) {
  const rows = [
    "### Source coverage on Node " + process.versions.node,
    "",
    "| Shard | Timed suites | Predicted | Vitest elapsed |",
    "| --- | ---: | ---: | ---: |",
  ];
  const seconds = (ms) => Math.round(ms / 1000) + "s";
  for (let i = 1; i <= sourceShardCount; i++) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(join(directory, "shard-" + i, "manifest.json"), "utf8"));
    } catch {
      // Cancelled or failed shards may have partial reports but no completion manifest.
    }
    if (
      !validDuration(manifest?.elapsedMs) ||
      !Array.isArray(manifest.suites) ||
      !Number.isInteger(manifest.measured)
    ) {
      rows.push(`| ${i} | — | — | incomplete |`);
      continue;
    }
    const predicted = validDuration(manifest.predictedMs)
      ? seconds(manifest.predictedMs)
      : "cold cache";
    rows.push(
      `| ${i} | ${manifest.measured}/${manifest.suites.length} | ${predicted} | ${seconds(manifest.elapsedMs)} |`,
    );
  }
  return rows.join("\n") + "\n";
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const directory = resolve(process.argv[2] ?? "tmp/source-shards");
  if (process.argv[3] !== "--browser" && process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, sourceTimingSummary(directory));
  console.log(
    JSON.stringify(
      process.argv[3] === "--browser"
        ? updateBrowserTimings(directory, resolve("tmp/browser-test-timings.json"))
        : updateSourceTimings(directory),
    ),
  );
}
