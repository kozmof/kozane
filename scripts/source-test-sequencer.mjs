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

/** Longest suites first, with file size as the estimate for suites without timings. */
export function balanceSourceSuites(
  files,
  count,
  timings = {},
  size = (file) => statSync(file).size,
) {
  if (!Number.isInteger(count) || count < 1) throw new Error("Invalid shard count");
  const measured = files.filter((file) => timings[file] > 0);
  const ratios = measured
    .map((file) => timings[file] / Math.max(1, size(file)))
    .sort((a, b) => a - b);
  const scale = ratios.length ? ratios[Math.floor(ratios.length / 2)] : 1;
  const weighted = files.map((file) => ({
    file,
    cost: Math.max(1, timings[file] ?? size(file) * scale),
  }));
  weighted.sort((a, b) => b.cost - a.cost || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const shards = Array.from({ length: count }, () => ({ files: [], cost: 0 }));
  for (const { file, cost } of weighted) {
    const shard = shards.reduce((least, current) => (current.cost < least.cost ? current : least));
    shard.files.push(file);
    shard.cost += cost;
  }
  return shards.map((shard) => shard.files);
}

export default class SourceTestSequencer extends BaseSequencer {
  async shard(specifications) {
    const root = this.ctx.config.root;
    const files = specifications.map((spec) => relative(root, spec.moduleId));
    const timings = readSourceTimings(resolve(root, "tmp/source-test-timings.json"));
    const { index, count } = this.ctx.config.shard;
    const assigned = new Set(
      balanceSourceSuites(files, count, timings, (file) => statSync(resolve(root, file)).size)[
        index - 1
      ],
    );
    return specifications.filter((spec) => assigned.has(relative(root, spec.moduleId)));
  }
}
