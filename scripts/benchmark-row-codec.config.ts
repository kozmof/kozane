import source from "../vitest.source-base.config.js";
import { defineConfig } from "vitest/config";
import { sourceWorkerPool } from "./source-worker-diagnostics.mjs";

export default defineConfig({
  ...source,
  test: {
    ...source.test,
    pool: sourceWorkerPool,
    include: ["scripts/benchmarks/row-codec.benchmark.ts"],
    maxWorkers: 1,
    testTimeout: 120_000,
  },
});
