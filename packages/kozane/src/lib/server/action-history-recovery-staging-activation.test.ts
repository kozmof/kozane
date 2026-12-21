import {
  root,
  fixture,
  count,
  writeActivationRequest,
  runRecoveryWorker,
  recoveryState,
  recoveryFiles,
} from "../../test-utils/action-history-recovery-staging.js";
import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
  createServiceContext,
} from "@kozane/core/database";
import {
  rememberActionHistoryCheckpoint,
  captureActiveRecoveryCheckpoint,
} from "@kozane/core/recovery";
import {
  composeActionsV3,
  createServiceActionRegistryV3,
  createActionBindings,
  createActionHistoryCaptureHooks,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import {
  saveRegisteredActionHistoryCheckpointPayloads,
  loadRegisteredActionHistoryCheckpointPayloads,
} from "./action-history-checkpoint-payloads.js";
import { createTestDB } from "../../test-utils/db.js";
import * as artifacts from "./staged-recovery-bundle.js";
import { stageRegisteredActionHistoryRecoveryBundle as stage } from "./action-history-recovery-staging.js";
import {
  installStagedRecoveryActionHistory,
  installStagedRecoveryMaterialization,
  blockStagedRecoveryWrites,
  activateStagedRecoveryEpoch,
  activateStagedRecoveryDestination,
} from "./recovery-action-history-installation.js";

it.each(["complete", "shared-only"] as const)(
  "activates a staged %s destination through the combined workflow and preserves later capture",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const options = { ...f.options, db: f.destination, root: f.destinationRoot };
    const input = {
      ...options,
      expected: { ...options.expected },
      destinationExpected: { ...options.destinationExpected },
    };
    f.validate.mockImplementationOnce(async () => {
      input.root = join(root, "redirected");
      input.mode = mode === "complete" ? "shared-only" : "complete";
      input.expected.deviceId = "changed";
      input.destinationExpected.deviceId = "changed";
      input.checkpoint = { ...input.checkpoint, sha256: "f".repeat(64) };
      return createTestDB();
    });
    const result = await activateStagedRecoveryDestination(input);
    expect(result).toMatchObject({
      historyChanged: true,
      materializationChanged: true,
      writeBlockChanged: true,
      activationChanged: true,
      changed: true,
    });
    expect(result.activation.destinationIdentity).toEqual(options.destinationExpected);
    const recover = async () => {
      throw Error("Unexpected filesystem action");
    };
    const registry = createServiceActionRegistryV3({
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    });
    await composeActionsV3({
      db: f.destination,
      id: "combined-active-root",
      schemaVersion: migrations.at(-1)!.idx,
      registry,
      value: createServiceContext(),
      readers: {},
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => "combined-active-child",
        now: () => {
          throw Error("Unexpected clock");
        },
      }),
      operation: async (actions) => {
        await actions.dispatch(["rename"], "namespaces.rename", {
          args: { namespaceId: "n" },
          body: { name: "After combined activation" },
        });
      },
      ...createActionHistoryCaptureHooks({
        id: "combined-active-set",
        source: "origin",
        deviceId: options.destinationExpected.deviceId,
        epochId: options.destinationExpected.epochId,
        schemaVersion: migrations.at(-1)!.idx,
        hlc: "combined-active",
      }),
    });
    const before = await recoveryState(f.destinationRoot);
    const inspected = await artifacts.inspectStagedRecoveryActivationProgress(options);
    expect(inspected.phase).toBe("active");
    expect(inspected.selection.effectSets.map((set) => set.id)).toEqual([
      "later",
      "combined-active-set",
    ]);
    expect(await activateStagedRecoveryDestination(options)).toMatchObject({
      historyChanged: false,
      materializationChanged: false,
      writeBlockChanged: false,
      activationChanged: false,
      changed: false,
    });
    expect(await recoveryState(f.destinationRoot)).toEqual(before);
    const checkpoint = await captureActiveRecoveryCheckpoint(
      f.destination,
      options.destinationExpected,
      "after-combined",
    );
    expect(checkpoint.shared.payload.selection.effectSets.map((set) => set.id)).toEqual([
      "later",
      "combined-active-set",
    ]);
  },
  120_000,
);
it("activates a staged WASM destination through the combined workflow", async () => {
  const f = await fixture("shared-only");
  const { createTestDB: createWasm } =
    await import("../../../../../scripts/database-parity/node-db.js");
  const destination = (await createWasm()) as unknown as typeof f.destination;
  const createValidationDatabase = async () =>
    (await createWasm()) as unknown as typeof f.destination;
  await stage({ ...f.options, destination, createValidationDatabase });
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  const options = {
    ...f.options,
    root: f.destinationRoot,
    db: destination,
    createValidationDatabase,
  };
  expect(await activateStagedRecoveryDestination(options)).toMatchObject({
    historyChanged: true,
    materializationChanged: true,
    writeBlockChanged: true,
    activationChanged: true,
    changed: true,
  });
  expect(await count(destination, "recovery_epoch_activation")).toBe(1);
  expect(await count(destination, "action_capture_scope")).toBe(0);
  const readOnly = createDatabaseAdapter(new Proxy(destination, {}), {
    read: (work) => withReadTx(destination, (tx) => work(tx as unknown as DatabaseHandle)),
    write: async () => {
      throw Error("Unexpected WASM inspection write");
    },
  });
  expect(
    (await artifacts.inspectStagedRecoveryActivationProgress({ ...options, db: readOnly })).phase,
  ).toBe("active");
  expect((await activateStagedRecoveryDestination(options)).changed).toBe(false);
  await expect(
    destination.run(sql`INSERT INTO scope VALUES('uncaptured','Refused')`),
  ).rejects.toThrow();
}, 120_000);
it("refuses artifact replacement between combined activation phases and retains committed history", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  const path = f.destinationIndex;
  let replaced = false;
  const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
    read: (work) => withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.destination, async (tx) => {
        const result = await work(tx);
        if (
          !replaced &&
          (await tx.values(sql`SELECT 1 FROM action LIMIT 1`)).length &&
          !(await tx.values(sql`SELECT 1 FROM recovery_materialization_installation`)).length
        ) {
          replaced = true;
          const bytes = await fs.readFile(path);
          await fs.rename(path, `${path}.prior`);
          await fs.writeFile(path, bytes);
        }
        return result;
      }),
  });
  const options = { ...f.options, db: f.destination, root: f.destinationRoot };
  await expect(activateStagedRecoveryDestination({ ...options, db })).rejects.toThrow(
    "identity changed",
  );
  expect(replaced).toBe(true);
  expect(await count(f.destination, "action")).toBeGreaterThan(0);
  expect(await count(f.destination, "recovery_materialization_installation")).toBe(0);
  expect(await count(f.destination, "recovery_write_block")).toBe(0);
  expect(await count(f.destination, "recovery_epoch_activation")).toBe(0);
  const history = await recoveryState(f.destinationRoot);
  expect(await activateStagedRecoveryDestination(options)).toMatchObject({
    historyChanged: false,
    materializationChanged: true,
    writeBlockChanged: true,
    activationChanged: true,
    changed: true,
  });
  const after = await recoveryState(f.destinationRoot);
  for (const table of [
    "action",
    "action_effect_set",
    "action_execution",
    "action_effect",
    "sqlite_sequence",
  ])
    expect(after.tables[table]).toEqual(history.tables[table]);
  expect(existsSync(`${path}.prior`)).toBe(true);
}, 120_000);
it.each(["history", "materialization", "block", "activation"] as const)(
  "resumes combined activation after the %s commit fails",
  async (phase) => {
    const f = await fixture("shared-only");
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const before = await recoveryState(f.destinationRoot);
    let attempted = false;
    const table = {
      history: "action",
      materialization: "recovery_materialization_installation",
      block: "recovery_write_block",
      activation: "recovery_epoch_activation",
    }[phase];
    const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
      read: (work) => withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle)),
      write: (work) =>
        withTx(f.destination, async (tx) => {
          const value = await work(tx);
          if ((await tx.values(sql`SELECT 1 FROM ${sql.identifier(table)} LIMIT 1`)).length) {
            attempted = true;
            await tx.run(sql`CREATE TABLE staged_commit_parent(id TEXT PRIMARY KEY)`);
            await tx.run(
              sql`CREATE TABLE staged_commit_child(id TEXT REFERENCES staged_commit_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
            );
            await tx.run(sql`INSERT INTO staged_commit_child VALUES('missing')`);
          }
          return value;
        }),
    });
    const options = { ...f.options, root: f.destinationRoot, db: f.destination };
    await expect(activateStagedRecoveryDestination({ ...options, db })).rejects.toThrow();
    expect(attempted).toBe(true);
    expect(await count(f.destination, "recovery_epoch_activation")).toBe(0);
    expect(await count(f.destination, "recovery_materialization")).toBe(0);
    expect(Number(await count(f.destination, "action")) > 0).toBe(phase !== "history");
    expect(await count(f.destination, "recovery_materialization_installation")).toBe(
      ["block", "activation"].includes(phase) ? 1 : 0,
    );
    expect(await count(f.destination, "recovery_write_block")).toBe(phase === "activation" ? 1 : 0);
    if (phase === "history") expect(await recoveryState(f.destinationRoot)).toEqual(before);
    const retried = await activateStagedRecoveryDestination(options);
    expect(retried).toMatchObject({
      historyChanged: phase === "history",
      materializationChanged: ["history", "materialization"].includes(phase),
      writeBlockChanged: phase !== "activation",
      activationChanged: true,
      changed: true,
    });
    const finished = await recoveryState(f.destinationRoot);
    expect((await activateStagedRecoveryDestination(options)).changed).toBe(false);
    expect(await recoveryState(f.destinationRoot)).toEqual(finished);
    expect(finished.definitions).toEqual(before.definitions);
  },
  120_000,
);
it.each(
  (["history", "materialization", "block", "activation"] as const).flatMap((phase, index) =>
    (["before-commit", "committed"] as const).map((edge) => ({
      phase,
      index,
      edge,
      mode: edge === "before-commit" ? ("shared-only" as const) : ("complete" as const),
    })),
  ),
)(
  "resumes staged $mode activation after process death at $phase-$edge",
  async ({ phase, index, edge, mode }) => {
    const f = await fixture(mode);
    const staged = await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    await f.destination.run(
      sql`INSERT INTO taskspace_local VALUES('activation-observation','local/later','workspace_relative',9007199254740995)`,
    );
    await writeActivationRequest(f);
    await fs.writeFile(
      join(f.destinationRoot, "capture-request.json"),
      JSON.stringify({ identity: f.options.destinationExpected, catalog: f.catalog }),
    );
    const deletionRoot = join(f.destinationRoot, ".kozane/assets/images/.pending-delete");
    await fs.mkdir(deletionRoot, { recursive: true });
    for (const entry of staged.bundle.index.manifest.entries)
      await fs.writeFile(join(deletionRoot, entry.name.split("/").pop()!), "");
    const fileEvidence = async () => {
      const result: Record<string, unknown> = {};
      const visit = async (directory: string) => {
        for (const entry of await fs.readdir(join(f.destinationRoot, directory), {
          withFileTypes: true,
        })) {
          const relative = join(directory, entry.name);
          if (entry.isDirectory()) await visit(relative);
          else {
            const path = join(f.destinationRoot, relative);
            const stat = await fs.lstat(path, { bigint: true });
            result[relative] = {
              identity: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs],
              bytes: (await fs.readFile(path)).toString("hex"),
            };
          }
        }
      };
      await visit(".kozane");
      return result;
    };
    const files = await fileEvidence();
    const before = await recoveryState(f.destinationRoot);
    const progress = index + (edge === "committed" ? 1 : 0);
    const inspect = (phase: string) =>
      runRecoveryWorker(
        f.destinationRoot,
        `inspect-${phase}`,
        "",
        undefined,
        "recovery-activation-crash-worker.ts",
      );
    const observedPhase = ["staged", "history", "materialization", "blocked", "active"][progress];
    const historyTables = [
      "action",
      "action_effect_set",
      "action_execution",
      "action_effect",
      "action_workspace_run_context",
    ];
    const phaseTables = [
      [...historyTables, "sqlite_sequence"],
      ["recovery_materialization_installation"],
      ["recovery_write_block"],
      ["recovery_epoch_activation", "recovery_materialization"],
    ];
    const expectedContextIds = f.source.captured.runArchive.payload.effectSets
      .map((run) => run.id)
      .sort();
    let visible: Awaited<ReturnType<typeof recoveryState>> | undefined;
    await runRecoveryWorker(
      f.destinationRoot,
      "activate",
      `${phase}-${edge}`,
      async () => {
        visible = await recoveryState(f.destinationRoot);
        expect(visible.definitions).toEqual(before.definitions);
        const committedTables = phaseTables.slice(0, progress).flat();
        for (const [table, rows] of Object.entries(before.tables))
          if (!committedTables.includes(table)) expect(visible.tables[table]).toEqual(rows);
        expect(visible.tables.action).toHaveLength(progress > 0 ? 4 : 0);
        expect(
          visible.tables.action_workspace_run_context.map((row) => row.effect_set_id).sort(),
        ).toEqual(progress > 0 ? expectedContextIds : []);
        expect(visible.tables.recovery_materialization_installation).toHaveLength(
          progress > 1 ? 1 : 0,
        );
        expect(visible.tables.recovery_write_block).toHaveLength(progress > 2 ? 1 : 0);
        expect(visible.tables.recovery_epoch_activation).toHaveLength(progress > 3 ? 1 : 0);
        expect(visible.tables.recovery_materialization).toHaveLength(progress > 3 ? 1 : 0);
        await inspect(observedPhase);
        expect(await recoveryState(f.destinationRoot)).toEqual(visible);
        if (edge === "before-commit")
          await runRecoveryWorker(f.destinationRoot, "contending-cleanup");
        expect(await fileEvidence()).toEqual(files);
      },
      "recovery-activation-crash-worker.ts",
    );
    expect(await recoveryState(f.destinationRoot)).toEqual(visible);
    expect(await fileEvidence()).toEqual(files);
    await inspect(observedPhase);
    expect(await recoveryState(f.destinationRoot)).toEqual(visible);
    await runRecoveryWorker(
      f.destinationRoot,
      "activate",
      "",
      undefined,
      "recovery-activation-crash-worker.ts",
    );
    const finished = await recoveryState(f.destinationRoot);
    expect(finished.definitions).toEqual(before.definitions);
    const changedTables = phaseTables.flat();
    for (const [table, rows] of Object.entries(before.tables))
      if (!changedTables.includes(table)) expect(finished.tables[table]).toEqual(rows);
    for (const table of phaseTables.slice(0, progress).flat())
      expect(finished.tables[table]).toEqual(visible!.tables[table]);
    expect(finished.tables.action).toHaveLength(4);
    expect(finished.tables.action_execution).toHaveLength(6);
    expect(finished.tables.action_effect_set).toHaveLength(3);
    expect(
      finished.tables.action_workspace_run_context.map((row) => row.effect_set_id).sort(),
    ).toEqual(expectedContextIds);
    expect(finished.tables.sqlite_sequence).toEqual([
      ...before.tables.sqlite_sequence.filter((row) => row.name !== "action"),
      { name: "action", seq: 9007199254740996n },
    ]);
    expect(finished.tables.recovery_materialization).toEqual([
      { position: 0n, root_id: "image-root", effect_set_id: "later" },
    ]);
    expect(finished.tables.action_capture_scope).toEqual([]);
    await inspect("active");
    await runRecoveryWorker(
      f.destinationRoot,
      "activate",
      "",
      undefined,
      "recovery-activation-crash-worker.ts",
    );
    await runRecoveryWorker(f.destinationRoot, "cleanup");
    expect(await recoveryState(f.destinationRoot)).toEqual(finished);
    expect(await fileEvidence()).toEqual(files);
  },
  120_000,
);
it.each(["complete", "shared-only"] as const)(
  "keeps staged %s progress in one snapshot while another process activates",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    await f.destination.run(sql`PRAGMA journal_mode=WAL`);
    await writeActivationRequest(f);
    const files = await recoveryFiles(f.destinationRoot);
    const before = await recoveryState(f.destinationRoot);
    let activated: Awaited<ReturnType<typeof recoveryState>> | undefined;
    await runRecoveryWorker(
      f.destinationRoot,
      "inspect-staged",
      "inspection-image-read",
      async () => {
        expect(await recoveryState(f.destinationRoot)).toEqual(before);
        await runRecoveryWorker(
          f.destinationRoot,
          "activate",
          "",
          undefined,
          "recovery-activation-crash-worker.ts",
        );
        activated = await recoveryState(f.destinationRoot);
        expect(activated.tables.recovery_epoch_activation).toHaveLength(1);
        expect(activated.tables.recovery_materialization).toEqual([
          { position: 0n, root_id: "image-root", effect_set_id: "later" },
        ]);
        expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
      },
      "recovery-activation-crash-worker.ts",
      true,
    );
    expect(await recoveryState(f.destinationRoot)).toEqual(activated);
    expect(activated!.definitions).toEqual(before.definitions);
    expect(
      activated!.tables.action_workspace_run_context.map((row) => row.effect_set_id).sort(),
    ).toEqual(f.source.captured.runArchive.payload.effectSets.map((run) => run.id).sort());
    for (const [table, rows] of Object.entries(before.tables))
      if (
        ![
          "action",
          "action_execution",
          "action_effect",
          "action_effect_set",
          "sqlite_sequence",
          "recovery_materialization_installation",
          "recovery_write_block",
          "recovery_epoch_activation",
          "recovery_materialization",
          "action_workspace_run_context",
        ].includes(table)
      )
        expect(activated!.tables[table]).toEqual(rows);
    await runRecoveryWorker(
      f.destinationRoot,
      "inspect-active",
      "",
      undefined,
      "recovery-activation-crash-worker.ts",
    );
    expect(await recoveryState(f.destinationRoot)).toEqual(activated);
    expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
  },
  120_000,
);
it.each(["complete", "shared-only"] as const)(
  "retains successive activated checkpoints through failed file saves in %s mode",
  async (mode) => {
    const f = await fixture(mode);
    await stage(f.options);
    const activationOptions = { ...f.options, db: f.destination, root: f.destinationRoot };
    await installStagedRecoveryActionHistory(activationOptions);
    await installStagedRecoveryMaterialization(activationOptions);
    await blockStagedRecoveryWrites(activationOptions);
    await activateStagedRecoveryEpoch(activationOptions);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const recover = async () => {
      throw Error("Unexpected filesystem action");
    };
    const registry = createServiceActionRegistryV3({
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    });
    const record = (id: string, name: string) => {
      let allocation = 0;
      return composeActionsV3({
        db: f.destination,
        id,
        registry,
        schemaVersion: migrations.at(-1)!.idx,
        value: createServiceContext(),
        readers: {},
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => `${id}-child-${++allocation}`,
          now: () => {
            throw Error("Unexpected clock");
          },
        }),
        operation: async (actions) => {
          await actions.dispatch(["rename"], "namespaces.rename", {
            args: { namespaceId: "n" },
            body: { name },
          });
        },
        ...createActionHistoryCaptureHooks({
          id: `${id}-set`,
          source: "origin",
          deviceId: f.options.destinationExpected.deviceId,
          epochId: f.options.destinationExpected.epochId,
          schemaVersion: migrations.at(-1)!.idx,
          hlc: id,
        }),
      });
    };
    const capture = (id: string) =>
      captureActiveRecoveryCheckpoint(f.destination, f.options.destinationExpected, id);
    const descriptors = (captured: Awaited<ReturnType<typeof capture>>) => ({
      local: captured.local.checkpoint,
      shared: captured.shared.checkpoint,
      executions: captured.executions.checkpoint,
      actions: captured.actions.checkpoint,
    });
    const payloads = (captured: Awaited<ReturnType<typeof capture>>) => ({
      local: captured.local.snapshot,
      shared: captured.shared.payload,
      executions: captured.executions.payload,
      actions: captured.actions.payload,
    });
    await record("first-next-root", "First checkpoint");
    const first = await capture("first-next-checkpoint");
    const firstDescriptors = descriptors(first);
    expect((await rememberActionHistoryCheckpoint(f.destination, firstDescriptors)).changed).toBe(
      true,
    );
    const createValidationDatabase = vi.fn(async () => {
      if (mode === "complete") return createTestDB();
      const { createTestDB: createWasm } =
        await import("../../../../../scripts/database-parity/node-db.js");
      return (await createWasm()) as unknown as typeof f.destination;
    });
    const options = {
      db: f.destination,
      root: f.destinationRoot,
      expected: first.local.snapshot.identity,
      limits: Object.fromEntries(
        Object.entries(firstDescriptors).map(([role, descriptor]) => [role, descriptor.byteLength]),
      ) as Record<"local" | "shared" | "executions" | "actions", number>,
      createValidationDatabase,
    };
    await record("second-next-root", "Later live edit");
    const live = await recoveryState(f.destinationRoot);
    const save = () =>
      saveRegisteredActionHistoryCheckpointPayloads({ ...options, input: payloads(first) });
    createValidationDatabase.mockRejectedValueOnce(Error("Interrupted next-checkpoint validation"));
    await expect(save()).rejects.toThrow("Interrupted next-checkpoint validation");
    expect(await recoveryState(f.destinationRoot)).toEqual(live);
    const saved = await save();
    expect(saved.changed).toBe(true);
    const identities = await Promise.all(
      Object.values(saved.files).map((file) => fs.stat(file.path, { bigint: true })),
    );
    expect((await save()).changed).toBe(false);
    expect(
      await Promise.all(
        Object.values(saved.files).map((file) => fs.stat(file.path, { bigint: true })),
      ),
    ).toEqual(identities);
    const reopened = await loadRegisteredActionHistoryCheckpointPayloads(options);
    expect(reopened.payloads).toEqual(payloads(first));
    expect(reopened.payloads.shared.selection.effectSets.map((set) => set.id)).toEqual([
      "later",
      "first-next-root-set",
    ]);
    const recaptured = await capture("first-next-checkpoint");
    expect(recaptured.local.checkpoint.sha256).not.toBe(first.local.checkpoint.sha256);
    await expect(
      rememberActionHistoryCheckpoint(f.destination, descriptors(recaptured)),
    ).rejects.toThrow();
    expect(await recoveryState(f.destinationRoot)).toEqual(live);
    const second = await capture("second-next-checkpoint");
    const secondDescriptors = descriptors(second);
    expect(second.shared.payload.selection.effectSets.map((set) => set.id)).toEqual([
      "later",
      "first-next-root-set",
      "second-next-root-set",
    ]);
    const localCatalog = (captured: typeof first) =>
      captured.local.snapshot.tables.find((table) => table.name === "local_recovery_checkpoint")!
        .rows;
    expect(localCatalog(second)).toHaveLength(localCatalog(first).length + 1);
    await rememberActionHistoryCheckpoint(f.destination, secondDescriptors);
    const secondOptions = {
      ...options,
      expected: second.local.snapshot.identity,
      limits: Object.fromEntries(
        Object.entries(secondDescriptors).map(([role, descriptor]) => [
          role,
          descriptor.byteLength,
        ]),
      ) as typeof options.limits,
    };
    await saveRegisteredActionHistoryCheckpointPayloads({
      ...secondOptions,
      input: payloads(second),
    });
    expect((await loadRegisteredActionHistoryCheckpointPayloads(secondOptions)).payloads).toEqual(
      payloads(second),
    );
    expect((await loadRegisteredActionHistoryCheckpointPayloads(options)).payloads).toEqual(
      payloads(first),
    );
    expect((await activateStagedRecoveryEpoch(activationOptions)).changed).toBe(false);
    const finished = await recoveryState(f.destinationRoot);
    for (const [table, rows] of Object.entries(live.tables))
      if (
        ![
          "local_recovery_checkpoint",
          "local_recovery_shared_history",
          "local_recovery_executions",
          "local_recovery_actions",
        ].includes(table)
      )
        expect(finished.tables[table]).toEqual(rows);
    expect(finished.definitions).toEqual(live.definitions);
  },
  120_000,
);
