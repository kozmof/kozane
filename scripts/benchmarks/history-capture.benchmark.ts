/** Run with scripts/benchmark-history-capture.config.ts. Preparation is excluded. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { webcrypto } from "node:crypto";
import { it, onTestFinished, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  captureActionHistoryArchives,
  captureActionWorkspaceCheckpoint,
  captureActionWorkspaceArchives,
  readActionWorkspaceMaterialization,
  type ActionHistoryArchivesSelection,
} from "@kozane/core/recovery";
import {
  createActionBindings,
  createActionHistoryCaptureHooks,
  enrollEmptyActionWorkspace,
  runActionGroup,
} from "@kozane/core/actions";
import {
  createDatabaseAdapter,
  withReadTx,
  type DatabaseHandle,
  type Tx,
} from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
import { defineActionRegistry } from "../../packages/core/src/actions/registry.js";
import { historyArchiveBaseline } from "../../packages/kozane/src/test-utils/action-history-archives.js";
import { benchmarkDatabase } from "./native-database.js";

const samples = Number(process.env.KOZANE_BENCHMARK_SAMPLES ?? 5);
const sizes = (process.env.KOZANE_BENCHMARK_ROOTS ?? "10,100")
  .split(",")
  .map(Number)
  .sort((a, b) => a - b);
const workspaceRootLimit = Number(process.env.KOZANE_BENCHMARK_WORKSPACE_ROOT_LIMIT ?? 10);
const extraNamespaces = Number(process.env.KOZANE_BENCHMARK_EXTRA_NAMESPACES ?? 0);
assert.ok(Number.isSafeInteger(samples) && samples > 0);
assert.ok(sizes.length && sizes.every((size) => Number.isSafeInteger(size) && size > 0));
assert.ok(Number.isSafeInteger(workspaceRootLimit) && workspaceRootLimit >= 0);
assert.ok(Number.isSafeInteger(extraNamespaces) && extraNamespaces >= 0);

type Captured =
  | Awaited<ReturnType<typeof captureActionWorkspaceCheckpoint>>
  | Awaited<ReturnType<typeof captureActionHistoryArchives>>;
function descriptors(captured: Captured) {
  const checkpoints = {
    local: captured.local.checkpoint,
    shared: captured.shared.checkpoint,
    executions: captured.executions.checkpoint,
    actions: captured.actions.checkpoint,
    ...("actionArchive" in captured
      ? {
          actionArchive: captured.actionArchive.checkpoint,
          runArchive: captured.runArchive.checkpoint,
        }
      : {}),
  };
  return Object.fromEntries(
    Object.entries(checkpoints).map(([name, checkpoint]) => [
      name,
      { sha256: checkpoint.sha256, byteLength: checkpoint.byteLength },
    ]),
  );
}

it("measures complete checkpoint and archive capture without changing source state", async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(Date, "now").mockReturnValue(1700000000000);
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const opened = await benchmarkDatabase();
  onTestFinished(() => opened.close());
  const identity = { workspaceId: "workspace", deviceId: "source", epochId: "epoch" };
  await enrollEmptyActionWorkspace(opened.db, identity);
  await opened.db.run(sql`INSERT INTO sqlite_sequence(name,seq) VALUES('action',9007199254740992)`);
  const schemaVersion = migrations.at(-1)!.idx;
  const registry = defineActionRegistry<{ edit: { name: string } }, { db: Tx }>({
    contractVersion: 1,
    schemaVersions: [schemaVersion],
    definitions: {
      edit: {
        eligibility: "syncable",
        prepare: (input) => input as { name: string },
        replay: async ({ name }, { context }) => {
          await context.db.run(
            name === "Name 1"
              ? sql`INSERT INTO namespace(id,name) VALUES('benchmark',${name})`
              : sql`UPDATE namespace SET name=${name} WHERE id='benchmark'`,
          );
          if (name === "Name 1" && extraNamespaces)
            await context.db.run(sql`WITH RECURSIVE ids(n) AS (
              SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<${extraNamespaces}
            ) INSERT INTO namespace(id,name) SELECT 'retained-'||n,'Retained '||n FROM ids`);
        },
      },
    },
  });
  let phases: number[] = [];
  const db = createDatabaseAdapter(new Proxy(opened.db, {}), {
    read: async (work) => {
      let started: number | undefined;
      try {
        return await withReadTx(opened.db, (tx) => {
          started = performance.now();
          return work(tx as unknown as DatabaseHandle);
        });
      } finally {
        if (started !== undefined) phases.push(performance.now() - started);
      }
    },
    write: async () => {
      throw Error("Capture attempted a source write");
    },
  });
  const state = async () =>
    JSON.stringify(
      await opened.db.values(sql`SELECT
    (SELECT count(*) FROM action),(SELECT count(*) FROM action_effect_set),
    (SELECT count(*) FROM action_execution),(SELECT count(*) FROM action_effect),
    (SELECT count(*) FROM action_capture_scope),(SELECT name FROM namespace WHERE id='benchmark')`),
    );
  const runs: ActionHistoryArchivesSelection["runs"][number][] = [];
  const results: object[] = [];
  for (const count of sizes) {
    while (runs.length < count) {
      const n = runs.length + 1;
      const baseline = await historyArchiveBaseline(
        opened.db as unknown as Parameters<typeof historyArchiveBaseline>[0],
        `before-${n}`,
      );
      await runActionGroup({
        db: opened.db,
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
        effectCount: 1 + (n === 1 ? extraNamespaces : 0),
        executionCount: 1,
      });
    }
    const checkpointId = `capture-${count}`;
    const expected = { ...identity, checkpointId, schemaId: migrations.at(-1)!.id };
    const rootIds = runs.map((run) => run.rootId);
    const readSelection = async (
      tx: Parameters<Parameters<typeof captureActionHistoryArchives>[2]>[0],
    ) => ({
      checkpoint: await readActionWorkspaceMaterialization(tx, identity),
      originals: { rootIds, actionIds: rootIds },
      runs,
    });
    async function measure(name: string, operation: () => Promise<Captured>) {
      const before = await state();
      const observations = [];
      let contentDescriptors: ReturnType<typeof descriptors> | undefined;
      for (let sample = 0; sample < samples; sample++) {
        globalThis.gc?.();
        opened.reset();
        phases = [];
        const started = performance.now(),
          cpu = process.cpuUsage();
        const captured = await operation();
        const elapsedMs = performance.now() - started,
          usage = process.cpuUsage(cpu);
        observations.push({
          elapsedMs,
          cpuMs: (usage.user + usage.system) / 1000,
          statements: opened.counters.statements,
          readMs: phases.reduce((a, b) => a + b, 0),
        });
        assert.equal(phases.length, 1);
        assert.deepEqual(
          captured.executions.payload.effectSets.map((set) => set.id),
          runs.map((run) => run.id),
        );
        assert.deepEqual(
          captured.actions.payload.actions.map((action) => action.id),
          rootIds,
        );
        assert.equal(captured.actions.payload.actions[0].seq, "9007199254740993");
        if ("actionArchive" in captured) {
          assert.deepEqual(captured.actionArchive.payload.selection.rootIds, rootIds);
          assert.deepEqual(
            captured.runArchive.payload.effectSets.map((set) => set.id),
            runs.map((run) => run.id),
          );
        }
        const current = descriptors(captured);
        if (contentDescriptors) assert.deepEqual(current, contentDescriptors);
        else contentDescriptors = current;
        assert.equal(await state(), before);
      }
      const median = (values: number[]) =>
        [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
      const result = {
        name,
        roots: count,
        medianMs: median(observations.map((sample) => sample.elapsedMs)),
        medianReadMs: median(observations.map((sample) => sample.readMs)),
        contentDescriptors,
        observations,
      };
      results.push(result);
      console.log(JSON.stringify(result));
    }
    await measure("workspace-checkpoint", () =>
      captureActionWorkspaceCheckpoint(db, identity, checkpointId),
    );
    await measure("host-archives", () => captureActionHistoryArchives(db, expected, readSelection));
    if (count <= workspaceRootLimit)
      await measure("workspace-archives", () =>
        captureActionWorkspaceArchives(db, identity, checkpointId),
      );
  }
  const output = process.env.KOZANE_BENCHMARK_OUTPUT;
  if (output) {
    mkdirSync(dirname(resolve(output)), { recursive: true });
    writeFileSync(
      output,
      JSON.stringify(
        {
          node: process.version,
          platform: process.platform,
          samples,
          workspaceRootLimit,
          extraNamespaces,
          metadataClockMs: 1700000000000,
          results,
        },
        null,
        2,
      ) + "\n",
    );
  }
});
