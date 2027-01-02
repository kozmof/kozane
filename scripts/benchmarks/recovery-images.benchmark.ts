/** Run through scripts/benchmark-recovery-images.config.ts. Fixture preparation is excluded. */
import { fixture } from "../../packages/kozane/src/test-utils/action-history-recovery-staging.js";
import { expect, it } from "vitest";
import { performance } from "node:perf_hooks";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import {
  installRegisteredRecoveryBundleLocalSnapshot,
  installRegisteredRecoveryBundleSharedSnapshot,
} from "../../packages/kozane/src/lib/server/recovery-bundle-installation.js";
import { installRegisteredRecoveryBundleImages } from "../../packages/kozane/src/lib/server/recovery-image-installation.js";

const samples = Number(process.env.KOZANE_BENCHMARK_SAMPLES ?? 5);
const observations: object[] = [];
for (let sample = 0; sample < samples; sample++) {
  it(`measures committed recovery image installation sample ${sample + 1}`, async () => {
    const f = await fixture();
    await installRegisteredRecoveryBundleLocalSnapshot(f.options);
    await installRegisteredRecoveryBundleSharedSnapshot(f.options);
    const writers: number[] = [];
    const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
      read: (work) => withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle)),
      write: async (work) => {
        let start: number | undefined;
        try {
          return await withTx(f.destination, (tx) => {
            start = performance.now();
            return work(tx);
          });
        } finally {
          if (start !== undefined) writers.push(performance.now() - start);
        }
      },
    });
    const started = performance.now(),
      cpu = process.cpuUsage();
    const installed = await installRegisteredRecoveryBundleImages({
      ...f.options,
      destination: db,
    });
    const elapsedMs = performance.now() - started,
      usage = process.cpuUsage(cpu);
    expect(installed.copied).toBe(f.source.bundle.index.manifest.entries.length);
    const observation = {
      sample: sample + 1,
      images: installed.copied,
      elapsedMs,
      cpuMs: (usage.user + usage.system) / 1000,
      maxWriterMs: Math.max(...writers),
      totalWriterMs: writers.reduce((a, b) => a + b, 0),
      writerPhases: writers,
    };
    observations.push(observation);
    console.log(JSON.stringify(observation));
    const output = process.env.KOZANE_BENCHMARK_OUTPUT;
    if (output) {
      mkdirSync(dirname(resolve(output)), { recursive: true });
      writeFileSync(
        output,
        JSON.stringify(
          { node: process.version, platform: process.platform, samples, observations },
          null,
          2,
        ) + "\n",
      );
    }
  });
}
