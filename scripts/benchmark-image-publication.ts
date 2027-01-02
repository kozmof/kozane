/** Compare source reads inside/outside the same production publication transaction. */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { withTx, configureActionConnection } from "@kozane/core/database";
import { sql } from "drizzle-orm";
import type { AssetManifestEntry } from "@kozane/core";
import { benchmarkDatabase } from "./benchmarks/native-database.js";
import {
  reserveAssetManifest,
  readAssetManifest,
} from "../packages/kozane/src/db/api/asset-manifest.js";
import { lockImageAssetWork } from "../packages/kozane/src/db/api/image-upload.js";
import {
  publishRecoveryImage,
  readRecoveryImageBytes,
} from "../packages/kozane/src/lib/server/recovery-image-files.js";
import { retainImageManifestInTx } from "../packages/kozane/src/lib/server/image-manifest-retention.js";

const samples = Number(process.env.KOZANE_BENCHMARK_SAMPLES ?? 5);
assert.ok(Number.isSafeInteger(samples) && samples > 0);
const observations = [];
for (let sample = 0; sample < samples; sample++) {
  for (const prepared of sample % 2 ? [true, false] : [false, true]) {
    const root = await mkdtemp(join(tmpdir(), "kozane-image-publication-benchmark-"));
    const source = join(root, "source"),
      destination = join(root, "destination");
    const database = await benchmarkDatabase();
    try {
      await mkdir(join(source, ".kozane/assets/images"), { recursive: true });
      await mkdir(destination);
      const entries: AssetManifestEntry[] = [];
      for (let n = 0; n < 8; n++) {
        const filename = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}.svg`;
        const bytes = Buffer.alloc(1024 * 1024, n);
        const name = `.kozane/assets/images/${filename}`;
        await writeFile(join(source, name), bytes);
        entries.push({
          name,
          byteLength: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        });
      }
      const manifest = { version: 1 as const, entries },
        owner = { kind: "recovery" as const, id: "publication-benchmark" };
      await reserveAssetManifest(database.db, owner, manifest);
      globalThis.gc?.();
      database.reset();
      const started = performance.now(),
        cpu = process.cpuUsage();
      const bytes = new Map<string, Uint8Array>();
      if (prepared)
        for (const image of entries)
          bytes.set(image.name, await readRecoveryImageBytes(source, image));
      let acquired = 0;
      await withTx(database.db, async (tx) => {
        acquired = performance.now();
        await lockImageAssetWork(tx);
        await configureActionConnection((query) => tx.values(sql.raw(query)));
        const check = async () => {
          const current = await readAssetManifest(tx, owner);
          assert.equal(current.record.state, "pending");
          assert.equal(current.record.manifest, JSON.stringify(manifest));
        };
        for (const image of entries)
          await publishRecoveryImage(
            source,
            destination,
            "a".repeat(64),
            image,
            check,
            bytes.get(image.name),
          );
        await retainImageManifestInTx(tx, destination, owner);
      });
      const ended = performance.now(),
        usage = process.cpuUsage(cpu);
      const result = {
        sample: sample + 1,
        prepared,
        images: entries.length,
        totalBytes: 8 * 1024 * 1024,
        elapsedMs: ended - started,
        writerMs: ended - acquired,
        cpuMs: (usage.user + usage.system) / 1000,
        statements: database.counters.statements,
      };
      observations.push(result);
      console.log(JSON.stringify(result));
      assert.equal((await readAssetManifest(database.db, owner)).record.state, "retained");
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }
}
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
