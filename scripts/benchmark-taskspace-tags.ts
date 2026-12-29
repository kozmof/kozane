/** Run with node --import tsx scripts/benchmark-taskspace-tags.ts. */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  clearTaskspaceTagCache,
  scanTaskspaceTagsAsync,
} from "../packages/kozane/src/lib/server/taskspace-tags.js";

const root = await mkdtemp(join(tmpdir(), "kozane-tags-"));
try {
  const files = 400;
  const content = "plain text ".repeat(1024) + ":benchmark";
  for (let n = 0; n < files; n++) await writeFile(join(root, n + ".txt"), content);
  for (let sample = 0; sample < 5; sample++) {
    clearTaskspaceTagCache();
    for (const cache of ["cold", "warm"]) {
      const start = performance.now();
      let previous = start,
        maxGapMs = 0,
        ticks = 0;
      const tick = () => {
        const now = performance.now();
        maxGapMs = Math.max(maxGapMs, now - previous);
        previous = now;
        ticks++;
      };
      const timer = setInterval(tick, 1);
      const result = await scanTaskspaceTagsAsync(root, "fixture").finally(() =>
        clearInterval(timer),
      );
      tick();
      assert.equal(result.hits.length, files);
      assert.deepEqual(result.truncated, []);
      assert.equal(result.changed, cache === "cold");
      console.log(
        JSON.stringify({
          sample,
          cache,
          files,
          elapsedMs: previous - start,
          maxGapMs,
          timerTicks: ticks - 1,
        }),
      );
    }
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
