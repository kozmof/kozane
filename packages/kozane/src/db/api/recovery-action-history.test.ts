import { recoveryTestTimeouts } from "../../test-utils/recovery-test-timeouts.js";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { actionHistoryBundleFixture } from "../../test-utils/action-history-bundle.js";
import { createTestDB } from "../../test-utils/db.js";
import { captureHistoryWriterState as snapshot } from "../../test-utils/action-history-writer.js";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DB,
  type DatabaseHandle,
  type Tx,
} from "../../../../core/src/database.js";
import {
  installRecoveryActionHistory,
  inspectRecoveryMaterialization,
  inspectRecoveryActivationProgress,
  installRecoveryMaterialization,
  verifyRecoveryActivation,
  blockRecoveryWrites,
  readRecoveryWriteBlock,
  activateRecoveryEpoch,
  readRecoveryEpochActivation,
  readRecoveryMaterializationInstallation,
  type RecoveryActionHistoryOptions,
} from "../../../../core/src/actions/recovery-action-history.js";
import { installLocalRecoverySnapshot } from "../../../../core/src/actions/local-recovery-installation.js";
import { installSharedRecoverySnapshot } from "../../../../core/src/actions/shared-recovery-installation.js";
import { installSharedOnlyRecoverySnapshot } from "../../../../core/src/actions/shared-only-recovery-installation.js";
import { readActionHistoryReceipt } from "../../../../core/src/actions/history-writer.js";
import { readActionHistoryRoot } from "../../../../core/src/actions/history-reader.js";
import { actionHistoryTableNames } from "../../../../core/src/actions/history-tables.js";
import { defineActionRegistry } from "../../../../core/src/actions/registry.js";
import { runActionGroup } from "../../../../core/src/actions/execution.js";
import { createActionBindings } from "../../../../core/src/actions/bindings.js";
import { createActionHistoryCaptureHooks } from "../../../../core/src/actions/history-capture.js";
import { migrations } from "../../../../core/src/generated/migrations.js";
import {
  readActiveRecoveryMaterialization,
  captureActiveRecoveryCheckpoint,
} from "../../../../core/src/actions/recovery-materialization.js";
import { resolveWorkspaceSelection } from "../../../../core/src/actions/workspace-selection.js";
import { captureActionWorkspaceArchives } from "../../../../core/src/actions/workspace-archives.js";

vi.setConfig(recoveryTestTimeouts);
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const database = async () => (await createTestDB()) as unknown as DB;
/** Deliberately corrupt data behind both guard families to exercise later exact validation. */
async function unloggedSharedWrite(db: DB, statement: ReturnType<typeof sql>) {
  await withTx(db, async (tx) => {
    const guards = await tx.values(
      sql`SELECT name,sql FROM sqlite_schema WHERE name IN ('recovery_write_block_card_update','action_workspace_guard_card_update') ORDER BY name`,
    );
    for (const row of guards) await tx.run(sql`DROP TRIGGER ${sql.identifier(String(row[0]))}`);
    await tx.run(statement);
    for (const row of guards) await tx.run(sql.raw(String(row[1])));
  });
}
// Reuse only serialized source evidence. Each destination, callback and mutable
// request is private to its test. Live source comparisons always build a fresh DB.
type BundleSource = Awaited<ReturnType<typeof actionHistoryBundleFixture>>;
let sourceJson: string | undefined;
async function bundleSource(options: {
  noOrigins?: boolean;
  baselineOnly?: boolean;
  liveSource?: boolean;
}) {
  if (options.noOrigins || options.baselineOnly || options.liveSource)
    return actionHistoryBundleFixture(
      options.noOrigins
        ? { baselineOnly: true, noRuns: true }
        : { baselineOnly: options.baselineOnly },
    );
  if (!sourceJson) {
    const { contents, bundle, captured } = await actionHistoryBundleFixture();
    sourceJson = JSON.stringify({
      contents,
      bundle,
      captured: { shared: { projection: captured.shared.projection } },
    });
  }
  return JSON.parse(sourceJson) as Pick<BundleSource, "contents" | "bundle"> & {
    captured: { shared: Pick<BundleSource["captured"]["shared"], "projection"> };
    db?: undefined;
  };
}
async function fixture(
  mode: "complete" | "shared-only" = "complete",
  options: {
    noOrigins?: boolean;
    unprepared?: boolean;
    baselineOnly?: boolean;
    liveSource?: boolean;
  } = {},
) {
  const source = await bundleSource(options),
    destination = await database(),
    expected = source.contents.localSnapshot.identity,
    destinationExpected = mode === "complete" ? expected : { ...expected, deviceId: "receiving" },
    factory = vi.fn(database),
    checkpoint = source.bundle.checkpoint;
  if (!options.unprepared) {
    if (mode === "complete") {
      await installLocalRecoverySnapshot(
        destination,
        factory,
        source.contents.localSnapshot,
        checkpoint,
        expected,
      );
      await installSharedRecoverySnapshot(
        destination,
        factory,
        source.contents.sharedHistory,
        checkpoint,
        expected,
      );
    } else
      await installSharedOnlyRecoverySnapshot(
        destination,
        factory,
        source.contents.sharedHistory,
        checkpoint,
        expected,
        destinationExpected,
      );
  }
  const digest = new Uint8Array(
      await globalThis.crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(
          JSON.stringify([
            mode,
            checkpoint.version,
            checkpoint.byteLength,
            checkpoint.sha256,
            destinationExpected.workspaceId,
            destinationExpected.deviceId,
            destinationExpected.epochId,
            destinationExpected.checkpointId,
            destinationExpected.schemaId,
          ]),
        ),
      ),
    ),
    owner =
      "installed-recovery:v1:" +
      Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (!options.unprepared)
    await destination.run(
      sql`INSERT INTO local_asset_manifest(owner_kind,owner_id,manifest,state,created_at,verified_at) VALUES('recovery',${owner},${JSON.stringify(source.bundle.index.manifest)},'retained',9007199254740993,9007199254740995)`,
    );
  factory.mockClear();
  const request: RecoveryActionHistoryOptions = {
    index: source.bundle.index,
    checkpoint,
    expected,
    destinationExpected,
    mode,
    contents: source.contents,
  };
  return { source, destination, factory, request, owner };
}
async function receipt(db: DB) {
  return withReadTx(db, (tx) => readActionHistoryReceipt(tx as any));
}
async function activatedCapture(
  f: Awaited<ReturnType<typeof fixture>>,
  publish?: (tx: Tx) => Promise<void>,
  device = f.request.destinationExpected.deviceId,
  inside?: (tx: Tx) => Promise<void>,
  run: {
    setId: string;
    source: "origin" | "rebase";
    content: string;
    rootId?: string;
  } = {
    setId: "activated-origin",
    source: "origin",
    content: "Captured after activation",
  },
) {
  const schemaVersion = migrations.at(-1)!.idx,
    registry = defineActionRegistry<{ edit: unknown }, { db: Tx }>({
      contractVersion: 1,
      schemaVersions: [schemaVersion],
      definitions: {
        edit: {
          eligibility: "syncable",
          prepare: (input) => input,
          replay: async (_input, { context }) => {
            await context.db.run(sql`UPDATE card SET content=${run.content} WHERE id='retained'`);
            await inside?.(context.db);
          },
        },
      },
    });
  return runActionGroup({
    db: f.destination,
    registry,
    schemaVersion,
    invocation: { id: run.rootId ?? "activated-root", kind: "edit", contractVersion: 1, input: {} },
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
    ...createActionHistoryCaptureHooks(
      {
        id: run.setId,
        source: run.source,
        deviceId: device,
        epochId: f.request.destinationExpected.epochId,
        hlc: "activated",
        schemaVersion,
      },
      publish,
    ),
  });
}
it.each(["complete", "shared-only"] as const)(
  "inspects every %s activation progress phase in one read without writes",
  async (mode) => {
    const f = await fixture(mode);
    let reads = 0;
    const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
      read: (work) => {
        reads++;
        return withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle));
      },
      write: async () => {
        throw Error("Progress inspection attempted a write");
      },
    });
    const check = async (phase: string, sets = ["later"]) => {
      const before = await snapshot(f.destination);
      const previousReads = reads;
      const allocations = f.factory.mock.calls.length;
      const result = await inspectRecoveryActivationProgress(db, f.request);
      expect(result.phase).toBe(phase);
      expect(result.destinationIdentity).toEqual(f.request.destinationExpected);
      expect(result.selection.effectSets.map((set) => set.id)).toEqual(sets);
      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.selection.effectSets)).toBe(true);
      expect(Object.isFrozen(result.selection.baseline.projection.tables)).toBe(true);
      expect(reads).toBe(previousReads + 1);
      expect(f.factory).toHaveBeenCalledTimes(allocations);
      expect(await snapshot(f.destination)).toEqual(before);
    };
    await check("staged");
    await installRecoveryActionHistory(f.destination, f.factory, f.request);
    await check("history");
    await installRecoveryMaterialization(f.destination, f.request);
    await check("materialization");
    await blockRecoveryWrites(f.destination, f.request);
    await check("blocked");
    await activateRecoveryEpoch(f.destination, f.request);
    await check("active");
    await activatedCapture(f);
    await check("active", ["later", "activated-origin"]);
  },
  120_000,
);
it("reuses supplied transactions for activation progress inspection", async () => {
  const f = await fixture("shared-only");
  let reads = 0,
    writes = 0;
  const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
    read: (work) => {
      reads++;
      return withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle));
    },
    write: (work) => {
      writes++;
      return withTx(f.destination, work);
    },
  });
  const before = await snapshot(f.destination);
  await withReadTx(db, async (tx) => {
    expect((await inspectRecoveryActivationProgress(tx, f.request)).phase).toBe("staged");
  });
  await withTx(db, async (tx) => {
    expect((await inspectRecoveryActivationProgress(tx, f.request)).phase).toBe("staged");
  });
  expect(reads).toBe(1);
  expect(writes).toBe(1);
  expect(f.factory).not.toHaveBeenCalled();
  expect(await snapshot(f.destination)).toEqual(before);
});
it("owns activation progress inputs before yielding and rejects writer callbacks before SQL", async () => {
  const f = await fixture("shared-only");
  let reads = 0;
  const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
    read: (work) => {
      reads++;
      return withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle));
    },
    write: async () => {
      throw Error("Progress inspection attempted a write");
    },
  });
  const before = await snapshot(f.destination);
  const input = JSON.parse(JSON.stringify(f.request));
  const pending = inspectRecoveryActivationProgress(db, input);
  input.mode = "complete";
  input.expected.deviceId = "changed";
  input.destinationExpected.workspaceId = "changed";
  input.checkpoint.sha256 = "f".repeat(64);
  input.contents = {};
  expect((await pending).phase).toBe("staged");
  expect(reads).toBe(1);
  const verify = vi.fn(async () => {});
  await expect(
    inspectRecoveryActivationProgress(db, { ...f.request, verify } as any),
  ).rejects.toThrow("writer callbacks");
  await expect(
    inspectRecoveryActivationProgress(db, {
      ...f.request,
      expected: { ...f.request.expected, deviceId: "foreign" },
    }),
  ).rejects.toThrow();
  expect(reads).toBe(1);
  expect(verify).not.toHaveBeenCalled();
  expect(f.factory).not.toHaveBeenCalled();
  expect(await snapshot(f.destination)).toEqual(before);
});
it.each(["materialization", "block", "activation"] as const)(
  "refuses activation progress with %s but no committed predecessor",
  async (phase) => {
    const f = await fixture("shared-only");
    if (phase !== "materialization")
      await installRecoveryActionHistory(f.destination, f.factory, f.request);
    if (phase === "activation") await installRecoveryMaterialization(f.destination, f.request);
    const record = {
      version: 1,
      checkpoint: f.request.checkpoint,
      destinationIdentity: f.request.destinationExpected,
      mode: f.request.mode,
      selection: {
        baseline: f.source.contents.sharedHistory.history.baseline,
        effectSets: f.source.contents.executions.selection.effectSets.map((set, index) => ({
          ...set,
          effectCount: f.source.contents.sharedHistory.selection.effectSets[index].effectCount,
        })),
      },
    };
    if (phase === "activation") {
      await blockRecoveryWrites(f.destination, f.request);
      await activateRecoveryEpoch(f.destination, f.request);
      await withTx(f.destination, async (tx) => {
        const trigger = (
          await tx.values(
            sql`SELECT sql FROM sqlite_schema WHERE name='recovery_write_block_no_delete'`,
          )
        )[0][0];
        await tx.run(sql`DROP TRIGGER recovery_write_block_no_delete`);
        await tx.run(sql`DELETE FROM recovery_write_block`);
        await tx.run(sql.raw(String(trigger)));
      });
    } else {
      const table =
        phase === "materialization"
          ? "recovery_materialization_installation"
          : "recovery_write_block";
      await f.destination.run(
        sql`INSERT INTO ${sql.identifier(table)} VALUES(1,${JSON.stringify(record)},9223372036854775807)`,
      );
    }
    const before = await snapshot(f.destination);
    await expect(inspectRecoveryActivationProgress(f.destination, f.request)).rejects.toThrow(
      "incomplete committed prefix",
    );
    expect(await snapshot(f.destination)).toEqual(before);
  },
);
it.each(["authority", "protection", "scope", "sequence", "rows", "partial-history"] as const)(
  "refuses changed %s during activation progress inspection without writes",
  async (change) => {
    const f = await fixture("shared-only");
    if (change !== "partial-history")
      await installRecoveryActionHistory(f.destination, f.factory, f.request);
    if (change === "authority") {
      const inspected = await inspectRecoveryMaterialization(f.destination, f.request);
      const record = {
        ...inspected,
        version: 1,
        selection: {
          ...inspected.selection,
          baseline: { ...inspected.selection.baseline, id: "foreign" },
        },
      };
      await f.destination.run(
        sql`INSERT INTO recovery_materialization_installation VALUES(1,${JSON.stringify(record)},9223372036854775807)`,
      );
    } else if (change === "protection")
      await f.destination.run(
        sql`UPDATE local_asset_manifest SET state='released',released_at=123,release_reason='Reviewed release' WHERE owner_id=${f.owner}`,
      );
    else if (change === "scope")
      await f.destination.run(
        sql`INSERT INTO action_capture_scope VALUES(1,'foreign',NULL,'foreign-set','device','epoch',43,'between')`,
      );
    else if (change === "sequence")
      await f.destination.run(
        sql`UPDATE sqlite_sequence SET seq=9007199254740997 WHERE name='action'`,
      );
    else if (change === "rows")
      await unloggedSharedWrite(
        f.destination,
        sql`UPDATE card SET content='Unlogged edit' WHERE id='retained'`,
      );
    else
      await f.destination.run(
        sql`INSERT INTO action(seq,id,root_id,parent_id,kind,contract_ver,input,generated,hlc,device_id,epoch_id,schema_ver) VALUES(1,'foreign','foreign',NULL,'noop',1,'{}','{}','clock','device','epoch',${migrations.at(-1)!.idx})`,
      );
    const before = await snapshot(f.destination);
    await expect(inspectRecoveryActivationProgress(f.destination, f.request)).rejects.toThrow();
    expect(await snapshot(f.destination)).toEqual(before);
  },
);
it("refuses unlogged active rows during activation progress inspection", async () => {
  const f = await fixture("shared-only");
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await blockRecoveryWrites(f.destination, f.request);
  await activateRecoveryEpoch(f.destination, f.request);
  await unloggedSharedWrite(
    f.destination,
    sql`UPDATE card SET content='Unlogged' WHERE id='retained'`,
  );
  const before = await snapshot(f.destination);
  await expect(inspectRecoveryActivationProgress(f.destination, f.request)).rejects.toThrow();
  expect(await snapshot(f.destination)).toEqual(before);
});
it.each(["complete", "shared-only"] as const)(
  "activates %s recovery only for captured writes and preserves later capture on retry",
  async (mode) => {
    const f = await fixture(mode);
    await installRecoveryActionHistory(f.destination, f.factory, f.request);
    await installRecoveryMaterialization(f.destination, f.request);
    await expect(activateRecoveryEpoch(f.destination, f.request)).rejects.toThrow(
      "matching durable write block",
    );
    await blockRecoveryWrites(f.destination, f.request);
    const before = await snapshot(f.destination),
      active = await activateRecoveryEpoch(f.destination, f.request);
    expect(active.changed).toBe(true);
    expect((await readRecoveryEpochActivation(f.destination))!.destinationIdentity).toEqual(
      f.request.destinationExpected,
    );
    expect({
      ...(await snapshot(f.destination)),
      recovery_epoch_activation: [],
      recovery_materialization: [],
    }).toEqual({
      ...before,
      recovery_epoch_activation: [],
      recovery_materialization: [],
    });
    await expect(
      f.destination.run(sql`UPDATE card SET content='Uncaptured' WHERE id='retained'`),
    ).rejects.toThrow();
    await expect(
      f.destination.run(sql`UPDATE action_context SET mode='restore'`),
    ).rejects.toThrow();
    await expect(
      f.destination.run(sql`UPDATE recovery_materialization SET position=1`),
    ).rejects.toThrow();
    await expect(f.destination.run(sql`DELETE FROM recovery_materialization`)).rejects.toThrow();
    await expect(
      f.destination.run(
        sql`INSERT INTO recovery_materialization SELECT 1,root_id,effect_set_id FROM recovery_materialization`,
      ),
    ).rejects.toThrow();
    await expect(
      readActiveRecoveryMaterialization(f.destination, {
        ...f.request.destinationExpected,
        checkpointId: "wrong-activation",
      }),
    ).rejects.toThrow("identity mismatch");
    const denied = await snapshot(f.destination);
    await expect(activatedCapture(f, undefined, "foreign-device")).rejects.toThrow(
      "Capture identity differs",
    );
    expect(await snapshot(f.destination)).toEqual(denied);
    await activatedCapture(f);
    expect(
      (await readActionHistoryRoot(f.destination, "activated-root"))!.effectSets[0].effects,
    ).toHaveLength(1);
    expect(await f.destination.values(sql`SELECT 1 FROM action_capture_scope`)).toHaveLength(0);
    const current = await readActiveRecoveryMaterialization(
      f.destination,
      f.request.destinationExpected,
    );
    expect(current.effectSets.map((set) => set.id)).toEqual(["later", "activated-origin"]);
    const checkpoint = await captureActiveRecoveryCheckpoint(
      f.destination,
      f.request.destinationExpected,
      "after-active",
    );
    expect(checkpoint.shared.payload.selection.effectSets.map((set) => set.id)).toEqual([
      "later",
      "activated-origin",
    ]);
    const later = await snapshot(f.destination);
    expect((await activateRecoveryEpoch(f.destination, f.request)).changed).toBe(false);
    expect(await snapshot(f.destination)).toEqual(later);
  },
);
it("retains repeated-root runs in applied order and captures them from one snapshot", async () => {
  const f = await fixture("shared-only");
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await blockRecoveryWrites(f.destination, f.request);
  await activateRecoveryEpoch(f.destination, f.request);
  await activatedCapture(f);
  await activatedCapture(f, undefined, f.request.destinationExpected.deviceId, undefined, {
    setId: "activated-rebase",
    source: "rebase",
    content: "Second materialized edit",
  });
  const current = await readActiveRecoveryMaterialization(
    f.destination,
    f.request.destinationExpected,
  );
  expect(current.effectSets.map((set) => set.id)).toEqual([
    "later",
    "activated-origin",
    "activated-rebase",
  ]);
  expect(current.effectSets.slice(1).map((set) => set.rootId)).toEqual([
    "activated-root",
    "activated-root",
  ]);
  const { workspaceId, deviceId, epochId } = f.request.destinationExpected;
  const resolved = await withReadTx(f.destination, (tx) =>
    resolveWorkspaceSelection(tx, { workspaceId, deviceId, epochId }, current),
  );
  expect(resolved.selection).toEqual(current);
  expect(
    resolved.projection.tables
      .find((table) => table.name === "card")!
      .rows.find((row) => row.id[1] === "retained")!.content,
  ).toEqual(["text", "Second materialized edit"]);
  const checkpoint = await captureActiveRecoveryCheckpoint(
    f.destination,
    f.request.destinationExpected,
    "after-rebase",
  );
  expect(checkpoint.executions.payload.effectSets).toHaveLength(3);
  expect(Object.isFrozen(current.effectSets)).toBe(true);
  const archives = await captureActionWorkspaceArchives(
    f.destination,
    { workspaceId, deviceId, epochId },
    "after-recovery-archives",
  );
  expect(archives.shared.payload.selection.effectSets.map((set) => set.id)).toEqual(
    current.effectSets.map((set) => set.id),
  );
  expect(archives.actionArchive.payload.actions).toHaveLength(
    f.source.contents.actionArchive.actions.length + 1,
  );
  const runs = archives.runArchive.payload.effectSets;
  expect(runs.map((run) => run.id).toSorted()).toEqual([
    "activated-origin",
    "activated-rebase",
    "later",
    "origin",
    "unselected-origin",
  ]);
  for (const original of f.source.contents.runArchive.effectSets) {
    expect(runs.find((run) => run.id === original.id)!.history.history.baseline.projection).toEqual(
      original.history.history.baseline.projection,
    );
  }
  expect(
    runs.find((run) => run.id === "activated-origin")!.history.history.baseline.projection,
  ).toEqual(f.source.captured.shared.projection);
  expect(
    runs
      .find((run) => run.id === "activated-rebase")!
      .history.history.baseline.projection.tables.find((table) => table.name === "card")!
      .rows.find((row) => row.id[1] === "retained")!.content,
  ).toEqual(["text", "Captured after activation"]);
});
it("preserves interleaved recovery roots and checks live admission again within a transaction", async () => {
  const f = await fixture("shared-only");
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await blockRecoveryWrites(f.destination, f.request);
  await activateRecoveryEpoch(f.destination, f.request);
  for (const run of [
    { rootId: "z-root", setId: "z-origin", source: "origin", content: "First root" },
    { rootId: "a-root", setId: "a-origin", source: "origin", content: "Second root" },
    { rootId: "z-root", setId: "m-rebase", source: "rebase", content: "First root again" },
  ] as const) {
    await activatedCapture(f, undefined, f.request.destinationExpected.deviceId, undefined, run);
  }
  const expected = ["later", "z-origin", "a-origin", "m-rebase"];
  const before = await snapshot(f.destination);
  await withTx(f.destination, async (tx) => {
    const read = () => readActiveRecoveryMaterialization(tx, f.request.destinationExpected);
    const selection = await read();
    expect(selection.effectSets.map((set) => set.id)).toEqual(expected);
    expect(selection.effectSets.slice(1).map((set) => set.rootId)).toEqual([
      "z-root",
      "a-root",
      "z-root",
    ]);
    await tx.run(sql`CREATE TEMP TABLE recovery_read_probe(id TEXT)`);
    await expect(read()).rejects.toThrow("temporary schema objects");
    await tx.run(sql`DROP TABLE temp.recovery_read_probe`);
    expect(await read()).toEqual(selection);
  });
  expect(await snapshot(f.destination)).toEqual(before);
  const checkpoint = await captureActiveRecoveryCheckpoint(
    f.destination,
    f.request.destinationExpected,
    "after-interleaved",
  );
  expect(checkpoint.shared.payload.selection.effectSets.map((set) => set.id)).toEqual(expected);
});
it("owns active checkpoint identity before yielding and uses one read without writes", async () => {
  const f = await fixture("shared-only");
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await blockRecoveryWrites(f.destination, f.request);
  await activateRecoveryEpoch(f.destination, f.request);
  const before = await snapshot(f.destination);
  let reads = 0;
  const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
    read: (work) => {
      reads++;
      return withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle));
    },
    write: async () => {
      throw Error("Checkpoint attempted a write");
    },
  });
  const expected = { ...f.request.destinationExpected };
  const pending = captureActiveRecoveryCheckpoint(db, expected, "owned-next");
  expected.deviceId = "changed";
  expected.workspaceId = "changed";
  expected.checkpointId = "changed";
  const captured = await pending;
  expect(captured.local.snapshot.identity).toEqual({
    ...f.request.destinationExpected,
    checkpointId: "owned-next",
  });
  expect(reads).toBe(1);
  expect(await snapshot(f.destination)).toEqual(before);
});
it("refuses active checkpoint capture without authority or with conflicting identity", async () => {
  const f = await fixture("shared-only");
  const expected = f.request.destinationExpected;
  const staged = await snapshot(f.destination);
  await expect(captureActiveRecoveryCheckpoint(f.destination, expected, "next")).rejects.toThrow(
    "activated recovery epoch",
  );
  expect(await snapshot(f.destination)).toEqual(staged);
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await blockRecoveryWrites(f.destination, f.request);
  await activateRecoveryEpoch(f.destination, f.request);
  const before = await snapshot(f.destination);
  for (const checkpointId of ["", expected.checkpointId])
    await expect(
      captureActiveRecoveryCheckpoint(f.destination, expected, checkpointId),
    ).rejects.toThrow();
  for (const field of ["workspaceId", "deviceId", "epochId", "schemaId", "checkpointId"] as const)
    await expect(
      captureActiveRecoveryCheckpoint(
        f.destination,
        {
          ...expected,
          [field]: "foreign",
        },
        "next",
      ),
    ).rejects.toThrow(
      field === "schemaId" ? "Unsupported local recovery schema" : "identity mismatch",
    );
  expect(await snapshot(f.destination)).toEqual(before);
});
it("rolls captured rows and history back if local publication appends the owned set", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await blockRecoveryWrites(f.destination, f.request);
  await activateRecoveryEpoch(f.destination, f.request);
  const before = await snapshot(f.destination);
  await expect(
    activatedCapture(f, async (tx) => {
      await tx.run(
        sql`INSERT INTO recovery_materialization VALUES(1,'activated-root','activated-origin')`,
      );
    }),
  ).rejects.toThrow("changed current materialization");
  expect(await snapshot(f.destination)).toEqual(before);
  await activatedCapture(f);
});
it("refuses unlogged shared edits before admitting a captured handler", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await blockRecoveryWrites(f.destination, f.request);
  await activateRecoveryEpoch(f.destination, f.request);
  await unloggedSharedWrite(
    f.destination,
    sql`UPDATE card SET content='Unlogged' WHERE id='retained'`,
  );
  const before = await snapshot(f.destination),
    inside = vi.fn(async () => {});
  await expect(
    readActiveRecoveryMaterialization(f.destination, f.request.destinationExpected),
  ).rejects.toThrow();
  await expect(
    activatedCapture(f, undefined, f.request.destinationExpected.deviceId, inside),
  ).rejects.toThrow();
  expect(inside).not.toHaveBeenCalled();
  expect(await snapshot(f.destination)).toEqual(before);
});
it("rolls current materialization back with a failed capture commit", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await blockRecoveryWrites(f.destination, f.request);
  await activateRecoveryEpoch(f.destination, f.request);
  const before = await snapshot(f.destination),
    destination = createDatabaseAdapter(new Proxy(f.destination, {}), {
      read: (work) => withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle)),
      write: (work) =>
        withTx(f.destination, async (tx) => {
          const result = await work(tx);
          await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
          await tx.run(
            sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
          );
          await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
          return result;
        }),
    });
  await expect(activatedCapture({ ...f, destination })).rejects.toThrow();
  expect(await snapshot(f.destination)).toEqual(before);
  await activatedCapture(f);
});
it("keeps recovery blocked after failed activation verification and commit", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await blockRecoveryWrites(f.destination, f.request);
  const before = await snapshot(f.destination),
    failure = Error("Changed image");
  await expect(
    activateRecoveryEpoch(f.destination, {
      ...f.request,
      verify: async () => {
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
  const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
    read: (work) => withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.destination, async (tx) => {
        const result = await work(tx);
        await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
        await tx.run(
          sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
        );
        await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
        return result;
      }),
  });
  await expect(activateRecoveryEpoch(db, f.request)).rejects.toThrow();
  expect(await snapshot(f.destination)).toEqual(before);
  expect((await activateRecoveryEpoch(f.destination, f.request)).changed).toBe(true);
});
it("refuses shared writes during publication and history writes during handlers", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await blockRecoveryWrites(f.destination, f.request);
  await activateRecoveryEpoch(f.destination, f.request);
  const before = await snapshot(f.destination);
  await expect(
    activatedCapture(f, async (tx) => {
      await tx.run(sql`UPDATE card SET content='Uncaptured publication edit' WHERE id='retained'`);
    }),
  ).rejects.toThrow();
  expect(await snapshot(f.destination)).toEqual(before);
  await expect(
    activatedCapture(f, undefined, f.request.destinationExpected.deviceId, async (tx) => {
      await tx.run(sql`UPDATE action_context SET mode='restore'`);
    }),
  ).rejects.toThrow();
  expect(await snapshot(f.destination)).toEqual(before);
  await activatedCapture(f);
});
it("rolls captured writes back when publication changes activated authority", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await blockRecoveryWrites(f.destination, f.request);
  await activateRecoveryEpoch(f.destination, f.request);
  const before = await snapshot(f.destination);
  await expect(
    activatedCapture(f, async (tx) => {
      const original = (
        await tx.values(
          sql`SELECT sql FROM sqlite_schema WHERE name='recovery_epoch_activation_no_update'`,
        )
      )[0][0];
      await tx.run(sql`DROP TRIGGER recovery_epoch_activation_no_update`);
      await tx.run(sql`UPDATE recovery_epoch_activation SET activated_at=9223372036854775807`);
      await tx.run(sql.raw(String(original)));
    }),
  ).rejects.toThrow("recovery epoch authority");
  expect(await snapshot(f.destination)).toEqual(before);
  await activatedCapture(f);
});
const protectedState = (value: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(value).filter(
      ([name]) =>
        !actionHistoryTableNames.includes(name) &&
        name !== "sequence" &&
        name !== "action_workspace_run_context",
    ),
  );
it.each(["complete", "shared-only"] as const)(
  "blocks %s shared and history writes while preserving local observations",
  async (mode) => {
    const f = await fixture(mode);
    await installRecoveryActionHistory(f.destination, f.factory, f.request);
    await installRecoveryMaterialization(f.destination, f.request);
    const before = await snapshot(f.destination),
      result = await blockRecoveryWrites(f.destination, f.request),
      { changed: _changed, ...record } = result;
    expect(result.changed).toBe(true);
    expect(await readRecoveryWriteBlock(f.destination)).toEqual(record);
    expect({ ...(await snapshot(f.destination)), recovery_write_block: [] }).toEqual({
      ...before,
      recovery_write_block: [],
    });
    for (const statement of [
      "UPDATE card SET content='Blocked' WHERE id='retained'",
      "INSERT INTO namespace VALUES('blocked','Blocked',0)",
      "DELETE FROM card WHERE id='retained'",
      "UPDATE action_context SET mode='restore'",
    ])
      await expect(f.destination.run(sql.raw(statement))).rejects.toThrow();
    for (const statement of [
      "UPDATE recovery_write_block SET blocked_at=2",
      "DELETE FROM recovery_write_block",
      "INSERT OR REPLACE INTO recovery_write_block SELECT * FROM recovery_write_block",
    ])
      await expect(f.destination.run(sql.raw(statement))).rejects.toThrow();
    await f.destination.run(
      sql`INSERT INTO taskspace_local VALUES('receiving-later','later/path','workspace_relative',9007199254740995)`,
    );
    const local = await snapshot(f.destination);
    expect((await blockRecoveryWrites(f.destination, f.request)).changed).toBe(false);
    expect(await verifyRecoveryActivation(f.destination, f.request)).toEqual(record);
    expect(await snapshot(f.destination)).toEqual(local);
  },
);
it("rolls back the recovery block on host refusal and protected changes", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  const before = await snapshot(f.destination),
    failure = Error("Changed image");
  await expect(
    blockRecoveryWrites(f.destination, {
      ...f.request,
      verify: async () => {
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
  await expect(
    blockRecoveryWrites(f.destination, {
      ...f.request,
      verify: async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET last_seen_at=9007199254740995`);
      },
    }),
  ).rejects.toThrow("protected rows");
  expect(await snapshot(f.destination)).toEqual(before);
  expect((await blockRecoveryWrites(f.destination, f.request)).changed).toBe(true);
});
it("blocks captured no-op roots before handler entry", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await blockRecoveryWrites(f.destination, f.request);
  const before = await snapshot(f.destination),
    handler = vi.fn(async () => null),
    schemaVersion = migrations.at(-1)!.idx,
    registry = defineActionRegistry<{ noop: unknown }, {}>({
      contractVersion: 1,
      schemaVersions: [schemaVersion],
      definitions: {
        noop: { eligibility: "syncable", prepare: (input) => input, replay: handler },
      },
    });
  await expect(
    runActionGroup({
      db: f.destination,
      registry,
      schemaVersion,
      invocation: { id: "blocked-noop", kind: "noop", contractVersion: 1, input: {} },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          throw Error("Unexpected ID");
        },
        now: () => {
          throw Error("Unexpected clock");
        },
      }),
      createContext: () => ({}),
      ...createActionHistoryCaptureHooks({
        id: "blocked-noop-set",
        source: "origin",
        deviceId: "device",
        epochId: f.request.expected.epochId,
        hlc: "blocked",
        schemaVersion,
      }),
    }),
  ).rejects.toThrow("Recovery writes are blocked");
  expect(handler).not.toHaveBeenCalled();
  expect(await snapshot(f.destination)).toEqual(before);
});
it("protects block identity when a callback restores altered guards", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  const before = await snapshot(f.destination);
  await expect(
    blockRecoveryWrites(f.destination, {
      ...f.request,
      verify: async (tx) => {
        const original = (
          await tx.values(
            sql`SELECT sql FROM sqlite_schema WHERE name='recovery_write_block_no_update'`,
          )
        )[0][0];
        await tx.run(sql`DROP TRIGGER recovery_write_block_no_update`);
        await tx.run(sql`PRAGMA ignore_check_constraints=ON`);
        await tx.run(sql`UPDATE recovery_write_block SET id=2`);
        await tx.run(sql`PRAGMA ignore_check_constraints=OFF`);
        await tx.run(sql.raw(String(original)));
      },
    }),
  ).rejects.toThrow("protected rows");
  expect(await snapshot(f.destination)).toEqual(before);
});
it("refuses conflicting write blocks without changing their exact observations", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  const record = (await readRecoveryMaterializationInstallation(f.destination))!;
  await f.destination.run(
    sql`INSERT INTO recovery_write_block VALUES(1,${JSON.stringify({ ...record, selection: { ...record.selection, baseline: { ...record.selection.baseline, id: "foreign" } } })},9223372036854775807)`,
  );
  const before = await snapshot(f.destination);
  await expect(blockRecoveryWrites(f.destination, f.request)).rejects.toThrow(
    "conflicting recovery write block",
  );
  await expect(verifyRecoveryActivation(f.destination, f.request)).rejects.toThrow(
    "conflicting recovery write block",
  );
  expect(await snapshot(f.destination)).toEqual(before);
});
it("rolls back the write block when transaction commit fails", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  const before = await snapshot(f.destination),
    db = createDatabaseAdapter(new Proxy(f.destination, {}), {
      read: (work) => withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle)),
      write: (work) =>
        withTx(f.destination, async (tx) => {
          const result = await work(tx);
          await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
          await tx.run(
            sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
          );
          await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
          return result;
        }),
    });
  await expect(blockRecoveryWrites(db, f.request)).rejects.toThrow();
  expect(await snapshot(f.destination)).toEqual(before);
  expect((await blockRecoveryWrites(f.destination, f.request)).changed).toBe(true);
});
it.each(["complete", "shared-only"] as const)(
  "verifies current %s activation prerequisites without changing SQL",
  async (mode) => {
    const f = await fixture(mode);
    await installRecoveryActionHistory(f.destination, f.factory, f.request);
    const installed = await installRecoveryMaterialization(f.destination, f.request),
      before = await snapshot(f.destination),
      verify = vi.fn(async () => {});
    const result = await verifyRecoveryActivation(f.destination, { ...f.request, verify });
    const { changed: _changed, ...record } = installed;
    expect(result).toEqual(record);
    expect(Object.isFrozen(result.selection.effectSets)).toBe(true);
    expect(verify).toHaveBeenCalledOnce();
    expect(await snapshot(f.destination)).toEqual(before);
  },
);
it("requires initial bookkeeping and refuses later shared edits during activation verification", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await expect(verifyRecoveryActivation(f.destination, f.request)).rejects.toThrow(
    "matching installed materialization",
  );
  await installRecoveryMaterialization(f.destination, f.request);
  await unloggedSharedWrite(
    f.destination,
    sql`UPDATE card SET content='Later receiving edit' WHERE id='retained'`,
  );
  const before = await snapshot(f.destination);
  expect((await installRecoveryMaterialization(f.destination, f.request)).changed).toBe(false);
  await expect(verifyRecoveryActivation(f.destination, f.request)).rejects.toThrow();
  expect(await snapshot(f.destination)).toEqual(before);
});
it("rolls back activation verification callback refusal and protected row changes", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  const before = await snapshot(f.destination),
    failure = Error("Changed physical evidence");
  await expect(
    verifyRecoveryActivation(f.destination, {
      ...f.request,
      verify: async () => {
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
  await expect(
    verifyRecoveryActivation(f.destination, {
      ...f.request,
      verify: async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET last_seen_at=9007199254740995`);
      },
    }),
  ).rejects.toThrow("protected rows");
  expect(await snapshot(f.destination)).toEqual(before);
  expect(await verifyRecoveryActivation(f.destination, f.request)).toEqual(
    await readRecoveryMaterializationInstallation(f.destination),
  );
});
it("requires the exact restored sequence head before activation verification", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await f.destination.run(sql`UPDATE sqlite_sequence SET seq=9007199254740997 WHERE name='action'`);
  const before = await snapshot(f.destination);
  await expect(verifyRecoveryActivation(f.destination, f.request)).rejects.toThrow(
    "exact sequence integers",
  );
  expect(await snapshot(f.destination)).toEqual(before);
});
it("refuses recovery readiness with a nonempty durable capture scope", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await f.destination.run(
    sql`INSERT INTO action_capture_scope VALUES(1,'foreign',NULL,'foreign-set','device','epoch',43,'between')`,
  );
  const before = await snapshot(f.destination);
  await expect(verifyRecoveryActivation(f.destination, f.request)).rejects.toThrow(
    "empty durable capture scope",
  );
  await expect(blockRecoveryWrites(f.destination, f.request)).rejects.toThrow(
    "empty durable capture scope",
  );
  expect(await snapshot(f.destination)).toEqual(before);
});
it.each(["complete", "shared-only"] as const)(
  "inspects the exact restored %s materialization without changing SQL",
  async (mode) => {
    const f = await fixture(mode);
    await installRecoveryActionHistory(f.destination, f.factory, f.request);
    await f.destination.run(
      sql`INSERT INTO taskspace_local VALUES('later-device','later/path','workspace_relative',9007199254740995)`,
    );
    const before = await snapshot(f.destination),
      result = await inspectRecoveryMaterialization(f.destination, f.request);
    expect(result.selection.baseline).toEqual(f.source.contents.sharedHistory.history.baseline);
    expect(result.selection.effectSets).toEqual(
      f.source.contents.executions.selection.effectSets.map((set, index) => ({
        ...set,
        effectCount: f.source.contents.sharedHistory.selection.effectSets[index].effectCount,
      })),
    );
    expect(result.selection.effectSets.map((set) => set.id)).toEqual(["later"]);
    expect(Object.isFrozen(result.selection.effectSets[0])).toBe(true);
    expect(Object.isFrozen(result.selection.baseline.projection.tables)).toBe(true);
    expect(await snapshot(f.destination)).toEqual(before);
  },
);
it("refuses materialization inspection before canonical history is restored", async () => {
  const f = await fixture(),
    before = await snapshot(f.destination);
  await expect(inspectRecoveryMaterialization(f.destination, f.request)).rejects.toThrow(
    "restored canonical history",
  );
  expect(await snapshot(f.destination)).toEqual(before);
});
it.each(["complete", "shared-only"] as const)(
  "persists immutable initial %s bookkeeping and acknowledges later edits",
  async (mode) => {
    const f = await fixture(mode);
    await installRecoveryActionHistory(f.destination, f.factory, f.request);
    const before = await snapshot(f.destination),
      result = await installRecoveryMaterialization(f.destination, f.request);
    expect(result.changed).toBe(true);
    expect(result.selection.effectSets.map((set) => set.id)).toEqual(["later"]);
    expect(Object.isFrozen(result.selection.baseline)).toBe(true);
    const installed = await snapshot(f.destination);
    expect({ ...installed, recovery_materialization_installation: [] }).toEqual({
      ...before,
      recovery_materialization_installation: [],
    });
    const { changed: _changed, ...record } = result;
    expect(await readRecoveryMaterializationInstallation(f.destination)).toEqual(record);
    for (const statement of [
      "UPDATE recovery_materialization_installation SET installed_at=2",
      "DELETE FROM recovery_materialization_installation",
      "INSERT OR REPLACE INTO recovery_materialization_installation SELECT * FROM recovery_materialization_installation",
    ])
      await expect(f.destination.run(sql.raw(statement))).rejects.toThrow();
    await unloggedSharedWrite(
      f.destination,
      sql`UPDATE card SET content='Later shared edit' WHERE id='retained'`,
    );
    await f.destination.run(
      sql`INSERT INTO taskspace_local VALUES('later-device','later/path','workspace_relative',9007199254740995)`,
    );
    const later = await snapshot(f.destination),
      verify = vi.fn(async () => {});
    expect(
      (await installRecoveryMaterialization(f.destination, { ...f.request, verify })).changed,
    ).toBe(false);
    expect(verify).toHaveBeenCalledOnce();
    expect(await snapshot(f.destination)).toEqual(later);
  },
);
it("rolls back initial bookkeeping after callback refusal or protected row changes", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  const before = await snapshot(f.destination),
    failure = Error("Changed file");
  await expect(
    installRecoveryMaterialization(f.destination, {
      ...f.request,
      verify: async () => {
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
  await expect(
    installRecoveryMaterialization(f.destination, {
      ...f.request,
      verify: async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET last_seen_at=9007199254740995`);
      },
    }),
  ).rejects.toThrow("protected rows");
  expect(await snapshot(f.destination)).toEqual(before);
  expect((await installRecoveryMaterialization(f.destination, f.request)).changed).toBe(true);
});
it("protects exact bookkeeping observations even if a callback restores altered guards", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  const before = await snapshot(f.destination);
  await expect(
    installRecoveryMaterialization(f.destination, {
      ...f.request,
      verify: async (tx) => {
        const original = (
          await tx.values(
            sql`SELECT sql FROM sqlite_schema WHERE name='recovery_materialization_installation_no_update'`,
          )
        )[0][0];
        await tx.run(sql`DROP TRIGGER recovery_materialization_installation_no_update`);
        await tx.run(
          sql`UPDATE recovery_materialization_installation SET installed_at=9223372036854775807`,
        );
        await tx.run(sql.raw(String(original)));
      },
    }),
  ).rejects.toThrow("protected rows");
  expect(await snapshot(f.destination)).toEqual(before);
});
it("refuses bookkeeping before restored history and after unrecorded shared changes", async () => {
  const f = await fixture();
  await expect(installRecoveryMaterialization(f.destination, f.request)).rejects.toThrow(
    "restored canonical history",
  );
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await unloggedSharedWrite(
    f.destination,
    sql`UPDATE card SET content='Later edit' WHERE id='retained'`,
  );
  const before = await snapshot(f.destination);
  await expect(installRecoveryMaterialization(f.destination, f.request)).rejects.toThrow();
  expect(await snapshot(f.destination)).toEqual(before);
});
it("refuses conflicting bookkeeping and preserves its exact existing timestamp", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  const inspected = await inspectRecoveryMaterialization(f.destination, f.request),
    record = {
      ...inspected,
      version: 1,
      selection: {
        ...inspected.selection,
        baseline: { ...inspected.selection.baseline, id: "foreign" },
      },
    };
  await f.destination.run(
    sql`INSERT INTO recovery_materialization_installation VALUES(1,${JSON.stringify(record)},9223372036854775807)`,
  );
  const before = await snapshot(f.destination);
  await expect(installRecoveryMaterialization(f.destination, f.request)).rejects.toThrow(
    "conflicting",
  );
  expect(await snapshot(f.destination)).toEqual(before);
});
it("rolls back bookkeeping after deferred commit failure and permits a fresh retry", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  const before = await snapshot(f.destination),
    db = createDatabaseAdapter(new Proxy(f.destination, {}), {
      read: (work) => withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle)),
      write: (work) =>
        withTx(f.destination, async (tx) => {
          const result = await work(tx);
          await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
          await tx.run(
            sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
          );
          await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
          return result;
        }),
    });
  await expect(installRecoveryMaterialization(db, f.request)).rejects.toThrow();
  expect(await snapshot(f.destination)).toEqual(before);
  expect((await installRecoveryMaterialization(f.destination, f.request)).changed).toBe(true);
});
it("keeps a baseline-only materialization empty while retaining archived history", async () => {
  const f = await fixture("shared-only", { baselineOnly: true });
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  const before = await snapshot(f.destination),
    result = await inspectRecoveryMaterialization(f.destination, f.request);
  expect(result.selection.effectSets).toEqual([]);
  expect(result.selection.baseline).toEqual(f.source.contents.sharedHistory.history.baseline);
  expect((await readActionHistoryRoot(f.destination, "image-root"))!.effectSets.length).toBe(2);
  expect(await snapshot(f.destination)).toEqual(before);
});
it.each(["complete", "shared-only"] as const)(
  "validates unselected archived roots during %s materialization inspection and installation",
  async (mode) => {
    const f = await fixture(mode, { baselineOnly: true });
    await installRecoveryActionHistory(f.destination, f.factory, f.request);
    await f.destination.run(sql`INSERT INTO action_effect_set(id,root_id,source)
      VALUES('unselected-pending','unselected-image-root','rebase')`);
    const before = await snapshot(f.destination);
    await expect(inspectRecoveryMaterialization(f.destination, f.request)).rejects.toThrow(
      "completed execution sets",
    );
    await expect(installRecoveryMaterialization(f.destination, f.request)).rejects.toThrow(
      "completed execution sets",
    );
    expect(await snapshot(f.destination)).toEqual(before);
    await f.destination.run(sql`DELETE FROM action_effect_set WHERE id='unselected-pending'`);
    expect(
      (await inspectRecoveryMaterialization(f.destination, f.request)).selection.effectSets,
    ).toEqual([]);
    expect((await installRecoveryMaterialization(f.destination, f.request)).changed).toBe(true);
  },
);
it("checks unselected archived roots during active progress even when the applied selection is empty", async () => {
  const f = await fixture("shared-only", { baselineOnly: true });
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await blockRecoveryWrites(f.destination, f.request);
  await activateRecoveryEpoch(f.destination, f.request);
  const before = await snapshot(f.destination);
  const rollback = Error("Roll back the deliberate history corruption");
  await expect(
    withTx(f.destination, async (tx) => {
      const guards = await tx.values(sql`SELECT sql FROM sqlite_schema
      WHERE name='recovery_write_block_action_effect_set_insert'`);
      expect(guards).toHaveLength(1);
      await tx.run(sql`DROP TRIGGER recovery_write_block_action_effect_set_insert`);
      await tx.run(sql`INSERT INTO action_effect_set(id,root_id,source)
      VALUES('unselected-pending','unselected-image-root','rebase')`);
      await tx.run(sql.raw(String(guards[0][0])));
      expect(
        (await readActiveRecoveryMaterialization(tx, f.request.destinationExpected)).effectSets,
      ).toEqual([]);
      await expect(inspectRecoveryActivationProgress(tx, f.request)).rejects.toThrow(
        "completed execution sets",
      );
      throw rollback;
    }),
  ).rejects.toBe(rollback);
  expect(await snapshot(f.destination)).toEqual(before);
  expect((await inspectRecoveryActivationProgress(f.destination, f.request)).phase).toBe("active");
});
it("refuses changed shared rows instead of assigning the bundle selection to later edits", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await unloggedSharedWrite(
    f.destination,
    sql`UPDATE card SET content='Later edit' WHERE id='retained'`,
  );
  const before = await snapshot(f.destination);
  await expect(inspectRecoveryMaterialization(f.destination, f.request)).rejects.toThrow();
  expect(await snapshot(f.destination)).toEqual(before);
});
it("refuses writer callbacks and released image authority during read-only inspection", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  const verify = vi.fn(async () => {});
  await expect(
    inspectRecoveryMaterialization(f.destination, { ...f.request, verify } as any),
  ).rejects.toThrow("writer callbacks");
  expect(verify).not.toHaveBeenCalled();
  await f.destination.run(
    sql`UPDATE local_asset_manifest SET state='released',released_at=123,release_reason='Reviewed release' WHERE owner_id=${f.owner}`,
  );
  const before = await snapshot(f.destination);
  await expect(inspectRecoveryMaterialization(f.destination, f.request)).rejects.toThrow(
    "retained destination",
  );
  expect(await snapshot(f.destination)).toEqual(before);
});
it.each(["complete", "shared-only"] as const)(
  "restores exact canonical %s history, effect attribution and unsafe sequence integers",
  async (mode) => {
    const f = await fixture(mode, { liveSource: true }),
      before = await snapshot(f.destination),
      source = await receipt(f.source.db!),
      installed = await installRecoveryActionHistory(f.destination, f.factory, f.request);
    expect(installed).toMatchObject({
      changed: true,
      mode,
      actionCount: 4,
      executionCount: 6,
      rootIds: ["image-root", "unselected-image-root"],
      selectedEffectSetIds: ["later"],
    });
    expect(installed.effectSetIds).toEqual(["unselected-origin", "origin", "later"]);
    const restored = await receipt(f.destination);
    // Recovery payloads canonicalize tagged JSON field order. SQL identity and execution rows remain exact.
    expect({ ...restored, action_effect: [] }).toEqual({ ...source, action_effect: [] });
    for (const rootId of installed.rootIds)
      expect(await readActionHistoryRoot(f.destination, rootId)).toEqual(
        await readActionHistoryRoot(f.source.db!, rootId),
      );
    expect(protectedState(await snapshot(f.destination))).toEqual(protectedState(before));
    expect(
      (
        await f.destination.values(
          sql`SELECT CAST(seq AS TEXT),typeof(seq) FROM sqlite_sequence WHERE name='action'`,
        )
      )[0],
    ).toMatchObject({ 0: "9007199254740996", 1: "integer" });
    const root = (await readActionHistoryRoot(f.destination, "image-root"))!;
    expect(root.actions[2].input).toEqual({
      reference: "kozane-image:/api/images/00000000-0000-4000-8000-000000000004.svg",
    });
    expect(root.effectSets.find((set) => set.id === "later")!.execution.executions).toHaveLength(2);
    expect(Object.isFrozen(installed.effectSetIds)).toBe(true);
  },
);
it("acknowledges exact rows without validation allocation and preserves local edits while staged capture stays blocked", async () => {
  const f = await fixture("shared-only");
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  await installRecoveryMaterialization(f.destination, f.request);
  await unloggedSharedWrite(
    f.destination,
    sql`UPDATE card SET content='Later shared edit' WHERE id='retained'`,
  );
  await f.destination.run(
    sql`INSERT INTO taskspace_local VALUES('receiving','local/later','workspace_relative',9007199254740995)`,
  );
  const schemaVersion = migrations.at(-1)!.idx,
    registry = defineActionRegistry<{ noop: unknown }, {}>({
      contractVersion: 1,
      schemaVersions: [schemaVersion],
      definitions: {
        noop: { eligibility: "syncable", prepare: (input) => input, replay: async () => null },
      },
    });
  await expect(
    runActionGroup({
      db: f.destination,
      registry,
      schemaVersion,
      invocation: { id: "after-recovery", kind: "noop", contractVersion: 1, input: {} },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => {
          throw Error("Unexpected ID");
        },
        now: () => {
          throw Error("Unexpected clock");
        },
      }),
      createContext: () => ({}),
      ...createActionHistoryCaptureHooks({
        id: "after-recovery-set",
        source: "origin",
        deviceId: "receiving",
        epochId: f.request.expected.epochId,
        hlc: "after",
        schemaVersion,
      }),
    }),
  ).rejects.toThrow("Recovery writes are blocked");
  await expect(verifyRecoveryActivation(f.destination, f.request)).rejects.toThrow(
    "Installed row differs from projection: card",
  );
  const before = await snapshot(f.destination),
    factory = vi.fn(async () => {
      throw Error("Unexpected validation");
    }),
    verify = vi.fn(async () => {});
  const result = await installRecoveryActionHistory(f.destination, factory, {
    ...f.request,
    verify,
  });
  expect(result.changed).toBe(false);
  expect(factory).not.toHaveBeenCalled();
  expect(verify).toHaveBeenCalledOnce();
  expect(await snapshot(f.destination)).toEqual(before);
  expect(await readActionHistoryRoot(f.destination, "after-recovery")).toBeNull();
});
it("rolls back history and sequence changes when the host verification refuses commit", async () => {
  const f = await fixture(),
    before = await snapshot(f.destination),
    failure = Error("Physical evidence changed");
  await expect(
    installRecoveryActionHistory(f.destination, f.factory, {
      ...f.request,
      verify: async () => {
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
  expect(await snapshot(f.destination)).toEqual(before);
  expect((await installRecoveryActionHistory(f.destination, f.factory, f.request)).changed).toBe(
    true,
  );
});
it("refuses host changes to exact protected observations and rolls back the entire attempt", async () => {
  const f = await fixture(),
    before = await snapshot(f.destination);
  await expect(
    installRecoveryActionHistory(f.destination, f.factory, {
      ...f.request,
      verify: async (tx) => {
        await tx.run(sql`UPDATE taskspace_local SET last_seen_at=9007199254740995`);
      },
    }),
  ).rejects.toThrow("protected rows");
  expect(await snapshot(f.destination)).toEqual(before);
});
it("preserves a matching acknowledgement when its host callback fails", async () => {
  const f = await fixture();
  await installRecoveryActionHistory(f.destination, f.factory, f.request);
  const before = await snapshot(f.destination),
    failure = Error("Revalidation failed");
  await expect(
    installRecoveryActionHistory(f.destination, f.factory, {
      ...f.request,
      verify: async () => {
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
  expect(await snapshot(f.destination)).toEqual(before);
});
it("refuses unrelated or partial existing history before validation and never merges it", async () => {
  const f = await fixture();
  await f.destination.run(
    sql`INSERT INTO action(seq,id,root_id,parent_id,kind,contract_ver,input,generated,hlc,device_id,epoch_id,schema_ver) VALUES(1,'foreign','foreign',NULL,'noop',1,'{}','{}','clock','device','epoch',${migrations.at(-1)!.idx})`,
  );
  const before = await snapshot(f.destination);
  await expect(installRecoveryActionHistory(f.destination, f.factory, f.request)).rejects.toThrow(
    "partial or conflicting",
  );
  expect(f.factory).not.toHaveBeenCalled();
  expect(await snapshot(f.destination)).toEqual(before);
});
it.each([false, true])(
  "refuses an invalid sequence high-water mark after restoration=%s",
  async (restored) => {
    const f = await fixture("shared-only");
    if (restored) {
      await installRecoveryActionHistory(f.destination, f.factory, f.request);
      await f.destination.run(sql`UPDATE sqlite_sequence SET seq=1 WHERE name='action'`);
    } else {
      await f.destination.run(
        sql`INSERT INTO sqlite_sequence(name,seq) VALUES('action',9007199254740995)`,
      );
    }
    f.factory.mockClear();
    const before = await snapshot(f.destination);
    await expect(installRecoveryActionHistory(f.destination, f.factory, f.request)).rejects.toThrow(
      "high-water mark",
    );
    expect(f.factory).not.toHaveBeenCalled();
    expect(await snapshot(f.destination)).toEqual(before);
  },
);
it("requires matching committed staging metadata", async () => {
  const f = await fixture("complete", { unprepared: true }),
    before = await snapshot(f.destination);
  await expect(installRecoveryActionHistory(f.destination, f.factory, f.request)).rejects.toThrow(
    "matching local and shared",
  );
  expect(f.factory).not.toHaveBeenCalled();
  expect(await snapshot(f.destination)).toEqual(before);
});
it("requires the original staging mode and independently chosen receiving identity", async () => {
  const f = await fixture(),
    before = await snapshot(f.destination);
  await expect(
    installRecoveryActionHistory(f.destination, f.factory, { ...f.request, mode: "shared-only" }),
  ).rejects.toThrow("conflicts");
  await expect(
    installRecoveryActionHistory(f.destination, f.factory, {
      ...f.request,
      destinationExpected: { ...f.request.destinationExpected, deviceId: "foreign" },
    }),
  ).rejects.toThrow("originating device");
  expect(f.factory).not.toHaveBeenCalled();
  expect(await snapshot(f.destination)).toEqual(before);
});
it("refuses released destination protection without reactivating the owner", async () => {
  const f = await fixture();
  await f.destination.run(
    sql`UPDATE local_asset_manifest SET state='released',released_at=123,release_reason='Reviewed release' WHERE owner_id=${f.owner}`,
  );
  const before = await snapshot(f.destination);
  await expect(installRecoveryActionHistory(f.destination, f.factory, f.request)).rejects.toThrow(
    "retained destination",
  );
  expect(f.factory).not.toHaveBeenCalled();
  expect(await snapshot(f.destination)).toEqual(before);
});
it("refuses archives without complete origins before SQL validation", async () => {
  const f = await fixture("shared-only", { noOrigins: true }),
    before = await snapshot(f.destination);
  await expect(installRecoveryActionHistory(f.destination, f.factory, f.request)).rejects.toThrow(
    "exactly one origin",
  );
  expect(f.factory).not.toHaveBeenCalled();
  expect(await snapshot(f.destination)).toEqual(before);
});
it("refuses changed source bytes against their independent bundle expectation before SQL allocation", async () => {
  const f = await fixture(),
    request = structuredClone(f.request) as any;
  request.contents.originalActions.actions[1].input.reference = "Changed";
  await expect(installRecoveryActionHistory(f.destination, f.factory, request)).rejects.toThrow();
  expect(f.factory).not.toHaveBeenCalled();
  expect((await f.destination.values(sql`SELECT count(*) FROM action`))[0][0]).toBe(0);
});
it("owns every expectation, source and verification callback before hashing yields", async () => {
  const f = await fixture(),
    request = structuredClone(f.request) as any,
    verify = vi.fn(async () => {}),
    unexpected = vi.fn(async () => {
      throw Error("Unexpected callback");
    });
  request.verify = verify;
  const digest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
  let changed = false;
  vi.spyOn(globalThis.crypto.subtle, "digest").mockImplementation(async (algorithm, bytes) => {
    if (!changed) {
      changed = true;
      request.contents.runArchive.effectSets.length = 0;
      request.destinationExpected.deviceId = "changed";
      request.checkpoint.sha256 = "f".repeat(64);
      request.verify = unexpected;
    }
    return digest(algorithm, bytes);
  });
  const result = await installRecoveryActionHistory(f.destination, f.factory, request);
  expect(result.actionCount).toBe(4);
  expect(verify).toHaveBeenCalledOnce();
  expect(unexpected).not.toHaveBeenCalled();
});
it("refuses the live destination as a validation database", async () => {
  const f = await fixture(),
    before = await snapshot(f.destination);
  await expect(
    installRecoveryActionHistory(f.destination, async () => f.destination, f.request),
  ).rejects.toThrow("separate database");
  expect(await snapshot(f.destination)).toEqual(before);
});
it("rolls back commit failure and permits a fresh complete retry", async () => {
  const f = await fixture(),
    before = await snapshot(f.destination),
    db = createDatabaseAdapter(new Proxy(f.destination, {}), {
      read: (work) => withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle)),
      write: (work) =>
        withTx(f.destination, async (tx) => {
          const result = await work(tx);
          if ((result as any)?.changed === true) {
            await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
            await tx.run(
              sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
            );
            await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
          }
          return result;
        }),
    });
  await expect(installRecoveryActionHistory(db, f.factory, f.request)).rejects.toThrow();
  expect(await snapshot(f.destination)).toEqual(before);
  expect((await installRecoveryActionHistory(f.destination, f.factory, f.request)).changed).toBe(
    true,
  );
});
it("withholds live writes after isolated validation transaction completion fails", async () => {
  const f = await fixture(),
    factory = async () => {
      const validation = await database();
      return createDatabaseAdapter(new Proxy(validation, {}), {
        read: (work) => withReadTx(validation, (tx) => work(tx as unknown as DatabaseHandle)),
        write: (work) =>
          withTx(validation, async (tx) => {
            await work(tx);
            throw Error("Validation commit failed");
          }),
      });
    };
  await expect(installRecoveryActionHistory(f.destination, factory, f.request)).rejects.toThrow(
    "Validation commit failed",
  );
  expect((await f.destination.values(sql`SELECT count(*) FROM action`))[0][0]).toBe(0);
});
