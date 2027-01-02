import source from "../vitest.source-base.config.js";
import { defineConfig } from "vitest/config";

export default defineConfig({
  ...source,
  test: {
    ...source.test,
    include: ["scripts/benchmarks/recovery-images.benchmark.ts"],
    maxWorkers: 1,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
