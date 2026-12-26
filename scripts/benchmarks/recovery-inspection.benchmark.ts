/** Run with scripts/benchmark-recovery-inspection.config.ts. Preparation is excluded. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { webcrypto } from "node:crypto";
import { it, onTestFinished, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  captureActionHistoryArchives,
  describeActionHistoryArchiveAssets,
  describeRecoveryBundleIndex,
  installSharedOnlyRecoverySnapshot,
  inspectRecoveryStagingDestination,
  installRecoveryActionHistory,
  inspectRecoveryMaterialization,
  installRecoveryMaterialization,
  verifyRecoveryActivation,
  blockRecoveryWrites,
  activateRecoveryEpoch,
  inspectRecoveryActivationProgress,
  readActionWorkspaceMaterialization,
  type RecoveryActionHistoryOptions,
  type ActionHistoryArchivesSelection,
} from "@kozane/core/recovery";
import {
  createActionBindings,
  createActionHistoryCaptureHooks,
  enrollEmptyActionWorkspace,
  runActionGroup,
} from "@kozane/core/actions";
import type { DB, Tx } from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
import { defineActionRegistry } from "../../packages/core/src/actions/registry.js";
import { historyArchiveBaseline } from "../../packages/kozane/src/test-utils/action-history-archives.js";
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

it("measures archived recovery inspection and activation acknowledgements", async () => {
  if (!globalThis.crypto?.subtle) {
    vi.stubGlobal("crypto", webcrypto);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
  }
  const source = await benchmarkDatabase();
  onTestFinished(() => source.close());
  const identity = { workspaceId: "workspace", deviceId: "source", epochId: "epoch" };
  await enrollEmptyActionWorkspace(source.db, identity);
  await source.db.run(sql`INSERT INTO sqlite_sequence(name,seq) VALUES('action',9007199254740992)`);
  const schemaVersion = migrations.at(-1)!.idx;
  const registry = defineActionRegistry<{ edit: { name: string } }, { db: Tx }>({
    contractVersion: 1,
    schemaVersions: [schemaVersion],
    definitions: {
      edit: {
        eligibility: "syncable",
        prepare: (input) => input as { name: string },
        replay: ({ name }, { context }) =>
          context.db.run(
            name === "Name 1"
              ? sql`INSERT INTO namespace(id,name) VALUES('benchmark',${name})`
              : sql`UPDATE namespace SET name=${name} WHERE id='benchmark'`,
          ),
      },
    },
  });
  const runs: ActionHistoryArchivesSelection["runs"][number][] = [];
  const results: object[] = [];
  for (const count of sizes) {
    while (runs.length < count) {
      const n = runs.length + 1;
      const baseline = await historyArchiveBaseline(
        source.db as unknown as Parameters<typeof historyArchiveBaseline>[0],
        `before-${n}`,
      );
      await runActionGroup({
        db: source.db,
        registry,
        schemaVersion,
        invocation: {
          id: `root-${n}`,
          kind: "edit",
          contractVersion: 1,
          input: { name: `Name ${n}` },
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
        createContext: (_frame, db) => ({ db }),
        ...createActionHistoryCaptureHooks({
          ...identity,
          id: `set-${n}`,
          source: "origin",
          hlc: `${n}:0`,
          schemaVersion,
        }),
      });
      runs.push({
        id: `set-${n}`,
        rootId: `root-${n}`,
        source: "origin",
        baseline,
        effectCount: 1,
        executionCount: 1,
      });
    }
    const expected = {
      ...identity,
      checkpointId: `archive-${count}`,
      schemaId: migrations.at(-1)!.id,
    };
    const rootIds = runs.map((run) => run.rootId);
    const captured = await captureActionHistoryArchives(source.db, expected, async (tx) => ({
      checkpoint: await readActionWorkspaceMaterialization(tx, identity),
      originals: { rootIds, actionIds: rootIds },
      runs,
    }));
    const sources = {
      localSnapshot: captured.local.snapshot,
      sharedHistory: captured.shared.payload,
      executions: captured.executions.payload,
      actions: captured.actions.payload,
      checkpoints: {
        local: captured.local.checkpoint,
        shared: captured.shared.checkpoint,
        executions: captured.executions.checkpoint,
        actions: captured.actions.checkpoint,
      },
      actionArchive: captured.actionArchive.payload,
      runArchive: captured.runArchive.payload,
      actionArchiveCheckpoint: captured.actionArchive.checkpoint,
      runArchiveCheckpoint: captured.runArchive.checkpoint,
    };
    const assets = await describeActionHistoryArchiveAssets(sources, { version: 1, entries: [] });
    const contents = {
      localSnapshot: sources.localSnapshot,
      sharedHistory: sources.sharedHistory,
      executions: sources.executions,
      originalActions: sources.actions,
      actionArchive: sources.actionArchive,
      runArchive: sources.runArchive,
      currentAssets: assets.currentAssets.payload,
      runAssets: assets.runAssets.payload,
    };
    const bundle = await describeRecoveryBundleIndex(assets.runAssets.checkpoint, contents);
    const opened = await benchmarkDatabase();
    onTestFinished(() => opened.close());
    const destination = opened.db;
    const destinationExpected = { ...expected, deviceId: "receiving" };
    const factory = async () => (await createTestDB()) as unknown as DB;
    await installSharedOnlyRecoverySnapshot(
      destination,
      factory,
      contents.sharedHistory,
      bundle.checkpoint,
      expected,
      destinationExpected,
    );
    const staging = await inspectRecoveryStagingDestination(
      destination,
      bundle.checkpoint,
      expected,
      destinationExpected,
      "shared-only",
    );
    const owner = registeredRecoveryDestinationImageOwner(staging);
    await destination.run(sql`INSERT INTO local_asset_manifest(owner_kind,owner_id,manifest,state,created_at,verified_at)
      VALUES(${owner.kind},${owner.id},${JSON.stringify(bundle.index.manifest)},'retained',1,1)`);
    const request: RecoveryActionHistoryOptions = {
      index: bundle.index,
      checkpoint: bundle.checkpoint,
      expected,
      destinationExpected,
      mode: "shared-only",
      contents,
    };
    await installRecoveryActionHistory(destination, factory, request);

    const observedState = async () =>
      JSON.stringify(
        await destination.values(sql`
      SELECT descriptor,CAST(installed_at AS TEXT) FROM recovery_materialization_installation
      UNION ALL SELECT descriptor,CAST(blocked_at AS TEXT) FROM recovery_write_block
      UNION ALL SELECT descriptor,CAST(activated_at AS TEXT) FROM recovery_epoch_activation`),
      );
    async function measure(
      name: string,
      operation: () => Promise<unknown>,
      verify: (result: unknown) => void,
    ) {
      const before = await observedState();
      const observations = [];
      for (let sample = 0; sample < samples; sample++) {
        globalThis.gc?.();
        opened.reset();
        const started = performance.now(),
          cpu = process.cpuUsage();
        const result = await operation();
        const elapsedMs = performance.now() - started,
          usage = process.cpuUsage(cpu);
        observations.push({
          elapsedMs,
          cpuMs: (usage.user + usage.system) / 1000,
          statements: opened.counters.statements,
        });
        verify(result);
        assert.equal(await observedState(), before);
      }
      const ordered = observations.map((sample) => sample.elapsedMs).sort((a, b) => a - b);
      const result = {
        name,
        roots: count,
        medianMs: ordered[Math.floor(ordered.length / 2)],
        observations,
      };
      results.push(result);
      console.log(JSON.stringify(result));
    }
    const verifySelection = (result: unknown) => {
      const { selection } = result as Awaited<ReturnType<typeof inspectRecoveryMaterialization>>;
      assert.deepEqual(
        selection.effectSets.map((set) => set.id),
        runs.map((run) => run.id),
      );
    };
    await measure(
      "inspect-materialization",
      () => inspectRecoveryMaterialization(destination, request),
      verifySelection,
    );
    assert.equal((await installRecoveryMaterialization(destination, request)).changed, true);
    const verifyUnchanged = (result: unknown) => {
      verifySelection(result);
      assert.equal((result as { changed: boolean }).changed, false);
    };
    await measure(
      "acknowledge-materialization",
      () => installRecoveryMaterialization(destination, request),
      verifyUnchanged,
    );
    await measure(
      "verify-activation",
      () => verifyRecoveryActivation(destination, request),
      verifySelection,
    );
    await blockRecoveryWrites(destination, request);
    await activateRecoveryEpoch(destination, request);
    await measure(
      "inspect-active-progress",
      () => inspectRecoveryActivationProgress(destination, request),
      (result) => {
        verifySelection(result);
        assert.equal((result as { phase: string }).phase, "active");
      },
    );
    await measure(
      "acknowledge-activation",
      () => activateRecoveryEpoch(destination, request),
      verifyUnchanged,
    );
    assert.equal(
      (await destination.values(sql`SELECT name FROM namespace WHERE id='benchmark'`))[0][0],
      `Name ${count}`,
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
