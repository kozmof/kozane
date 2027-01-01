import { statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { BaseSequencer } from "vitest/node";

import { readSourceTimings } from "./source-test-timings.mjs";
export { readSourceTimings } from "./source-test-timings.mjs";

function category(file) {
  if (/[/\\]lib[/\\]server[/\\].*recovery/.test(file)) return "recovery";
  if (file.includes("image-crash")) return "image-crash";
  return dirname(file);
}

export function weightedSuites(files, timings, size) {
  const ratios = [];
  const groups = new Map();
  for (const file of files) {
    if (!(timings[file] > 0)) continue;
    const ratio = timings[file] / Math.max(1, size(file));
    ratios.push(ratio);
    const key = category(file);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ratio);
  }
  const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const scale = median(ratios) ?? 1;
  const scales = new Map();
  for (const [key, group] of groups) if (group.length >= 3) scales.set(key, median(group));
  return files.map((file) => ({
    file,
    cost:
      timings[file] > 0
        ? timings[file]
        : Math.max(1, size(file) * (scales.get(category(file)) ?? scale)),
  }));
}

function assignWorkers(files, timings, size, workers) {
  const weighted = weightedSuites(files, timings, size);
  weighted.sort((a, b) => b.cost - a.cost || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const lanes = Array.from({ length: workers }, () => ({ files: [], cost: 0 }));
  for (const { file, cost } of weighted) {
    const lane = lanes.reduce((least, current) => (current.cost < least.cost ? current : least));
    lane.files.push(file);
    lane.cost += cost;
  }
  return lanes;
}

export function forecastSourceShard(files, timings, size, workers) {
  const measured = files.filter((file) => timings[file] > 0).length;
  // Cold runs use byte counts as weights, which cannot predict wall time.
  if (!measured) return { measured, predictedMs: null };
  const lanes = assignWorkers(files, timings, size, workers);
  return { measured, predictedMs: Math.round(Math.max(...lanes.map((lane) => lane.cost))) };
}

/** Balance execution lanes, then group them into shards with the same worker budget. */
export function balanceSourceSuites(
  files,
  count,
  timings = {},
  size = (file) => statSync(file).size,
  workers = 1,
) {
  if (!Number.isInteger(count) || count < 1) throw new Error("Invalid shard count");
  if (!Number.isInteger(workers) || workers < 1) throw new Error("Invalid worker count");
  const lanes = assignWorkers(files, timings, size, count * workers);
  return Array.from({ length: count }, (_, index) =>
    lanes.flatMap((lane, offset) => (offset % count === index ? lane.files : [])),
  );
}

export default class SourceTestSequencer extends BaseSequencer {
  async shard(specifications) {
    const root = this.ctx.config.root;
    const files = specifications.map((spec) => relative(root, spec.moduleId));
    const timings = readSourceTimings(resolve(root, "tmp/source-test-timings.json"), root);
    const { index, count } = this.ctx.config.shard;
    const assigned = new Set(
      balanceSourceSuites(files, count, timings, (file) => statSync(resolve(root, file)).size, 2)[
        index - 1
      ],
    );
    if (process.env.KOZANE_SOURCE_DIAGNOSTICS)
      console.log(`[source-shard] Shard ${index}/${count} selected ${assigned.size} suites`);
    return specifications.filter((spec) => assigned.has(relative(root, spec.moduleId)));
  }

  async sort(specifications) {
    const root = this.ctx.config.root;
    const files = specifications.map((spec) => relative(root, spec.moduleId));
    const timings = readSourceTimings(resolve(root, "tmp/source-test-timings.json"), root);
    const costs = new Map(
      weightedSuites(files, timings, (file) => statSync(resolve(root, file)).size).map(
        ({ file, cost }) => [file, cost],
      ),
    );
    return [...specifications].sort((a, b) => {
      const left = relative(root, a.moduleId),
        right = relative(root, b.moduleId);
      return costs.get(right) - costs.get(left) || (left < right ? -1 : left > right ? 1 : 0);
    });
  }
}
