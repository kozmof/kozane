/** Scheduling estimates only. Test and coverage admission remain separate. */
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
export function readSourceTimings(file) {
  if (!existsSync(file)) return {};
  const timings = JSON.parse(readFileSync(file, "utf8"));
  if (
    !timings ||
    Array.isArray(timings) ||
    typeof timings !== "object" ||
    Object.values(timings).some((value) => !Number.isFinite(value) || value < 0)
  )
    throw new Error("Invalid source test timings");
  return timings;
}

/** Learn only from completed passing modules, including runs that failed elsewhere. */
export function updateSourceTimings(
  directory,
  {
    root = resolve(import.meta.dirname, ".."),
    file = join(root, "tmp/source-test-timings.json"),
  } = {},
) {
  const timings = readSourceTimings(file);
  const updates = new Map();
  let reports = 0;
  if (existsSync(directory))
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^shard-[1-8]$/.test(entry.name)) continue;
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
        updates.set(name, Math.max(updates.get(name) ?? 0, duration));
      }
    }
  for (const [name, duration] of updates) timings[name] = duration;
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
if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(updateSourceTimings(resolve(process.argv[2] ?? "tmp/source-shards"))));
