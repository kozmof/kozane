import { existsSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { BaseSequencer } from "vitest/node";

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

function weightedSuites(files, timings, size) {
  const measured = files.filter((file) => timings[file] > 0);
  const ratios = measured
    .map((file) => timings[file] / Math.max(1, size(file)))
    .sort((a, b) => a - b);
  const scale = ratios.length ? ratios[Math.floor(ratios.length / 2)] : 1;
  return files.map((file) => ({
    file,
    cost: Math.max(1, timings[file] ?? size(file) * scale),
  }));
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
  const weighted = weightedSuites(files, timings, size);
  weighted.sort((a, b) => b.cost - a.cost || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const lanes = Array.from({ length: count * workers }, () => ({ files: [], cost: 0 }));
  for (const { file, cost } of weighted) {
    const lane = lanes.reduce((least, current) => (current.cost < least.cost ? current : least));
    lane.files.push(file);
    lane.cost += cost;
  }
  return Array.from({ length: count }, (_, index) =>
    lanes.flatMap((lane, offset) => (offset % count === index ? lane.files : [])),
  );
}

export default class SourceTestSequencer extends BaseSequencer {
  async shard(specifications) {
    const root = this.ctx.config.root;
    const files = specifications.map((spec) => relative(root, spec.moduleId));
    const timings = readSourceTimings(resolve(root, "tmp/source-test-timings.json"));
    const { index, count } = this.ctx.config.shard;
    const assigned = new Set(
      balanceSourceSuites(files, count, timings, (file) => statSync(resolve(root, file)).size, 2)[
        index - 1
      ],
    );
    return specifications.filter((spec) => assigned.has(relative(root, spec.moduleId)));
  }

  async sort(specifications) {
    const root = this.ctx.config.root;
    const files = specifications.map((spec) => relative(root, spec.moduleId));
    const timings = readSourceTimings(resolve(root, "tmp/source-test-timings.json"));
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
