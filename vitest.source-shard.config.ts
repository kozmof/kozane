import { defineConfig } from "vitest/config";
import source, { sourceProjects } from "./vitest.source.config.ts";
import SourceTestSequencer from "./scripts/source-test-sequencer.mjs";
import { sourceWorkerPool } from "./scripts/source-worker-diagnostics.mjs";

// Partial coverage cannot satisfy global thresholds. The merge uses the original
// source configuration and enforces those thresholds across every shard.
export default defineConfig({
  ...source,
  test: {
    ...source.test,
    pool: sourceWorkerPool,
    projects: sourceProjects.map((project) => ({
      ...project,
      test: { ...project.test, pool: sourceWorkerPool },
    })),
    sequence: { sequencer: SourceTestSequencer },
    coverage: { ...source.test?.coverage, reporter: [], thresholds: undefined },
  },
});
