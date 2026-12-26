/** Run through scripts/benchmark-recovery-history.config.ts. Preparation is excluded. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { webcrypto } from "node:crypto";
import { it, onTestFinished, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  activateRecoveryEpoch,
  blockRecoveryWrites,
  inspectRecoveryStagingDestination,
  installRecoveryActionHistory,
  installRecoveryMaterialization,
  installSharedOnlyRecoverySnapshot,
  readActiveRecoveryMaterialization,
  type RecoveryActionHistoryOptions,
} from "@kozane/core/recovery";
import {
  createActionBindings,
  createActionHistoryCaptureHooks,
  runActionGroup,
} from "@kozane/core/actions";
import type { DB, Tx } from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
import { defineActionRegistry } from "../../packages/core/src/actions/registry.js";
import { actionHistoryBundleFixture } from "../../packages/kozane/src/test-utils/action-history-bundle.js";
import { createTestDB } from "../../packages/kozane/src/test-utils/db.js";
import { registeredRecoveryDestinationImageOwner } from "../../packages/kozane/src/lib/server/recovery-image-installation.js";
import { benchmarkDatabase } from "./native-database.js";

const samples = Number(process.env.KOZANE_BENCHMARK_SAMPLES ?? 5);
const sizes = (process.env.KOZANE_BENCHMARK_ROOTS ?? "10,100")
  .split(",")
  .map(Number)
  .sort((a, b) => a - b);
assert.ok(Number.isSafeInteger(samples) && samples > 0);
assert.ok(sizes.length && sizes.every((size) => Number.isSafeInteger(size) && size > 0));

it("measures active recovery history inspection and captured edits", async () => {
  if (!globalThis.crypto?.subtle) {
    vi.stubGlobal("crypto", webcrypto);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
  }
  const source = await actionHistoryBundleFixture({ baselineOnly: true });
  const opened = await benchmarkDatabase();
  onTestFinished(() => opened.close());
  const destination = opened.db;
  const expected = source.captured.local.snapshot.identity;
  const destinationExpected = { ...expected, deviceId: "receiving-benchmark" };
  const checkpoint = source.bundle.checkpoint;
  const factory = async () => (await createTestDB()) as unknown as DB;
  await installSharedOnlyRecoverySnapshot(
    destination,
    factory,
    source.contents.sharedHistory,
    checkpoint,
    expected,
    destinationExpected,
  );
  const staging = await inspectRecoveryStagingDestination(
    destination,
    checkpoint,
    expected,
    destinationExpected,
    "shared-only",
  );
  const owner = registeredRecoveryDestinationImageOwner(staging);
  await destination.run(sql`INSERT INTO local_asset_manifest(owner_kind,owner_id,manifest,state,created_at,verified_at)
    VALUES(${owner.kind},${owner.id},${JSON.stringify(source.bundle.index.manifest)},'retained',1,1)`);
  const request: RecoveryActionHistoryOptions = {
    index: source.bundle.index,
    checkpoint,
    expected,
    destinationExpected,
    mode: "shared-only",
    contents: source.contents,
  };
  await installRecoveryActionHistory(destination, factory, request);
  await installRecoveryMaterialization(destination, request);
  await blockRecoveryWrites(destination, request);
  await activateRecoveryEpoch(destination, request);
  assert.equal(
    (await readActiveRecoveryMaterialization(destination, destinationExpected)).effectSets.length,
    0,
  );

  const schemaVersion = migrations.at(-1)!.idx;
  const registry = defineActionRegistry<{ edit: { text: string } }, { db: Tx }>({
    contractVersion: 1,
    schemaVersions: [schemaVersion],
    definitions: {
      edit: {
        eligibility: "syncable",
        prepare: (input) => input as { text: string },
        replay: ({ text }, { context }) =>
          context.db.run(sql`UPDATE card SET content=${text} WHERE id='retained'`),
      },
    },
  });
  let sequence = 0;
  async function edit() {
    const n = ++sequence;
    return runActionGroup({
      db: destination,
      registry,
      schemaVersion,
      invocation: {
        id: `benchmark-root-${n}`,
        kind: "edit",
        contractVersion: 1,
        input: { text: `Text ${n}` },
      },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          throw Error("Unexpected allocation");
        },
        now: () => {
          throw Error("Unexpected clock");
        },
      }),
      createContext: (_actions, db) => ({ db }),
      ...createActionHistoryCaptureHooks({
        id: `benchmark-set-${n}`,
        source: "origin",
        deviceId: destinationExpected.deviceId,
        epochId: destinationExpected.epochId,
        hlc: `${n}:0`,
        schemaVersion,
      }),
    });
  }
  const results: object[] = [];
  async function measure(name: string, roots: number, operation: () => Promise<unknown>) {
    const observations = [];
    for (let sample = 0; sample < samples; sample++) {
      globalThis.gc?.();
      opened.reset();
      const started = performance.now(),
        cpu = process.cpuUsage();
      await operation();
      const elapsedMs = performance.now() - started,
        usage = process.cpuUsage(cpu);
      observations.push({
        elapsedMs,
        cpuMs: (usage.user + usage.system) / 1000,
        statements: opened.counters.statements,
      });
    }
    const ordered = observations.map((sample) => sample.elapsedMs).sort((a, b) => a - b);
    const result = {
      name,
      rootsBeforeFirstSample: roots,
      medianMs: ordered[Math.floor(ordered.length / 2)],
      observations,
    };
    results.push(result);
    console.log(JSON.stringify(result));
  }
  for (const size of sizes) {
    while (sequence < size) {
      await edit();
      if (sequence % 25 === 0) console.log(`Prepared ${sequence} captured recovery roots`);
    }
    const roots = sequence;
    await measure("recovery-materialization", roots, async () => {
      const selection = await readActiveRecoveryMaterialization(destination, destinationExpected);
      assert.equal(selection.effectSets.length, roots);
      assert.deepEqual(
        selection.effectSets.map((set) => set.rootId),
        Array.from({ length: roots }, (_, n) => `benchmark-root-${n + 1}`),
      );
    });
    await measure("recovery-captured-edit", roots, edit);
    const selected = await readActiveRecoveryMaterialization(destination, destinationExpected);
    assert.equal(selected.effectSets.length, sequence);
    assert.equal(
      (await destination.values(sql`SELECT content FROM card WHERE id='retained'`))[0][0],
      `Text ${sequence}`,
    );
    assert.equal(
      (await destination.values(sql`SELECT count(*) FROM action_capture_scope`))[0][0],
      0,
    );
  }
  const output = process.env.KOZANE_BENCHMARK_OUTPUT;
  if (output) {
    mkdirSync(dirname(resolve(output)), { recursive: true });
    writeFileSync(
      output,
      JSON.stringify(
        { node: process.version, platform: process.platform, samples, results },
        null,
        2,
      ) + "\n",
    );
  }
});
