import { withActionService } from "../../../../core/src/actions/service-frame.js";
import { createNamespaceInTx } from "../../../../core/src/api/internal/namespace.js";
import { deleteScopeFromNamespaceInTx } from "../../../../core/src/api/internal/scope.js";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDB } from "../../test-utils/db.js";
import {
  withTx,
  withReadTx,
  withMigration,
  createDatabaseAdapter,
  type DB,
  type Tx,
  type DatabaseHandle,
  records,
} from "../../../../core/src/database.js";
import {
  enrollEmptyActionWorkspace,
  readActionWorkspaceEnrollment,
  type ActionWorkspaceIdentity,
} from "../../../../core/src/actions/workspace-enrollment.js";
import {
  createActionHistoryCaptureHooks,
  type ActionHistoryCaptureOptions,
} from "../../../../core/src/actions/history-capture.js";
import { runActionGroup, type ActionFrameAccess } from "../../../../core/src/actions/execution.js";
import { defineActionRegistry } from "../../../../core/src/actions/registry.js";
import { createActionBindings } from "../../../../core/src/actions/bindings.js";
import {
  workspaceCaptureAuthorityReceipt,
  readActionWorkspaceMaterialization,
  captureActionWorkspaceCheckpoint,
} from "../../../../core/src/actions/workspace-materialization.js";
import { withActionRecordingTransaction } from "../../../../core/src/actions/replay.js";
import { sharedRecoveryPlan } from "../../../../core/src/actions/shared-recovery.js";
import { migrations } from "../../../../core/src/generated/migrations.js";
import { applyMigrations } from "../../../../core/src/migrations/apply.js";
import { INVENTORY_COLUMNS } from "../../../../core/src/constants/inventory.js";
import { findInventoryConflicts } from "../../../../core/src/api/inventory.js";
import { createServiceContext } from "../../../../core/src/services/context.js";
import { runRequestedRepairInTx } from "../../../../core/src/actions/repair.js";
import { createInTx as createLayerInTx } from "../../../../core/src/services/internal/layers.js";
import { updateTaskspaceLocationInTx } from "../../../../core/src/api/taskspace.js";
import { UNDO_ACTION_WORKSPACE_ENROLLMENT_SQL } from "../../test-utils/legacy-migrations.js";
import {
  composeActions,
  defineCompositionReader,
  type CompositionReadHandle,
} from "../../../../core/src/actions/composition.js";

import { createServiceActionRegistry } from "../../../../core/src/actions/service-registry.js";
import { captureHistoryWriterState as state } from "../../test-utils/action-history-writer.js";

import { requireSharedRecoveryCheckpoint } from "../../../../core/src/actions/shared-recovery-checkpoint.js";
import { requireLocalRecoveryCheckpoint } from "../../../../core/src/actions/local-recovery-checkpoint.js";
import {
  stageActionWorkspaceInitialization,
  stageActionWorkspaceInitializationWithAssets,
  prepareActionWorkspaceBaseline,
  activateActionWorkspaceBaseline,
  inspectActionWorkspaceTransition,
  beginActionWorkspaceEpochTransition,
  runActionWorkspaceMigrationBatch,
  repairActionWorkspaceInitialization,
  stageActionWorkspaceRestoration,
  installActionWorkspaceRestorationInTx,
} from "../../../../core/src/actions/workspace-maintenance.js";
import {
  captureActionWorkspaceArchives,
  describeActionWorkspaceRecoveryBundle,
} from "../../../../core/src/actions/workspace-archives.js";
import {
  resolveWorkspaceSelection,
  resolveWorkspaceSelections,
  WORKSPACE_SELECTION_BATCH_MAX,
} from "../../../../core/src/actions/workspace-selection.js";

const identity: ActionWorkspaceIdentity = {
  workspaceId: "workspace",
  deviceId: "device",
  epochId: "epoch",
};

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function fixture() {
  const db = (await createTestDB()) as unknown as DB;
  type Context = { db: Tx; actions: ActionFrameAccess };
  function options(
    label: string,
    configuration: {
      metadata?: Partial<ActionHistoryCaptureOptions>;
      work?: (tx: Tx) => Promise<unknown>;
      complete?: (tx: Tx) => Promise<void>;
    } = {},
  ) {
    const hooks = createActionHistoryCaptureHooks({
      id: `set-${label}`,
      source: "origin",
      ...identity,
      hlc: "1:0",
      schemaVersion: migrations.at(-1)!.idx,
      ...configuration.metadata,
    });
    const registry = defineActionRegistry<{ root: { label: string } }, Context>({
      contractVersion: 1,
      schemaVersions: [migrations.at(-1)!.idx],
      definitions: {
        root: {
          eligibility: "syncable",
          prepare: (input) => input as { label: string },
          replay: async (_input, { context }) =>
            configuration.work
              ? configuration.work(context.db)
              : context.db.run(sql`INSERT INTO namespace VALUES(${label},${label},0)`),
        },
      },
    });
    return {
      schemaVersion: migrations.at(-1)!.idx,
      registry,
      invocation: {
        id: `root-${label}`,
        kind: "root" as const,
        contractVersion: 1,
        input: { label },
      },
      bindings: createActionBindings({
        mode: "record",
        allocateId: () => `${label}-child`,
        now: () => 1700000000,
      }),
      createContext: (actions: ActionFrameAccess, db: Tx) => ({ actions, db }),
      enter: hooks.enter,
      leave: hooks.leave,
      complete: async (tx: Tx, group: Parameters<typeof hooks.complete>[1]) => {
        await hooks.complete(tx, group);
        await configuration.complete?.(tx);
      },
    };
  }
  return {
    db,
    options,
    run: (label: string, configuration?: Parameters<typeof options>[1]) =>
      runActionGroup({ db, ...options(label, configuration) }),
  };
}

it("preserves exact workspace receipts when adapter index values are big integers", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.run("big-integer-receipt");
  await withReadTx(f.db, async (tx) => {
    const expected = await workspaceCaptureAuthorityReceipt(tx);
    expect(JSON.parse(expected)[0].length).toBeGreaterThan(0);
    const reader = new Proxy(
      { ...tx },
      {
        get(target, property) {
          if (property === "values")
            return async (query: Parameters<typeof tx.values>[0]) => {
              const rows = await target.values(query);
              return rows.map((row) =>
                typeof row[0] === "number" && Number.isInteger(row[0])
                  ? [BigInt(row[0]), ...Array.from(row).slice(1)]
                  : row,
              );
            };
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      },
    );
    expect(await workspaceCaptureAuthorityReceipt(reader)).toBe(expected);
  });
});
async function markers(db: DB) {
  expect(await db.values(sql`SELECT 1 FROM action_capture_scope`)).toHaveLength(0);
  expect(
    (
      await db.values(
        sql`SELECT root_id,action_id,effect_set_id,next_ord,next_execution_ord,mode FROM action_context`,
      )
    ).map((row) => Array.from(row)),
  ).toEqual([[null, null, null, 0, 0, "record"]]);
  expect(await db.values(sql`SELECT 1 FROM sqlite_temp_schema`)).toHaveLength(0);
}
function failedCommit(db: DB, failure: Error) {
  return createDatabaseAdapter(new Proxy(db, {}) as unknown as DatabaseHandle, {
    read: (operation) => withReadTx(db, (tx) => operation(tx as unknown as DatabaseHandle)),
    write: (operation) =>
      withTx(db, async (tx) => {
        await operation(tx as unknown as DatabaseHandle);
        throw failure;
      }),
  });
}

function recordCase<A extends { db: DB | Tx }>(
  name: string,
  write: (args: A) => Promise<unknown>,
  input: Omit<A, "db">,
  boundary: "database" | "transaction" = "transaction",
) {
  return { name, boundary, run: (db: DB | Tx) => write({ ...input, db } as A) };
}
const structuralWrites = [
  recordCase("namespace.addNamespace", records.namespace.addNamespace, { name: "New" }),
  recordCase(
    "namespace.createNamespace",
    records.namespace.createNamespace,
    { name: "New" },
    "database",
  ),
  recordCase(
    "namespace.setDefaultNamespace",
    records.namespace.setDefaultNamespace,
    { namespaceId: "n" },
    "database",
  ),
  recordCase(
    "namespace.deleteNamespace",
    records.namespace.deleteNamespace,
    { namespaceId: "n" },
    "database",
  ),
  recordCase("namespace.updateNamespaceName", records.namespace.updateNamespaceName, {
    namespaceId: "n",
    name: "New",
  }),
  recordCase("partition.addPartition", records.partition.addPartition, {
    namespaceId: "n",
    name: "New",
  }),
  recordCase("partition.updatePartitionName", records.partition.updatePartitionName, {
    namespaceId: "n",
    partitionId: "p",
    name: "New",
  }),
  recordCase("layer.addLayer", records.layer.addLayer, { namespaceId: "n", name: "New" }),
  recordCase(
    "layer.reorderLayers",
    records.layer.reorderLayers,
    { namespaceId: "n", layerIds: [] },
    "database",
  ),
  recordCase("layer.updateLayerName", records.layer.updateLayerName, {
    namespaceId: "n",
    layerId: "l",
    name: "New",
  }),
  recordCase("scope.addScope", records.scope.addScope, { name: "New" }),
  recordCase("scope.updateScopeName", records.scope.updateScopeName, { scopeId: "s", name: "New" }),
  recordCase("scope.deleteScope", records.scope.deleteScope, { scopeId: "s" }),
  recordCase(
    "scope.deleteScopeFromNamespace",
    records.scope.deleteScopeFromNamespace,
    { namespaceId: "n", scopeId: "s" },
    "database",
  ),
  recordCase("scopeArea.addScopeArea", records.scopeArea.addScopeArea, {
    namespaceId: "n",
    scopeId: "s",
    posX: 0,
    posY: 0,
    width: 100,
    height: 100,
  }),
  recordCase("scopeArea.moveScopeArea", records.scopeArea.moveScopeArea, {
    namespaceId: "n",
    scopeId: "s",
    areaId: "a",
    posX: 0,
    posY: 0,
    width: 100,
    height: 100,
  }),
  recordCase("scopeArea.deleteScopeArea", records.scopeArea.deleteScopeArea, {
    namespaceId: "n",
    scopeId: "s",
    areaId: "a",
  }),
  recordCase("warp.addWarp", records.warp.addWarp, { namespaceId: "n", posX: 0, posY: 0 }),
  recordCase("warp.moveWarp", records.warp.moveWarp, {
    namespaceId: "n",
    warpId: "w",
    posX: 0,
    posY: 0,
  }),
  recordCase("warp.deleteWarp", records.warp.deleteWarp, { namespaceId: "n", warpId: "w" }),
];

const recordModules = {
  namespace: records.namespace,
  partition: records.partition,
  layer: records.layer,
  scope: records.scope,
  scopeArea: records.scopeArea,
  warp: records.warp,
  glue: records.glue,
  scopeRel: records.scopeRel,
  cardCreate: records.cardCreate,
  cardUpdate: records.cardUpdate,
  cardStacking: records.cardStacking,
  inventoryRows: records.inventoryRows,
  inventorySlots: records.inventorySlots,
  inventoryStow: records.inventoryStow,
  inventoryRepair: records.inventoryRepair,
  compositeCards: records.compositeCards,
  compositeMove: records.compositeMove,
  compositeReassign: records.compositeReassign,
  compositeSquash: records.compositeSquash,
  taskspace: records.taskspace,
};
const otherRecordFamilies = {
  glue: ["glueCards", "unglueCards", "glueNamespaceCards", "unglueNamespaceCards"],
  scopeRel: [
    "addScopeRel",
    "removeScopeRel",
    "addScopeRels",
    "addScopeMembers",
    "removeScopeMembers",
    "removeScopeMembersFromNamespace",
  ],
  cardCreate: ["addCard", "addCards"],
  cardUpdate: ["updateCard", "updateNamespaceCardPositions", "reassignCardsToPartition"],
  cardStacking: ["reassignCardsToLayer", "reassignCardsStackOrder"],
  inventoryRows: ["addInventory", "updateInventory", "deleteInventory"],
  inventorySlots: [],
  inventoryStow: ["stowCards", "takeCards"],
  inventoryRepair: [],
  compositeCards: ["deleteNamespaceCards"],
  compositeMove: ["moveCardsToNamespace"],
  compositeReassign: ["deletePartitionWithReassign", "deleteLayerWithReassign"],
  compositeSquash: ["squashNamespaceCard"],
  taskspace: ["addTaskspace", "updateTaskspace", "updateTaskspaceName", "deleteTaskspace"],
} as const;
const otherWrites = Object.entries(otherRecordFamilies).flatMap(([key, methods]) => {
  const family = key as keyof typeof otherRecordFamilies;
  return methods.map((method) => {
    const write = (recordModules[family] as Record<string, unknown>)[method];
    if (typeof write !== "function") throw Error(`Missing record writer ${family}.${method}`);
    return {
      name: `${family}.${method}`,
      boundary: "database" as const,
      run: (db: DB | Tx): Promise<unknown> =>
        write({
          db,
          namespaceId: "n",
          sourceNamespaceId: "n",
          targetNamespaceId: "other",
          partitionId: "p",
          layerId: "l",
          taskspaceId: "t",
          scopeId: "s",
          inventoryId: "i",
          cardId: "c",
          fromPartitionId: "p",
          toPartitionId: "other",
          name: "New",
          content: "New",
          posX: 0,
          posY: 0,
          canvasWidth: 100,
          canvasHeight: 100,
          direction: "front",
          cardIds: [],
          cards: [],
          positions: [],
          glueIds: [],
        }),
    };
  });
});
const recordWrites = [...structuralWrites, ...otherWrites];

it("accounts for every structural record writer in the admission checks", () => {
  const families = ["namespace", "partition", "layer", "scope", "scopeArea", "warp"] as const;
  expect(structuralWrites.map(({ name }) => name).sort()).toEqual(
    families
      .flatMap((family) =>
        Object.keys(recordModules[family])
          .filter((method) => !method.startsWith("get"))
          .map((method) => `${family}.${method}`),
      )
      .sort(),
  );
});

it("accounts for remaining record writers and their public barrel aliases", () => {
  const mutation =
    /^(?:add|update|delete|reassign|write|release|stow|take|refit|repair|glue|unglue|dissolve|remove|squash|move)/;
  for (const [key, methods] of Object.entries(otherRecordFamilies)) {
    const family = key as keyof typeof otherRecordFamilies;
    const local =
      family === "taskspace" ? ["updateTaskspaceLocation", "updateTaskspaceLocationInTx"] : [];
    expect([...methods, ...local].sort()).toEqual(
      Object.keys(recordModules[family])
        .filter((method) => mutation.test(method))
        .sort(),
    );
  }
  for (const [barrel, leaves] of [
    [records.card, [records.cardCreate, records.cardUpdate, records.cardStacking]],
    [
      records.inventory,
      [
        records.inventoryRows,
        records.inventorySlots,
        records.inventoryStow,
        records.inventoryRepair,
      ],
    ],
    [
      records.composite,
      [
        records.compositeCards,
        records.compositeMove,
        records.compositeReassign,
        records.compositeSquash,
      ],
    ],
  ] as const) {
    for (const [method, write] of Object.entries(barrel).filter(([method]) =>
      mutation.test(method),
    )) {
      expect(leaves.some((leaf) => (leaf as Record<string, unknown>)[method] === write)).toBe(true);
    }
  }
});

it.each(recordWrites)(
  "requires capture before $name can validate, write or return early",
  async ({ run, boundary }) => {
    const f = await fixture();
    await enrollEmptyActionWorkspace(f.db, identity);
    const before = await state(f.db);
    const pending = boundary === "database" ? run(f.db) : withTx(f.db, run);
    await expect(pending).rejects.toMatchObject({ code: "action-scope-required" });
    expect(await state(f.db)).toEqual(before);
    await markers(f.db);
  },
);

it("refuses caught no-effect record calls inside an uncaptured group", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  const before = await state(f.db);
  const options = f.options("uncaptured-record", {
    work: async (db) => {
      await expect(
        deleteScopeFromNamespaceInTx({ db, namespaceId: "n", scopeId: "missing" }),
      ).rejects.toMatchObject({ code: "action-scope-required" });
    },
  });
  const { enter: _enter, leave: _leave, complete: _complete, ...uncaptured } = options;
  await expect(runActionGroup({ db: f.db, ...uncaptured })).rejects.toMatchObject({
    code: "action-scope-required",
  });
  expect(await state(f.db)).toEqual(before);
  await markers(f.db);
});

it("rolls back earlier record writes when validation failure is caught in a captured handler", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  const before = await state(f.db);
  await expect(
    f.run("invalid-record", {
      work: async (db) => {
        await records.namespace.addNamespace({ db, name: "Earlier" });
        await expect(
          records.layer.addLayer({ db, namespaceId: "n", name: "x".repeat(1001) }),
        ).rejects.toThrow("Layer name");
      },
    }),
  ).rejects.toThrow("Layer name");
  expect(await state(f.db)).toEqual(before);
  await markers(f.db);
  const result = await f.run("retry-record", {
    work: (db) => createNamespaceInTx({ db, name: "Retry" }),
  });
  expect(
    (await f.db.values(sql`SELECT name FROM namespace WHERE id=${String(result.result)}`)).map(
      (row) => Array.from(row),
    ),
  ).toEqual([["Retry"]]);
});

it("admits no-effect record calls in captured handlers and ordinary unenrolled transactions", async () => {
  const f = await fixture();
  const run = (db: Tx) =>
    deleteScopeFromNamespaceInTx({ db, namespaceId: "n", scopeId: "missing" });
  expect(await withTx(f.db, run)).toBe(false);
  await enrollEmptyActionWorkspace(f.db, identity);
  expect((await f.run("empty-record", { work: run })).result).toBe(false);
  expect(await f.db.values(sql`SELECT 1 FROM action_effect`)).toEqual([]);
  await markers(f.db);
});

it("owns structural allocation paths before enrollment admission yields", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  const group = await f.run("owned-record-paths", {
    work: async (db) => {
      const namespaceId = await records.namespace.addNamespace({ db, name: "Workspace" });
      for (const [family, write] of [
        ["layer", records.layer.addLayer],
        ["partition", records.partition.addPartition],
      ] as const) {
        const allocationPath = [`original-${family}`];
        const pending = write({ db, namespaceId, name: family, allocationPath });
        allocationPath[0] = `changed-${family}`;
        await pending;
      }
    },
  });
  const generated = JSON.stringify(group.generated);
  expect(generated).toContain("original-layer");
  expect(generated).toContain("original-partition");
  expect(generated).not.toContain("changed-");
  await markers(f.db);
});
async function refused(pending: Promise<unknown>, message: string) {
  let failure: unknown;
  try {
    await pending;
  } catch (error) {
    failure = error;
  }
  const messages: string[] = [];
  while (failure instanceof Error) {
    messages.push(failure.message);
    failure = failure.cause;
  }
  expect(messages.join("\n")).toContain(message);
}

it("leaves ordinary workspaces unenrolled and refuses populated enrollment without changing rows", async () => {
  const f = await fixture();
  expect(await readActionWorkspaceEnrollment(f.db)).toBeNull();
  await f.db.run(sql`INSERT INTO namespace VALUES('existing','Existing',0)`);
  const before = await state(f.db);
  await expect(enrollEmptyActionWorkspace(f.db, identity)).rejects.toThrow("empty workspace");
  expect(await state(f.db)).toEqual(before);
  expect(await readActionWorkspaceEnrollment(f.db)).toBeNull();
});
it("enrolls an empty baseline and binds its independently hashed bytes and versioned identity", async () => {
  const f = await fixture();
  const enrolled = await enrollEmptyActionWorkspace(f.db, identity);
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode("[]")),
  );
  expect(enrolled).toEqual({
    version: 1,
    ...identity,
    schemaId: migrations.at(-1)!.id,
    rowEncodingVersion: 1,
    baselineSha256: Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(""),
  });
  expect(await readActionWorkspaceEnrollment(f.db)).toEqual(enrolled);
  await markers(f.db);
});
it("refuses prior no-effect history and pending recovery authority even when shared rows are empty", async () => {
  const prior = await fixture();
  await prior.run("prior", { work: async () => {} });
  const history = await state(prior.db);
  await expect(enrollEmptyActionWorkspace(prior.db, identity)).rejects.toThrow(
    "empty action history",
  );
  expect(await state(prior.db)).toEqual(history);
  const pending = await fixture();
  const descriptor = JSON.stringify({
    version: 1,
    checkpoint: {},
    destinationIdentity: {},
    mode: "shared-only",
    selection: { baseline: {}, effectSets: [] },
  });
  await pending.db.run(sql`INSERT INTO recovery_write_block VALUES(1,${descriptor},0)`);
  const blocked = await state(pending.db);
  await expect(enrollEmptyActionWorkspace(pending.db, identity)).rejects.toThrow(
    "recovery authority",
  );
  expect(await state(pending.db)).toEqual(blocked);
});
it.each(sharedRecoveryPlan.loadOrder.map((table) => table.name))(
  "blocks unstamped insertion into %s after enrollment",
  async (table) => {
    const f = await fixture();
    await enrollEmptyActionWorkspace(f.db, identity);
    await refused(
      f.db.run(sql`INSERT INTO ${sql.identifier(table)} DEFAULT VALUES`),
      "requires stamped capture",
    );
    await markers(f.db);
  },
);
it("captures durable roots while blocking raw updates and deletes before, between and after roots", async () => {
  const f = await fixture();
  const enrolled = await enrollEmptyActionWorkspace(f.db, identity);
  await withActionRecordingTransaction(f.db, async (session) => {
    await refused(
      session.db.run(sql`INSERT INTO namespace VALUES('raw','Raw',0)`),
      "requires stamped capture",
    );
    await session.record(f.options("first"));
    await refused(
      session.db.run(sql`UPDATE namespace SET name='Raw' WHERE id='first'`),
      "requires stamped capture",
    );
    await session.record(f.options("second"));
  });
  await refused(f.db.run(sql`DELETE FROM namespace WHERE id='first'`), "requires stamped capture");
  expect(
    (await f.db.values(sql`SELECT id FROM namespace ORDER BY id`)).map((row) => row[0]),
  ).toEqual(["first", "second"]);
  expect((await f.db.values(sql`SELECT id FROM action ORDER BY seq`)).map((row) => row[0])).toEqual(
    ["root-first", "root-second"],
  );
  expect(
    (await f.db.values(sql`SELECT id,complete FROM action_effect_set ORDER BY id`)).map((row) =>
      Array.from(row),
    ),
  ).toEqual([
    ["set-first", 1],
    ["set-second", 1],
  ]);
  expect(await enrollEmptyActionWorkspace(f.db, identity)).toEqual(enrolled);
  await markers(f.db);
});
it.each(["workspaceId", "deviceId", "epochId"] as const)(
  "refuses a conflicting enrollment or captured %s without invoking handlers",
  async (key) => {
    const f = await fixture();
    await enrollEmptyActionWorkspace(f.db, identity);
    const before = await state(f.db);
    await expect(
      enrollEmptyActionWorkspace(f.db, { ...identity, [key]: "different" }),
    ).rejects.toThrow("identity mismatch");
    const work = vi.fn(async () => {});
    await expect(f.run("mismatch", { metadata: { [key]: "different" }, work })).rejects.toThrow(
      "differs from the enrolled workspace",
    );
    expect(work).not.toHaveBeenCalled();
    expect(await state(f.db)).toEqual(before);
    await markers(f.db);
  },
);
it("requires an explicit workspace binding and refuses later replay until normal epoch reconciliation exists", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  for (const metadata of [
    { workspaceId: undefined },
    { source: "authoritative" as const },
    { source: "rebase" as const },
  ])
    await expect(f.run("unsupported", { metadata })).rejects.toThrow(
      "differs from the enrolled workspace",
    );
  await markers(f.db);
});
it("rolls back completed capture and its markers after callback and outer commit failures, then retries cleanly", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  const before = await state(f.db);
  const failure = new Error("commit failed");
  await expect(
    f.run("failure", {
      complete: async () => {
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
  expect(await state(f.db)).toEqual(before);
  await markers(f.db);
  await expect(
    runActionGroup({ db: failedCommit(f.db, failure), ...f.options("failure") }),
  ).rejects.toBe(failure);
  expect(await state(f.db)).toEqual(before);
  await markers(f.db);
  await f.run("retry");
  await markers(f.db);
});
it("does not activate guards after an enrollment commit failure and owns request values before yielding", async () => {
  const f = await fixture();
  const before = await state(f.db);
  const failure = new Error("enrollment commit failed");
  await expect(enrollEmptyActionWorkspace(failedCommit(f.db, failure), identity)).rejects.toBe(
    failure,
  );
  expect(await state(f.db)).toEqual(before);
  await f.db.run(sql`INSERT INTO namespace VALUES('still-unenrolled','Raw write still allowed',0)`);
  await f.db.run(sql`DELETE FROM namespace WHERE id='still-unenrolled'`);
  const input = { ...identity };
  const pending = enrollEmptyActionWorkspace(f.db, input);
  input.deviceId = "changed";
  expect(await pending).toMatchObject(identity);
});
it("keeps local metadata outside shared capture and refuses enrollment record mutation or replacement", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','local-only','workspace_relative',1)`,
  );
  for (const statement of [
    sql`DELETE FROM action_workspace_enrollment`,
    sql`UPDATE action_workspace_enrollment SET descriptor=descriptor`,
    sql`INSERT OR REPLACE INTO action_workspace_enrollment SELECT * FROM action_workspace_enrollment`,
    sql`INSERT OR IGNORE INTO action_workspace_enrollment SELECT * FROM action_workspace_enrollment`,
  ])
    await expect(f.db.run(statement)).rejects.toThrow();
  await f.run("local");
  expect((await f.db.values(sql`SELECT path FROM taskspace_local`))[0][0]).toBe("local-only");
  expect(
    await f.db.values(sql`SELECT 1 FROM action_effect WHERE tbl='taskspace_local'`),
  ).toHaveLength(0);
});
it.each(["restore", "migrate"])(
  "does not let the %s context mode bypass enrolled workspace guards",
  async (mode) => {
    const f = await fixture();
    await enrollEmptyActionWorkspace(f.db, identity);
    await refused(
      withTx(f.db, async (tx) => {
        await tx.run(sql`UPDATE action_context SET mode=${mode} WHERE singleton=1`);
        await tx.run(sql`INSERT INTO namespace VALUES('raw','Raw',0)`);
      }),
      "requires stamped capture",
    );
    await markers(f.db);
  },
);
it("records no-effect roots and refuses an invalid persisted baseline identity before entering handlers", async () => {
  const f = await fixture();
  const enrolled = await enrollEmptyActionWorkspace(f.db, identity);
  await f.run("noop", { work: async () => {} });
  expect((await f.db.values(sql`SELECT count(*) FROM action_effect`))[0][0]).toBe(0);
  expect((await f.db.values(sql`SELECT count(*) FROM action`))[0][0]).toBe(1);
  await markers(f.db);
  const other = await fixture();
  await other.db.run(
    sql`INSERT INTO action_workspace_enrollment VALUES(1,${JSON.stringify({ ...enrolled, baselineSha256: "0".repeat(64) })},${migrations.at(-1)!.idx})`,
  );
  await expect(readActionWorkspaceEnrollment(other.db)).rejects.toThrow("descriptor mismatch");
  const work = vi.fn(async () => {});
  await expect(other.run("invalid", { work })).rejects.toThrow("descriptor mismatch");
  expect(work).not.toHaveBeenCalled();
});

it("requires the owning captured service frame after enrollment, including no-effect repairs", async () => {
  const f = await fixture();
  const context = createServiceContext();
  const empty = { moved: [], unglued: [], cleared: [] };
  expect(
    await withTx(f.db, (tx) => runRequestedRepairInTx(tx, context, { target: "inventories" })),
  ).toEqual(empty);
  await enrollEmptyActionWorkspace(f.db, identity);
  const before = await state(f.db);
  await expect(
    withTx(f.db, (tx) => runRequestedRepairInTx(tx, context, { target: "inventories" })),
  ).rejects.toMatchObject({
    code: "action-scope-required",
  });
  const input = {
    get name(): string {
      throw Error("Service input should not be read");
    },
  };
  await expect(
    withTx(f.db, (tx) => createLayerInTx(tx, context, "missing", input)),
  ).rejects.toMatchObject({
    code: "action-scope-required",
  });
  expect(await state(f.db)).toEqual(before);
  expect(
    (
      await f.run("service-noop", {
        work: (tx) => runRequestedRepairInTx(tx, context, { target: "inventories" }),
      })
    ).result,
  ).toEqual(empty);
  expect(await f.db.values(sql`SELECT 1 FROM action_effect`)).toHaveLength(0);
  expect(await f.db.values(sql`SELECT 1 FROM action`)).toHaveLength(1);
  await markers(f.db);
});

it("refuses service calls in an uncaptured action group and latches caught admission failures", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  const before = await state(f.db);
  const options = f.options("uncaptured-service", {
    work: async (tx) => {
      await expect(
        runRequestedRepairInTx(tx, createServiceContext(), { target: "inventories" }),
      ).rejects.toMatchObject({
        code: "action-scope-required",
      });
    },
  });
  const { enter: _enter, leave: _leave, complete: _complete, ...uncaptured } = options;
  await expect(runActionGroup({ db: f.db, ...uncaptured })).rejects.toMatchObject({
    code: "action-scope-required",
  });
  expect(await state(f.db)).toEqual(before);
  await markers(f.db);
});

it.each(["root_id", "action_id", "device_id", "epoch_id"])(
  "refuses a service frame with mismatched %s capture ownership even when the failure is caught",
  async (column) => {
    const f = await fixture();
    await enrollEmptyActionWorkspace(f.db, identity);
    const before = await state(f.db);
    await expect(
      f.run("wrong-owner", {
        work: async (tx) => {
          await tx.run(sql`INSERT INTO namespace VALUES('earlier','Earlier captured write',0)`);
          await tx.run(sql`UPDATE action_capture_scope SET ${sql.identifier(column)}='other'`);
          await expect(
            runRequestedRepairInTx(tx, createServiceContext(), { target: "inventories" }),
          ).rejects.toMatchObject({
            code: "action-scope-required",
          });
        },
      }),
    ).rejects.toMatchObject({ code: "action-scope-required" });
    expect(await state(f.db)).toEqual(before);
    await markers(f.db);
  },
);

it("keeps local taskspace observations writable outside shared service capture", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.run("taskspace", {
    work: async (tx) => {
      await tx.run(sql`INSERT INTO scope VALUES('scope','Scope')`);
      await tx.run(
        sql`INSERT INTO taskspace(id,scope_id,name,created_at,updated_at) VALUES('task','scope','Task',1,1)`,
      );
    },
  });
  const before = await state(f.db);
  await withTx(f.db, (tx) =>
    updateTaskspaceLocationInTx({
      db: tx,
      taskspaceId: "task",
      path: "device-only",
      pathKind: "workspace_relative",
      lastSeenAt: new Date(2000),
    }),
  );
  expect(
    (await f.db.values(sql`SELECT path,last_seen_at FROM taskspace_local`)).map((row) =>
      Array.from(row),
    ),
  ).toEqual([["device-only", 2]]);
  expect((await f.db.values(sql`SELECT count(*) FROM action`))[0][0]).toBe(1);
  expect((await f.db.values(sql`SELECT count(*) FROM action_effect`))[0][0]).toBe(2);
  expect((await state(f.db)).taskspace).toEqual(before.taskspace);
});

it("preserves explicit repair handler calls on schemas before workspace enrollment", async () => {
  const f = await fixture();
  await withMigration(f.db, async () => [
    ...UNDO_ACTION_WORKSPACE_ENROLLMENT_SQL.map((text) => ({ sql: text, args: [] })),
    { sql: "DELETE FROM __drizzle_migrations WHERE created_at=?", args: [migrations.at(-1)!.when] },
  ]);
  expect(
    await withTx(f.db, (tx) =>
      runRequestedRepairInTx(tx, createServiceContext(), { target: "inventories" }),
    ),
  ).toEqual({
    moved: [],
    unglued: [],
    cleared: [],
  });
});

it("admits each nested service through its own captured handler frame", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  type Context = { db: Tx; actions: ActionFrameAccess };
  const calls = vi.fn();
  const registry = defineActionRegistry<{ root: {}; child: {} }, Context>({
    contractVersion: 1,
    schemaVersions: [migrations.at(-1)!.idx],
    definitions: {
      root: {
        eligibility: "syncable",
        prepare: () => ({}),
        replay: async (_input, { context }) => {
          await runRequestedRepairInTx(context.db, createServiceContext(), {
            target: "inventories",
          });
          await context.actions.child(["repair"], "child", {});
          await runRequestedRepairInTx(context.db, createServiceContext(), {
            target: "inventories",
          });
          calls("root");
        },
      },
      child: {
        eligibility: "syncable",
        prepare: () => ({}),
        replay: async (_input, { context }) => {
          await runRequestedRepairInTx(context.db, createServiceContext(), {
            target: "inventories",
          });
          calls("child");
        },
      },
    },
  });
  await runActionGroup({ ...f.options("nested-services"), db: f.db, registry });
  expect(calls.mock.calls).toEqual([["child"], ["root"]]);
  expect(await f.db.values(sql`SELECT 1 FROM action`)).toHaveLength(2);
  expect(await f.db.values(sql`SELECT 1 FROM action_effect`)).toHaveLength(0);
  await markers(f.db);
});

it.each([false, true])(
  "requires captured services for a composition with readers (capture=%s)",
  async (capture) => {
    const f = await fixture();
    await enrollEmptyActionWorkspace(f.db, identity);
    const before = await state(f.db);
    const { invocation, bindings, enter, leave, complete } = f.options("composed-service");
    const recover = async () => {
      throw Error("Unexpected filesystem recovery");
    };
    const registry = createServiceActionRegistry({
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    });
    const read = vi.fn(async (handle: CompositionReadHandle) =>
      handle.select({ id: sql<string>`id` }).from(sql`namespace`),
    );
    const pending = composeActions({
      db: f.db,
      id: invocation.id,
      schemaVersion: migrations.at(-1)!.idx,
      registry,
      bindings,
      value: createServiceContext(),
      readers: { names: defineCompositionReader({ prepare: () => ({}), read }) },
      operation: async (access) => {
        expect(await access.read("names", {})).toEqual([]);
        await access.dispatch(["repair"], "system.repair", {
          args: {},
          body: { target: "inventories" },
        });
        expect(await access.read("names", {})).toEqual([]);
      },
      ...(capture ? { enter, leave, complete } : {}),
    });
    if (capture) {
      await pending;
      expect(await f.db.values(sql`SELECT 1 FROM action`)).toHaveLength(2);
      expect(await f.db.values(sql`SELECT 1 FROM action_effect`)).toHaveLength(0);
    } else {
      await expect(pending).rejects.toMatchObject({ code: "action-scope-required" });
      expect(await state(f.db)).toEqual(before);
    }
    expect(read).toHaveBeenCalledTimes(capture ? 2 : 0);
    await markers(f.db);
  },
);

it("publishes the finalized contract 1 composition and its ordered captured children", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  const { invocation, enter, leave, complete } = f.options("composed-v8");
  let allocated = 0;
  const recover = async () => {
    throw Error("Unexpected filesystem recovery");
  };
  const group = await composeActions({
    db: f.db,
    id: invocation.id,
    schemaVersion: migrations.at(-1)!.idx,
    registry: createServiceActionRegistry({
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    }),
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => `v8-${++allocated}`,
      now: () => 1,
    }),
    value: createServiceContext(),
    readers: {},
    operation: async (access) => {
      await access.dispatch(["namespace"], "namespaces.create", {
        args: {},
        body: { name: "Captured" },
      });
      await access.dispatch(["repair"], "system.repair", {
        args: {},
        body: { target: "inventories" },
      });
    },
    enter,
    leave,
    complete,
  });
  const stored = (await f.db.values(sql`SELECT input FROM action WHERE id=${invocation.id}`))[0][0];
  expect(JSON.parse(String(stored))).toEqual(group.invocation.input);
  expect(
    (await f.db.values(sql`SELECT kind,contract_ver FROM action ORDER BY seq`)).map((row) =>
      Array.from(row),
    ),
  ).toEqual([
    ["system.compose", 1],
    ["namespaces.create", 1],
    ["system.repair", 1],
  ]);
  expect(await f.db.values(sql`SELECT 1 FROM action_effect`)).toHaveLength(3);
  await markers(f.db);
});

it("captures the enrolled empty baseline without manufacturing history or changing rows", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  const before = await state(f.db);
  const selection = await readActionWorkspaceMaterialization(f.db, identity);
  expect(selection.baseline.id).toBe(identity.epochId);
  expect(selection.baseline.projection.tables).toHaveLength(12);
  expect(selection.baseline.projection.tables.every((table) => table.rows.length === 0)).toBe(true);
  expect(selection.effectSets).toEqual([]);
  expect(Object.isFrozen(selection.baseline.projection.tables)).toBe(true);
  const captured = await captureActionWorkspaceCheckpoint(f.db, identity, "empty-checkpoint");
  expect(captured.shared.payload.selection).toEqual({
    baselineId: identity.epochId,
    effectSets: [],
  });
  expect(captured.actions.payload.actions).toEqual([]);
  expect(await state(f.db)).toEqual(before);
});

it("captures complete origins in exact SQL sequence order with no-op sets and matching local rows", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.db.run(sql`INSERT INTO sqlite_sequence(name,seq) VALUES('action',9007199254740992)`);
  await f.run("z-first");
  await f.run("m-empty", { work: async () => {} });
  await f.run("a-last", {
    work: (tx) => tx.run(sql`UPDATE namespace SET name=${"\ufeffexact\0🪁"} WHERE id='z-first'`),
  });
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('local-only',${"local/🪁\0path"},'workspace_relative',9007199254740993)`,
  );
  const before = await state(f.db);
  const selected = await withReadTx(f.db, (tx) => readActionWorkspaceMaterialization(tx, identity));
  expect(selected.effectSets).toEqual([
    { id: "set-z-first", rootId: "root-z-first", effectCount: 1, executionCount: 1 },
    { id: "set-m-empty", rootId: "root-m-empty", effectCount: 0, executionCount: 1 },
    { id: "set-a-last", rootId: "root-a-last", effectCount: 1, executionCount: 1 },
  ]);
  const captured = await captureActionWorkspaceCheckpoint(f.db, identity, "checkpoint");
  expect(captured.actions.payload.actions.map((action) => action.seq)).toEqual([
    "9007199254740993",
    "9007199254740994",
    "9007199254740995",
  ]);
  expect(captured.executions.payload.effectSets.map((set) => set.id)).toEqual(
    selected.effectSets.map((set) => set.id),
  );
  expect(
    captured.shared.projection.tables.find((table) => table.name === "namespace")!.rows[0].name,
  ).toEqual(["text", "\ufeffexact\0🪁"]);
  expect(
    captured.local.snapshot.tables.find((table) => table.name === "taskspace_local")!.rows[0]
      .last_seen_at,
  ).toEqual(["integer", "9007199254740993"]);
  expect(captured.local.snapshot.selection.effectSetIds).toEqual(
    selected.effectSets.map((set) => set.id),
  );
  await requireSharedRecoveryCheckpoint(
    captured.shared.payload,
    captured.shared.checkpoint,
    captured.local.snapshot.identity,
  );
  await requireLocalRecoveryCheckpoint(captured.local.snapshot, captured.local.checkpoint);
  expect(await state(f.db)).toEqual(before);
  await markers(f.db);
});

it.each(["workspaceId", "deviceId", "epochId"] as const)(
  "refuses a different trusted %s before capturing enrolled history",
  async (field) => {
    const f = await fixture();
    await enrollEmptyActionWorkspace(f.db, identity);
    const before = await state(f.db);
    await expect(
      captureActionWorkspaceCheckpoint(f.db, { ...identity, [field]: "other" }, "checkpoint"),
    ).rejects.toThrow("identity mismatch");
    expect(await state(f.db)).toEqual(before);
  },
);

it("requires enrollment and owns checkpoint identity before the first read yields", async () => {
  const f = await fixture();
  await expect(readActionWorkspaceMaterialization(f.db, identity)).rejects.toThrow(
    "identity mismatch",
  );
  await enrollEmptyActionWorkspace(f.db, identity);
  const expected = { ...identity };
  const pending = captureActionWorkspaceCheckpoint(f.db, expected, "owned");
  expected.deviceId = "changed";
  expect((await pending).local.snapshot.identity).toEqual({
    ...identity,
    schemaId: migrations.at(-1)!.id,
    checkpointId: "owned",
  });
});

it("refuses an in-progress captured handler without disturbing its eventual publication", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.run("pending", {
    work: async (tx) => {
      await expect(readActionWorkspaceMaterialization(tx, identity)).rejects.toThrow(
        "requires clear capture and recovery authority",
      );
    },
  });
  expect((await readActionWorkspaceMaterialization(f.db, identity)).effectSets).toHaveLength(1);
});

async function corruptWithCanonicalTrigger(
  db: DB,
  trigger: string,
  change: ReturnType<typeof sql>,
) {
  await withTx(db, async (tx) => {
    const definition = (
      await tx.values(sql`SELECT sql FROM sqlite_schema WHERE name=${trigger}`)
    )[0][0];
    await tx.run(sql`DROP TRIGGER ${sql.identifier(trigger)}`);
    await tx.run(change);
    await tx.run(sql.raw(String(definition)));
  });
}

it("refuses changed live rows after reconstructing the enrolled empty baseline and full history", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.run("row");
  await corruptWithCanonicalTrigger(
    f.db,
    "action_workspace_guard_namespace_update",
    sql`UPDATE namespace SET name='changed'`,
  );
  const before = await state(f.db);
  await expect(captureActionWorkspaceCheckpoint(f.db, identity, "changed")).rejects.toThrow(
    "Installed row differs from projection",
  );
  expect(await state(f.db)).toEqual(before);
});

it("refuses a changed full before image even when final rows and counts still match", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.run("row");
  await f.run("rename", {
    work: (tx) => tx.run(sql`UPDATE namespace SET name='renamed' WHERE id='row'`),
  });
  await corruptWithCanonicalTrigger(
    f.db,
    "action_effect_update",
    sql`UPDATE action_effect SET before_image=json_set(before_image,'$.name',json_array('text','wrong')) WHERE effect_set_id='set-rename'`,
  );
  const before = await state(f.db);
  await expect(captureActionWorkspaceCheckpoint(f.db, identity, "changed-before")).rejects.toThrow(
    "Before image mismatch",
  );
  expect(await state(f.db)).toEqual(before);
});

it("refuses committed history from another device even when its rows still reconstruct", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.run("row");
  await corruptWithCanonicalTrigger(
    f.db,
    "action_original_update",
    sql`UPDATE action SET device_id='other'`,
  );
  await expect(readActionWorkspaceMaterialization(f.db, identity)).rejects.toThrow(
    "history mismatch",
  );
});

it("does not return checkpoint descriptors after read completion fails", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.run("row");
  const before = await state(f.db),
    failure = Error("Read completion rejected");
  const db = createDatabaseAdapter(new Proxy(f.db, {}) as unknown as DatabaseHandle, {
    read: (operation) =>
      withReadTx(f.db, async (tx) => {
        await operation(tx as unknown as DatabaseHandle);
        throw failure;
      }),
    write: () => {
      throw Error("Unexpected write");
    },
  });
  await expect(captureActionWorkspaceCheckpoint(db, identity, "failed-read")).rejects.toBe(failure);
  expect(await state(f.db)).toEqual(before);
});

it("refuses retained history that no longer belongs to any original root", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.run("one", { work: async () => {} });
  await f.run("two", { work: async () => {} });
  await corruptWithCanonicalTrigger(
    f.db,
    "action_original_update",
    sql`UPDATE action SET root_id=CASE id WHEN 'root-one' THEN 'root-two' ELSE 'root-one' END,parent_id=CASE id WHEN 'root-one' THEN 'root-two' ELSE 'root-one' END`,
  );
  const before = await state(f.db);
  await expect(readActionWorkspaceMaterialization(f.db, identity)).rejects.toThrow(
    "does not cover all retained history",
  );
  expect(await state(f.db)).toEqual(before);
});

it("refuses conflicting recovery authority while preserving its durable write block", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.db.run(
    sql`INSERT INTO recovery_write_block(id,descriptor,blocked_at) VALUES(1,${JSON.stringify({ version: 1, checkpoint: {}, destinationIdentity: identity, mode: "complete", selection: { baseline: {}, effectSets: [] } })},0)`,
  );
  const before = await state(f.db);
  await expect(captureActionWorkspaceCheckpoint(f.db, identity, "blocked")).rejects.toThrow(
    "Workspace enrollment conflicts with recovery authority",
  );
  expect(await state(f.db)).toEqual(before);
});

it("discovers every baseline image under the staging transaction before committing protection", async () => {
  const f = await fixture();
  const name = ".kozane/assets/images/00000000-0000-4000-8000-000000000001.svg";
  await f.db.run(
    sql`INSERT INTO namespace VALUES('seeded',${"kozane-image:/api/images/" + name.split("/").at(-1)},0)`,
  );
  const catalog = {
    version: 1 as const,
    entries: [{ name, byteLength: 1, sha256: "a".repeat(64) }],
  };
  const discover = vi.fn(async (tx: Tx, names: readonly string[]) => {
    expect(names).toEqual([name]);
    expect(Object.isFrozen(names)).toBe(true);
    expect((await tx.values(sql`SELECT id FROM namespace`)).map((row) => Array.from(row))).toEqual([
      ["seeded"],
    ]);
    return catalog;
  });
  const result = await stageActionWorkspaceInitializationWithAssets(
    f.db,
    { id: "discovered", identity },
    discover,
  );
  expect(discover).toHaveBeenCalledOnce();
  expect(result.phase).toBe("pending");
  const source = JSON.parse(
    String((await f.db.values(sql`SELECT source FROM action_workspace_transition`))[0][0]),
  );
  expect(source.provisional.assets).toEqual(catalog);
  expect(
    (await f.db.values(sql`SELECT state FROM local_asset_manifest`)).map((row) => Array.from(row)),
  ).toEqual([["pending"]]);
  await expect(f.db.run(sql`UPDATE namespace SET name='unlogged'`)).rejects.toThrow();
  await stageActionWorkspaceInitializationWithAssets(
    f.db,
    { id: "discovered", identity },
    discover,
  );
  expect(discover).toHaveBeenCalledOnce();
});

it.each(["shared rows", "rejection", "malformed catalog"])(
  "rolls back baseline staging after discovery changes %s",
  async (failure) => {
    const f = await fixture();
    await f.db.run(sql`INSERT INTO namespace VALUES('seeded','Before',0)`);
    const before = await state(f.db);
    await expect(
      stageActionWorkspaceInitializationWithAssets(
        f.db,
        { id: "discovered", identity },
        async (tx) => {
          if (failure === "shared rows") await tx.run(sql`UPDATE namespace SET name='Changed'`);
          if (failure === "rejection") throw Error("Discovery refused");
          return { version: failure === "malformed catalog" ? 2 : 1, entries: [] } as never;
        },
      ),
    ).rejects.toThrow();
    expect(await state(f.db)).toEqual(before);
    expect(await f.db.values(sql`SELECT 1 FROM action_workspace_transition`)).toEqual([]);
    expect(await f.db.values(sql`SELECT 1 FROM local_asset_manifest`)).toEqual([]);
  },
);

it("stages a populated production baseline and blocks all shared boundaries until validated activation", async () => {
  const f = await fixture();
  await f.db.run(sql`INSERT INTO namespace VALUES('seeded','Seeded before enrollment',0)`);
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('local','untouched','workspace_relative',9007199254740993)`,
  );
  const local = await f.db.values(sql`SELECT CAST(last_seen_at AS TEXT),path FROM taskspace_local`);
  const staged = await stageActionWorkspaceInitialization(f.db, { id: "initialize", identity });
  expect(staged.phase).toBe("pending");
  await refused(f.db.run(sql`UPDATE namespace SET name='blocked'`), "stamped capture");
  await expect(f.run("blocked", { work: async () => {} })).rejects.toThrow(
    "blocked by a transition",
  );
  await expect(
    runRequestedRepairInTx(f.db as unknown as Tx, createServiceContext(), {
      target: "inventories",
    }),
  ).rejects.toMatchObject({
    code: "action-scope-required",
  });
  expect((await inspectActionWorkspaceTransition(f.db, staged.request)).phase).toBe(
    "validation-pending",
  );
  expect(
    (
      await prepareActionWorkspaceBaseline(
        f.db,
        staged.request,
        async () => createTestDB() as unknown as DB,
      )
    ).phase,
  ).toBe("prepared");
  const activated = await activateActionWorkspaceBaseline(f.db, staged.request);
  expect(activated.changed).toBe(true);
  expect((await readActionWorkspaceEnrollment(f.db))!.baselineSha256).toBe(
    activated.baseline.sha256,
  );
  expect(
    (await readActionWorkspaceMaterialization(f.db, identity)).baseline.projection.tables.find(
      (table) => table.name === "namespace",
    )!.rows,
  ).toHaveLength(1);
  await f.run("after-initialization");
  expect(
    (await captureActionWorkspaceCheckpoint(f.db, identity, "populated")).local.snapshot.selection
      .effectSetIds,
  ).toEqual(["set-after-initialization"]);
  expect(
    (await f.db.values(sql`SELECT CAST(last_seen_at AS TEXT),path FROM taskspace_local`)).map(
      (row) => Array.from(row),
    ),
  ).toEqual(local.map((row) => Array.from(row)));
  const after = await state(f.db);
  expect((await activateActionWorkspaceBaseline(f.db, staged.request)).changed).toBe(false);
  expect(
    (await stageActionWorkspaceInitialization(f.db, { id: "initialize", identity })).changed,
  ).toBe(false);
  expect(await state(f.db)).toEqual(after);
  await markers(f.db);
});

it("rolls back failed staging and activation commits and resumes the prepared populated baseline", async () => {
  const f = await fixture(),
    failure = Error("Initialization commit rejected");
  await f.db.run(sql`INSERT INTO namespace VALUES('seeded','Unchanged',0)`);
  const before = await state(f.db);
  await expect(
    stageActionWorkspaceInitialization(failedCommit(f.db, failure), { id: "initialize", identity }),
  ).rejects.toBe(failure);
  expect(await state(f.db)).toEqual(before);
  const staged = await stageActionWorkspaceInitialization(f.db, { id: "initialize", identity });
  await prepareActionWorkspaceBaseline(
    f.db,
    staged.request,
    async () => createTestDB() as unknown as DB,
  );
  const prepared = await state(f.db);
  await expect(
    activateActionWorkspaceBaseline(failedCommit(f.db, failure), staged.request),
  ).rejects.toBe(failure);
  expect(await state(f.db)).toEqual(prepared);
  expect((await inspectActionWorkspaceTransition(f.db, staged.request)).phase).toBe(
    "activation-pending",
  );
  await activateActionWorkspaceBaseline(f.db, staged.request);
});

it("requires every explicit repair batch and never repeats its committed callback", async () => {
  const f = await fixture();
  await f.db.run(sql`INSERT INTO namespace VALUES('seeded','Unchanged',0)`);
  const staged = await stageActionWorkspaceInitialization(f.db, {
    id: "repair",
    identity,
    repair: "inventories",
  });
  const allocate = vi.fn(async () => createTestDB() as unknown as DB);
  await expect(prepareActionWorkspaceBaseline(f.db, staged.request, allocate)).rejects.toThrow(
    "batches are incomplete",
  );
  expect(allocate).not.toHaveBeenCalled();
  await repairActionWorkspaceInitialization(f.db, staged.request);
  expect((await repairActionWorkspaceInitialization(f.db, staged.request)).changed).toBe(false);
  await prepareActionWorkspaceBaseline(f.db, staged.request, allocate);
  await activateActionWorkspaceBaseline(f.db, staged.request);
  await f.run("after-repair");
  const after = await state(f.db);
  expect((await repairActionWorkspaceInitialization(f.db, staged.request)).changed).toBe(false);
  expect(await state(f.db)).toEqual(after);
});

it("preserves failed validation evidence and refuses a live validation database", async () => {
  const f = await fixture();
  await f.db.run(sql`INSERT INTO namespace VALUES('seeded','Unchanged',0)`);
  const staged = await stageActionWorkspaceInitialization(f.db, { id: "validate", identity });
  await expect(
    prepareActionWorkspaceBaseline(f.db, staged.request, async () => f.db),
  ).rejects.toThrow("separate database");
  expect((await inspectActionWorkspaceTransition(f.db, staged.request)).phase).toBe(
    "validation-pending",
  );
  await refused(f.db.run(sql`DELETE FROM namespace`), "stamped capture");
  await prepareActionWorkspaceBaseline(
    f.db,
    staged.request,
    async () => createTestDB() as unknown as DB,
  );
  await activateActionWorkspaceBaseline(f.db, staged.request);
});

it("archives the source baseline and ordered history while epoch batches commit exactly once", async () => {
  const f = await fixture();
  const first = await stageActionWorkspaceInitialization(f.db, { id: "initialize", identity });
  await prepareActionWorkspaceBaseline(
    f.db,
    first.request,
    async () => createTestDB() as unknown as DB,
  );
  await activateActionWorkspaceBaseline(f.db, first.request);
  await f.run("original");
  const archived = (await state(f.db)).action;
  const transition = await beginActionWorkspaceEpochTransition(f.db, {
    id: "migrate",
    source: identity,
    epochId: "next-epoch",
    batches: ["rename", "noop"],
  });
  const rename = vi.fn(async (tx: Tx) => {
    await tx.run(sql`UPDATE namespace SET name='Repaired baseline'`);
  });
  const noop = vi.fn(async () => {});
  await expect(runActionWorkspaceMigrationBatch(f.db, transition.request, 1, noop)).rejects.toThrow(
    "in order",
  );
  await runActionWorkspaceMigrationBatch(f.db, transition.request, 0, rename);
  expect(
    (await runActionWorkspaceMigrationBatch(f.db, transition.request, 0, rename)).changed,
  ).toBe(false);
  expect(rename).toHaveBeenCalledTimes(1);
  await runActionWorkspaceMigrationBatch(f.db, transition.request, 1, noop);
  await prepareActionWorkspaceBaseline(
    f.db,
    transition.request,
    async () => createTestDB() as unknown as DB,
  );
  await activateActionWorkspaceBaseline(f.db, transition.request);
  expect((await state(f.db)).action).toEqual(archived);
  expect(await f.db.values(sql`SELECT 1 FROM action_workspace_baseline`)).toHaveLength(2);
  const next = { ...identity, epochId: "next-epoch" };
  expect((await readActionWorkspaceMaterialization(f.db, next)).effectSets).toEqual([]);
  await f.run("later", { metadata: { epochId: next.epochId } });
  expect(
    (await readActionWorkspaceMaterialization(f.db, next)).effectSets.map((set) => set.id),
  ).toEqual(["set-later"]);
  await expect(f.run("old-epoch")).rejects.toThrow("differs from the enrolled workspace");
  const after = await state(f.db);
  expect((await runActionWorkspaceMigrationBatch(f.db, transition.request, 1, noop)).changed).toBe(
    false,
  );
  expect(noop).toHaveBeenCalledTimes(1);
  expect(await state(f.db)).toEqual(after);
});

it("rolls back migration data, schema and progress when guards or a commit fail", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.run("original");
  const staged = await beginActionWorkspaceEpochTransition(f.db, {
    id: "migrate",
    source: identity,
    epochId: "next",
    batches: ["batch"],
  });
  const before = await state(f.db);
  await expect(
    runActionWorkspaceMigrationBatch(f.db, staged.request, 0, async (tx) => {
      await tx.run(sql`UPDATE namespace SET name='not committed'`);
      await tx.run(sql`DROP TRIGGER action_workspace_guard_scope_insert`);
    }),
  ).rejects.toThrow("canonical");
  expect(await state(f.db)).toEqual(before);
  const failure = Error("Batch commit rejected");
  const repair = vi.fn(async (tx: Tx) => {
    await tx.run(sql`UPDATE namespace SET name='committed once'`);
  });
  await expect(
    runActionWorkspaceMigrationBatch(failedCommit(f.db, failure), staged.request, 0, repair),
  ).rejects.toBe(failure);
  expect(await state(f.db)).toEqual(before);
  await runActionWorkspaceMigrationBatch(f.db, staged.request, 0, repair);
  expect(repair).toHaveBeenCalledTimes(2);
});

it("restores an exact selected prefix while retaining unselected canonical history and local metadata", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.run("one");
  const selected = await readActionWorkspaceMaterialization(f.db, identity);
  await f.run("two");
  await f.db.run(
    sql`INSERT INTO taskspace_local VALUES('local-only','same path','workspace_relative',9007199254740993)`,
  );
  const retained = (await state(f.db)).action;
  const staged = await stageActionWorkspaceRestoration(f.db, {
    id: "restore",
    identity,
    selection: selected,
  });
  await prepareActionWorkspaceBaseline(
    f.db,
    staged.request,
    async () => createTestDB() as unknown as DB,
  );
  await activateActionWorkspaceBaseline(f.db, staged.request);
  expect((await f.db.values(sql`SELECT id FROM namespace`)).map((row) => row[0])).toEqual(["one"]);
  expect((await state(f.db)).action).toEqual(retained);
  expect(await readActionWorkspaceMaterialization(f.db, identity)).toEqual(selected);
  expect(
    (await f.db.values(sql`SELECT CAST(last_seen_at AS TEXT) FROM taskspace_local`))[0][0],
  ).toBe("9007199254740993");
  await f.run("three");
  expect(
    (await readActionWorkspaceMaterialization(f.db, identity)).effectSets.map((set) => set.id),
  ).toEqual(["set-one", "set-three"]);
  const after = await state(f.db);
  expect((await activateActionWorkspaceBaseline(f.db, staged.request)).changed).toBe(false);
  expect(await state(f.db)).toEqual(after);
});

it("rolls back selected replacement with its caller-owned transaction and after a failed commit", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  const selected = await readActionWorkspaceMaterialization(f.db, identity);
  await f.run("later");
  const staged = await stageActionWorkspaceRestoration(f.db, {
    id: "restore",
    identity,
    selection: selected,
  });
  await prepareActionWorkspaceBaseline(
    f.db,
    staged.request,
    async () => createTestDB() as unknown as DB,
  );
  const before = await state(f.db),
    failure = Error("Parent commit rejected");
  await expect(
    withTx(f.db, async (tx) => {
      await tx.run(
        sql`INSERT INTO taskspace_local VALUES('caller-local','owned','workspace_relative',1)`,
      );
      await installActionWorkspaceRestorationInTx(tx, staged.request);
      expect(await tx.values(sql`SELECT 1 FROM namespace`)).toHaveLength(0);
      throw failure;
    }),
  ).rejects.toBe(failure);
  expect(await state(f.db)).toEqual(before);
  await expect(
    activateActionWorkspaceBaseline(failedCommit(f.db, failure), staged.request),
  ).rejects.toBe(failure);
  expect(await state(f.db)).toEqual(before);
  await withTx(f.db, async (tx) => {
    await tx.run(
      sql`INSERT INTO taskspace_local VALUES('caller-local','owned','workspace_relative',1)`,
    );
    await installActionWorkspaceRestorationInTx(tx, staged.request);
  });
  expect(await f.db.values(sql`SELECT 1 FROM namespace`)).toHaveLength(0);
  expect(await f.db.values(sql`SELECT 1 FROM taskspace_local`)).toHaveLength(1);
});

it("refuses incomplete or mismatched restoration selections before staging any changes", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.run("one");
  const selected = await readActionWorkspaceMaterialization(f.db, identity),
    before = await state(f.db);
  await expect(
    stageActionWorkspaceRestoration(f.db, {
      id: "bad-count",
      identity,
      selection: {
        ...selected,
        effectSets: selected.effectSets.map((set) => ({ ...set, effectCount: 0 })),
      },
    }),
  ).rejects.toThrow("complete selected execution");
  await expect(
    stageActionWorkspaceRestoration(f.db, {
      id: "bad-baseline",
      identity,
      selection: { ...selected, baseline: { ...selected.baseline, id: "other" } },
    }),
  ).rejects.toThrow("baseline or identity mismatch");
  expect(await state(f.db)).toEqual(before);
});

it("resolves multiple roots and rechecks live admission for later calls in the same transaction", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.run("one");
  await f.run("two");
  const selected = await readActionWorkspaceMaterialization(f.db, identity);
  const before = await state(f.db);
  await withTx(f.db, async (tx) => {
    const resolved = await resolveWorkspaceSelection(tx, identity, selected);
    const resolvedBatch = await resolveWorkspaceSelections(tx, identity, [selected, selected]);
    expect(resolvedBatch).toEqual([resolved, resolved]);
    expect(resolved.selection).toEqual(selected);
    expect(
      resolved.projection.tables
        .find((table) => table.name === "namespace")!
        .rows.map((row) => row.id[1]),
    ).toEqual(["one", "two"]);
    await tx.run(sql`CREATE TEMP TABLE workspace_selection_probe(id TEXT)`);
    await expect(resolveWorkspaceSelection(tx, identity, selected)).rejects.toThrow(
      "temporary schema objects",
    );
    await expect(resolveWorkspaceSelections(tx, identity, [selected, selected])).rejects.toThrow(
      "temporary schema objects",
    );
    await tx.run(sql`DROP TABLE temp.workspace_selection_probe`);
    expect(await resolveWorkspaceSelection(tx, identity, selected)).toEqual(resolved);
    expect(await resolveWorkspaceSelections(tx, identity, [selected, selected])).toEqual(
      resolvedBatch,
    );
  });
  expect(await state(f.db)).toEqual(before);
});

it("owns every batched selection before SQL and preserves distinct and repeated prefix order", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  const empty = await readActionWorkspaceMaterialization(f.db, identity);
  await f.run("one");
  const first = await readActionWorkspaceMaterialization(f.db, identity);
  await f.run("two");
  const full = await readActionWorkspaceMaterialization(f.db, identity);
  const expected = structuredClone([full, empty, first, first]);
  const borrowed = structuredClone(expected);
  const before = await state(f.db);
  let changed = false;
  await withReadTx(f.db, async (tx) => {
    const reader = new Proxy(
      { ...tx },
      {
        get(_target, key) {
          if (key === "values")
            return (query: Parameters<typeof tx.values>[0]) => {
              if (!changed) {
                changed = true;
                for (const selection of borrowed) {
                  Object.defineProperty(selection, "effectSets", { value: [] });
                  Object.defineProperty(selection.baseline.projection, "tables", { value: [] });
                }
              }
              return tx.values(query);
            };
          const value = Reflect.get(tx, key, tx);
          return typeof value === "function" ? value.bind(tx) : value;
        },
      },
    ) as typeof tx;
    const results = await resolveWorkspaceSelections(reader, identity, borrowed);
    expect(results.map((result) => result.selection)).toEqual(expected);
    expect(
      results.map(
        (result) =>
          result.projection.tables.find((table) => table.name === "namespace")!.rows.length,
      ),
    ).toEqual([2, 0, 1, 1]);
    expect(Object.isFrozen(results)).toBe(true);
    await expect(
      resolveWorkspaceSelections(tx, identity, [
        full,
        {
          ...first,
          baseline: { ...first.baseline, id: "wrong" },
        },
      ]),
    ).rejects.toThrow("baseline or identity mismatch");
    await expect(
      resolveWorkspaceSelections(tx, identity, [
        full,
        {
          ...first,
          effectSets: first.effectSets.map((set) => ({
            ...set,
            executionCount: set.executionCount + 1,
          })),
        },
      ]),
    ).rejects.toThrow("complete selected execution set");
  });
  expect(changed).toBe(true);
  expect(await state(f.db)).toEqual(before);
});

it("refuses oversized or accessor selection batches before SQL and handles an empty batch", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  const selected = await readActionWorkspaceMaterialization(f.db, identity);
  await withReadTx(f.db, async (tx) => {
    const values = vi.fn((query: Parameters<typeof tx.values>[0]) => tx.values(query));
    const reader = new Proxy(
      { ...tx },
      {
        get(_target, key) {
          if (key === "values") return values;
          const value = Reflect.get(tx, key, tx);
          return typeof value === "function" ? value.bind(tx) : value;
        },
      },
    ) as typeof tx;
    await expect(
      resolveWorkspaceSelections(
        reader,
        identity,
        Array(WORKSPACE_SELECTION_BATCH_MAX + 1).fill(selected),
      ),
    ).rejects.toThrow("batch exceeds its limit");
    const getter = vi.fn(() => selected);
    const accessor: unknown[] = [];
    Object.defineProperty(accessor, "0", { enumerable: true, get: getter });
    await expect(resolveWorkspaceSelections(reader, identity, accessor)).rejects.toThrow(
      "plain array entries",
    );
    expect(getter).not.toHaveBeenCalled();
    expect(await resolveWorkspaceSelections(reader, identity, [])).toEqual([]);
    expect(values).not.toHaveBeenCalled();
  });
});

it("captures every original run with its own before-state after restoration creates a branch", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.run("one");
  const selected = await readActionWorkspaceMaterialization(f.db, identity);
  await f.run("two");
  const restore = await stageActionWorkspaceRestoration(f.db, {
    id: "branch",
    identity,
    selection: selected,
  });
  await prepareActionWorkspaceBaseline(
    f.db,
    restore.request,
    async () => createTestDB() as unknown as DB,
  );
  await activateActionWorkspaceBaseline(f.db, restore.request);
  await f.run("three");
  const before = await state(f.db),
    captured = await captureActionWorkspaceArchives(f.db, identity, "archives");
  expect(captured.actions.payload.actions.map((action) => action.id)).toEqual([
    "root-one",
    "root-three",
  ]);
  expect(captured.actionArchive.payload.actions.map((action) => action.id)).toEqual([
    "root-one",
    "root-two",
    "root-three",
  ]);
  const runs = captured.runArchive.payload.effectSets;
  expect(runs.map((run) => run.id)).toEqual(["set-one", "set-two", "set-three"]);
  expect(
    runs.map((run) =>
      run.history.history.baseline.projection.tables
        .find((table) => table.name === "namespace")!
        .rows.map((row) => row.id[1]),
    ),
  ).toEqual([[], ["one"], ["one"]]);
  const prepared = await describeActionWorkspaceRecoveryBundle(f.db, identity, "bundle", {
    version: 1,
    entries: [],
  });
  expect(prepared.contents.runArchive.effectSets).toHaveLength(3);
  expect(prepared.contents.localSnapshot.selection.effectSetIds).toEqual(["set-one", "set-three"]);
  expect(prepared.bundle.checkpoint.byteLength).toBeGreaterThan(0);
  expect(await state(f.db)).toEqual(before);
});

it("starts a full context after reordered restoration and links subsequent edits to it", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  // Both orders must preserve the original before-state of every selected run.
  const noop = { work: async () => {} };
  await f.run("one", noop);
  await f.run("two", noop);
  const before = await readActionWorkspaceMaterialization(f.db, identity);
  const selection = { ...before, effectSets: [...before.effectSets].reverse() };
  const restore = await stageActionWorkspaceRestoration(f.db, {
    id: "reorder",
    identity,
    selection,
  });
  await prepareActionWorkspaceBaseline(
    f.db,
    restore.request,
    async () => createTestDB() as unknown as DB,
  );
  await activateActionWorkspaceBaseline(f.db, restore.request);
  await f.run("three");
  await f.run("four");
  const contexts = await f.db.values(
    sql`SELECT descriptor FROM action_workspace_run_context WHERE effect_set_id IN ('set-three','set-four') ORDER BY effect_set_id`,
  );
  expect(JSON.parse(String(contexts[1][0]))).toMatchObject({ version: 1, selection });
  expect(JSON.parse(String(contexts[0][0]))).toMatchObject({ version: 3, parent: "set-three" });
  const archive = await captureActionWorkspaceArchives(f.db, identity, "reordered");
  expect(archive.local.snapshot.selection.effectSetIds).toEqual([
    "set-two",
    "set-one",
    "set-three",
    "set-four",
  ]);
});

it("uses compact links for successive runs and verifies their expanded prefixes", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  for (const label of ["one", "two", "three", "four"]) await f.run(label);
  const contexts = (
    await f.db.values(
      sql`SELECT descriptor FROM action_workspace_run_context ORDER BY effect_set_id`,
    )
  ).map((row) => JSON.parse(String(row[0])));
  expect(contexts.map(({ version, parent }) => [version, parent])).toEqual([
    [3, "set-three"],
    [1, undefined],
    [3, "set-two"],
    [3, "set-one"],
  ]);
  expect(contexts[0]).not.toHaveProperty("selection");
  const archive = await captureActionWorkspaceArchives(f.db, identity, "linked");
  expect(
    archive.runArchive.payload.effectSets.map(
      (run) =>
        run.history.history.baseline.projection.tables.find((t) => t.name === "namespace")!.rows
          .length,
    ),
  ).toEqual([0, 1, 2, 3]);
  await corruptWithCanonicalTrigger(
    f.db,
    "action_workspace_run_context_update",
    sql`UPDATE action_workspace_run_context SET descriptor=json_set(descriptor,'$.parent','set-one') WHERE effect_set_id='set-four'`,
  );
  await expect(captureActionWorkspaceArchives(f.db, identity, "tampered")).rejects.toThrow(
    "run context content mismatch",
  );
});

it("refuses changed durable run context bytes before describing a complete recovery bundle", async () => {
  const f = await fixture();
  await enrollEmptyActionWorkspace(f.db, identity);
  await f.run("one");
  await corruptWithCanonicalTrigger(
    f.db,
    "action_workspace_run_context_update",
    sql`UPDATE action_workspace_run_context SET descriptor=json_set(descriptor,'$.sha256',${"0".repeat(64)})`,
  );
  const before = await state(f.db);
  await expect(
    describeActionWorkspaceRecoveryBundle(f.db, identity, "corrupt", { version: 1, entries: [] }),
  ).rejects.toThrow("run context content mismatch");
  expect(await state(f.db)).toEqual(before);
});

it.each([
  [
    "missing",
    "action_workspace_run_context_delete",
    sql`DELETE FROM action_workspace_run_context WHERE effect_set_id='set-two'`,
    "missing a complete run context",
  ],
  [
    "invalid digest",
    "action_workspace_run_context_update",
    sql`UPDATE action_workspace_run_context SET descriptor=json_set(descriptor,'$.sha256',${"0".repeat(64)}) WHERE effect_set_id='set-two'`,
    "run context content mismatch",
  ],
  [
    "blob storage",
    "action_workspace_run_context_update",
    sql`UPDATE action_workspace_run_context SET descriptor=CAST(descriptor AS BLOB) WHERE effect_set_id='set-two'`,
    "run context storage mismatch",
  ],
] as const)(
  "refuses %s on a later archive run without changing the source",
  async (_fault, trigger, change, message) => {
    const f = await fixture();
    await enrollEmptyActionWorkspace(f.db, identity);
    await f.run("one");
    await f.run("two");
    await corruptWithCanonicalTrigger(f.db, trigger, change);
    const before = await state(f.db);
    await expect(
      captureActionWorkspaceArchives(f.db, identity, "invalid-later-context"),
    ).rejects.toThrow(message);
    expect(await state(f.db)).toEqual(before);
  },
);

it("refuses an unreleased enrolled schema without changing its original ledger or authority", async () => {
  const f = await fixture(),
    legacy = migrations.find((migration) => migration.idx === 47)!;
  await withMigration(f.db, async () => [
    ...UNDO_ACTION_WORKSPACE_ENROLLMENT_SQL.map((sql) => ({ sql, args: [] })),
    { sql: "DELETE FROM __drizzle_migrations WHERE created_at>=?", args: [legacy.when] },
    ...legacy.statements.map((sql) => ({ sql, args: [] })),
    {
      sql: "INSERT INTO __drizzle_migrations(hash,created_at) VALUES(?,?)",
      args: [legacy.hash, legacy.when],
    },
  ]);
  const descriptor = {
    version: 1,
    ...identity,
    schemaId: legacy.id,
    rowEncodingVersion: 1,
    baselineSha256: "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
  };
  await f.db.run(
    sql`INSERT INTO action_workspace_enrollment VALUES(1,${JSON.stringify(descriptor)},47)`,
  );
  await withTx(f.db, async (tx) => {
    await tx.run(
      sql`INSERT INTO action_capture_scope VALUES(1,'legacy-root','legacy-root','legacy-set','device','epoch',47,'handler')`,
    );
    await tx.run(sql`INSERT INTO namespace VALUES('legacy','Legacy workspace',0)`);
    await tx.run(
      sql`INSERT INTO action(id,root_id,parent_id,kind,contract_ver,input,generated,hlc,device_id,epoch_id,schema_ver) VALUES('legacy-root','legacy-root',NULL,'legacy',1,'{}','{}','1','device','epoch',47)`,
    );
    await tx.run(sql`INSERT INTO action_effect_set VALUES('legacy-set','legacy-root','origin',0)`);
    await tx.run(
      sql`INSERT INTO action_execution VALUES('legacy-set','legacy-root',NULL,'legacy',1,0,'{}','{}')`,
    );
    await tx.run(
      sql`INSERT INTO action_effect VALUES('legacy-set','legacy-root','legacy-root',0,'namespace','I','{"id":["text","legacy"]}',NULL,'{"id":["text","legacy"],"name":["text","Legacy workspace"],"is_default":["integer","0"]}')`,
    );
    await tx.run(sql`UPDATE action_effect_set SET complete=1 WHERE id='legacy-set'`);
    await tx.run(sql`DELETE FROM action_capture_scope`);
  });
  const legacyRows = async () =>
    (
      await f.db.values(
        sql`SELECT CAST(seq AS TEXT),id,root_id,parent_id,kind,contract_ver,input,generated,hlc,device_id,epoch_id,schema_ver FROM action ORDER BY seq`,
      )
    ).map((row) => Array.from(row));
  const before = await legacyRows();
  await applyMigrations(f.db);
  await expect(readActionWorkspaceEnrollment(f.db)).rejects.toThrow("schema or storage mismatch");
  await refused(f.db.run(sql`UPDATE namespace SET name='Unstamped'`), "stamped capture");
  const authority = await f.db.values(sql`SELECT * FROM action_workspace_enrollment`);
  await expect(
    beginActionWorkspaceEpochTransition(f.db, {
      id: "unsupported-upgrade",
      source: identity,
      epochId: "new-epoch",
      batches: [],
    }),
  ).rejects.toThrow("Unsupported workspace source enrollment schema");
  expect(await legacyRows()).toEqual(before);
  expect(await f.db.values(sql`SELECT * FROM action_workspace_enrollment`)).toEqual(authority);
  expect(await f.db.values(sql`SELECT * FROM action_workspace_transition`)).toEqual([]);
});

it("runs requested populated inventory repair once without stamping it or normalizing historical timestamps", async () => {
  const f = await fixture();
  await f.db.run(sql`INSERT INTO namespace(id,name) VALUES('n','Main')`);
  await f.db.run(sql`INSERT INTO layer(id,namespace_id,name) VALUES('l','n','Base')`);
  await f.db.run(sql`INSERT INTO partition(id,namespace_id,name) VALUES('p','n','Inbox')`);
  await f.db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('i','n','Box')`);
  for (const [id, content, slot] of [
    ["a", "word ".repeat(40), 0],
    ["b", "Below", INVENTORY_COLUMNS],
    ["c", "Glued", 1],
    ["d", "Partner", null],
    ["half", "Half placed", null],
  ] as const)
    await f.db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,inventory_id,inventory_slot,created_at,updated_at) VALUES(${id},'p','l',${content},${slot === null ? null : "i"},${slot},1600000000,1600000000)`,
    );
  await f.db.run(sql`INSERT INTO glue VALUES('g')`);
  await f.db.run(sql`INSERT INTO glue_rel VALUES('g','c'),('g','d')`);
  await corruptWithCanonicalTrigger(
    f.db,
    "card_inventory_pair_update",
    sql`UPDATE card SET inventory_id='i',created_at=9007199254740993,updated_at=9007199254740993 WHERE id='half'`,
  );
  await f.db.run(sql`UPDATE card SET created_at=0,updated_at=-1 WHERE id='d'`);
  const timestamps = async () =>
    (
      await f.db.values(
        sql`SELECT id,CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card ORDER BY id`,
      )
    ).map((row) => Array.from(row));
  const before = await timestamps(),
    staged = await stageActionWorkspaceInitialization(f.db, {
      id: "repair-populated",
      identity,
      repair: "inventories",
    });
  await repairActionWorkspaceInitialization(f.db, staged.request);
  expect(await findInventoryConflicts({ db: f.db })).toEqual({
    overlapping: [],
    glued: [],
    halfPlaced: [],
  });
  expect(await timestamps()).toEqual(before);
  expect(await f.db.values(sql`SELECT 1 FROM action`)).toHaveLength(0);
  await prepareActionWorkspaceBaseline(
    f.db,
    staged.request,
    async () => createTestDB() as unknown as DB,
  );
  await activateActionWorkspaceBaseline(f.db, staged.request);
  const after = await state(f.db);
  expect((await repairActionWorkspaceInitialization(f.db, staged.request)).changed).toBe(false);
  expect(await state(f.db)).toEqual(after);
});

it("bounds admission queries and rechecks authority after enrollment on the same database", async () => {
  const f = await fixture();
  await withTx(f.db, async (tx) => {
    const values = vi.spyOn(tx, "values").mockClear();
    const work = vi.fn(async () => "allowed");
    expect(await withActionService(tx, work)).toBe("allowed");
    expect(values).toHaveBeenCalledTimes(4);
    expect(work).toHaveBeenCalledTimes(1);
  });
  await enrollEmptyActionWorkspace(f.db, identity);
  await withTx(f.db, async (tx) => {
    const values = vi.spyOn(tx, "values").mockClear();
    const work = vi.fn(async () => "must not run");
    await expect(withActionService(tx, work)).rejects.toMatchObject({
      code: "action-scope-required",
    });
    expect(values).toHaveBeenCalledTimes(3);
    expect(work).not.toHaveBeenCalled();
  });
});
