import { migrations } from "../../../../core/src/generated/migrations.js";
import { afterEach, beforeEach, expect, expectTypeOf, it, vi } from "vitest";
import { prepareSharedImportInput } from "@kozane/core";
import * as publicActions from "@kozane/core/actions";
import { sql } from "drizzle-orm";
import { createTestDB } from "../../test-utils/db.js";
import {
  captureApplicationRows,
  createCapturedWorkspace,
  openCapturedWorkspace,
  type CaptureAssetPublisher,
} from "../../test-utils/captured-workspace.js";
import { withTx, type DB, type Tx } from "../../../../core/src/database.js";
import * as schema from "../../../../core/src/schema.js";
import { createServiceContext } from "../../../../core/src/services/context.js";
import {
  createActionBindings,
  type ActionBindingMap,
} from "../../../../core/src/actions/bindings.js";
import { runActionGroup, type ActionFrameAccess } from "../../../../core/src/actions/execution.js";
import { composeActionsV3 } from "../../../../core/src/actions/composition-v3.js";
import { composeActions, replayComposition } from "../../../../core/src/actions/composition.js";
import { composeActionsV2 } from "../../../../core/src/actions/composition-v2.js";
import { actionContractsV1 } from "../../../../core/src/actions/contracts.js";
import { actionContractsV2 } from "../../../../core/src/actions/contracts-v2.js";
import {
  actionContractsV3,
  type ActionInputsV3,
  type SyncableActionKindV3,
} from "../../../../core/src/actions/contracts-v3.js";
import { createActionRegistryCatalog } from "../../../../core/src/actions/registry.js";
import {
  createActionRegistryV3,
  type ActionHandlersV3,
} from "../../../../core/src/actions/registry-v3.js";
import {
  createServiceActionRegistryV1,
  createServiceActionRegistryV2,
  createServiceActionRegistryV3,
  type LocalRecoveryHandlersV3,
} from "../../../../core/src/actions/service-registry.js";
import type { SharedImportCell } from "../../../../core/src/actions/import-shared.js";
import { sharedRecoveryPlan } from "../../../../core/src/actions/shared-recovery.js";
import { withActionReplayTransaction } from "../../../../core/src/actions/replay.js";
import { ActionScopeRequiredError } from "../../../../core/src/actions/allocations.js";
import {
  buildAssetManifest,
  parseAssetManifest,
  selectAssetManifest,
  verifyAssetManifest,
  type AssetManifest,
} from "../../../../core/src/actions/asset-manifest.js";
import {
  reserveAssetManifest,
  reserveAssetManifestInTx,
  confirmVerifiedAssetManifestInTx,
  releaseAssetManifestInTx,
  inspectAssetManifest,
  retainedImageNames,
} from "./asset-manifest.js";
import type { DB as HostDB, Tx as HostTx } from "../database.js";

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
});
afterEach(() => vi.unstubAllGlobals());

const value = createServiceContext();
async function fixture(
  assets: {
    content?: string;
    catalog?: AssetManifest;
    publish?: CaptureAssetPublisher;
    readAsset?: (name: string) => Promise<Uint8Array>;
  } = {},
) {
  const db = (await createTestDB()) as unknown as DB;
  await db.insert(schema.namespaceTable).values({ id: "n", name: "Main", isDefault: true });
  await db.insert(schema.scopeTable).values({ id: "s", name: "Scope" });
  await db
    .insert(schema.partitionTable)
    .values({ id: "p", namespaceId: "n", name: "Inbox", isDefault: true });
  await db
    .insert(schema.layerTable)
    .values({ id: "l", namespaceId: "n", name: "Base", isDefault: true });
  await db.insert(schema.cardTable).values({
    id: "card",
    partitionId: "p",
    layerId: "l",
    content: assets.content ?? "Before",
    createdAt: new Date(100000),
    updatedAt: new Date(100000),
  });
  await db
    .insert(schema.taskspaceLocalTable)
    .values({ taskspaceId: "absent", path: "local/keep", lastSeenAt: new Date(200000) });
  const tables: Record<string, Record<string, SharedImportCell>[]> = {};
  for (const table of sharedRecoveryPlan.loadOrder) {
    const columns = sql.join(
      table.columns.map((column) => sql.identifier(column)),
      sql`, `,
    );
    const rows = await db.values(sql`SELECT ${columns} FROM main.${sql.identifier(table.name)}`);
    tables[table.name] = rows.map((row) =>
      Object.fromEntries(
        table.columns.map((column, index) => [column, row[index] as SharedImportCell]),
      ),
    );
  }
  tables.card[0].content = "Imported";
  delete tables.card[0].created_at;
  delete tables.card[0].updated_at;
  const input: ActionInputsV3["system.import"] = { args: {}, body: { tables } };
  const recover = vi.fn(async () => {});
  const recovery = {
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  } satisfies LocalRecoveryHandlersV3;
  const registry = createServiceActionRegistryV3(recovery);
  const v2 = createServiceActionRegistryV2(recovery);
  const v1 = createServiceActionRegistryV1(recovery);
  const capture = await createCapturedWorkspace(db, assets.catalog, assets.publish, {
    readAsset: assets.readAsset,
  });
  let runId = 0,
    nextId = 0;
  const allocateId = vi.fn(() => `allocated-${++nextId}`);
  const now = vi.fn(() => 123);
  const bindings = (generated?: ActionBindingMap) =>
    generated === undefined
      ? createActionBindings({ mode: "record", allocateId, now })
      : createActionBindings({ mode: "replay", bindings: generated });
  const complete = vi.fn();
  const enter = vi.fn();
  const hooks = (catalog?: AssetManifest) => {
    const persistence = capture.hooks(`run-${++runId}`, catalog);
    return {
      ...persistence,
      enter: async (...args: Parameters<typeof persistence.enter>) => {
        enter(args[1]);
        await persistence.enter(...args);
      },
      complete: async (...args: Parameters<typeof persistence.complete>) => {
        complete(args[1]);
        await persistence.complete(...args);
      },
    };
  };
  const options = (
    kind = "system.import",
    request: unknown = input,
    generated?: ActionBindingMap,
    catalog?: AssetManifest,
  ) => ({
    db,
    registry,
    schemaVersion: 39,
    invocation: { id: "root", kind, contractVersion: 3, input: request },
    bindings: bindings(generated),
    createContext: (actions: ActionFrameAccess, db: Tx) => ({ value, db, actions }),
    ...hooks(catalog),
  });
  const composition = () => ({
    db,
    registry,
    schemaVersion: 39,
    id: "composition",
    value,
    readers: {},
    bindings: bindings(),
    ...hooks(),
  });
  const run = (
    kind = "system.import",
    request: unknown = input,
    generated?: ActionBindingMap,
    catalog?: AssetManifest,
  ) => runActionGroup(options(kind, request, generated, catalog));
  const cards = () =>
    db
      .select({
        id: sql<string>`id`,
        content: sql<string>`content`,
        created: sql<number>`created_at`,
        updated: sql<number>`updated_at`,
      })
      .from(sql`card`)
      .orderBy(sql`id`);
  const local = () => db.select().from(schema.taskspaceLocalTable);
  return {
    db,
    registry,
    v1,
    v2,
    recovery,
    recover,
    capture,
    input,
    tables,
    options,
    composition,
    compositionPersistence: hooks,
    run,
    bindings,
    cards,
    local,
    complete,
    enter,
    now,
    allocateId,
  };
}

const imageName = (n: number) =>
  `.kozane/assets/images/00000000-0000-4000-8000-${String(n).padStart(12, "0")}.png`;
const imageRef = (n: number) => `kozane-image:/api/images/${imageName(n).split("/").pop()}`;
async function imageFixture(incoming: number[], afterPublish?: CaptureAssetPublisher) {
  const storage = new Map(
    [1, 2, 3].map((n) => [imageName(n), new TextEncoder().encode(`Image ${n}`)]),
  );
  const read = vi.fn(async (name: string) => {
    const bytes = storage.get(name);
    if (!bytes) throw new Error("Missing image bytes");
    return bytes;
  });
  const catalog = await buildAssetManifest([...storage.keys()], read);
  const staging = { kind: "pending-work" as const, id: "incoming-import" };
  const publish: CaptureAssetPublisher = async (handle, publication) => {
    const tx = handle as unknown as HostTx;
    const owner = {
      kind: publication.kind,
      id: publication.kind === "baseline" ? "import-baseline" : publication.id,
    };
    const reserved = await reserveAssetManifestInTx(tx, owner, publication.manifest);
    await verifyAssetManifest(
      publication.manifest,
      publication.manifest.entries.map(({ name }) => name),
      read,
    );
    await confirmVerifiedAssetManifestInTx(tx, owner, reserved.record.manifest);
    if (publication.kind === "effect-set")
      await releaseAssetManifestInTx(tx, staging, "Published import");
    await afterPublish?.(handle, publication);
  };
  const f = await fixture({ content: imageRef(1), catalog, publish, readAsset: read });
  await reserveAssetManifest(
    f.db as unknown as HostDB,
    staging,
    selectAssetManifest(catalog, incoming.map(imageName)),
  );
  const state = async () => ({
    rows: await captureApplicationRows(f.db),
    local: await f.local(),
    owners: await f.db
      .select()
      .from(schema.localAssetManifestTable)
      .orderBy(schema.localAssetManifestTable.ownerKind, schema.localAssetManifestTable.ownerId),
    runs: await f.capture.runs(),
    selection: await f.capture.selection(),
    marker: await f.capture.marker(),
  });
  return { ...f, staging, catalog, storage, read, state };
}

it("retains replaced and intermediate import images after live rows disappear and verifies bytes before restoration", async () => {
  const f = await imageFixture([2, 3]);
  f.tables.card[0].content = imageRef(2);
  const first = prepareSharedImportInput(f.tables);
  f.tables.card[0].content = imageRef(3);
  const second = prepareSharedImportInput(f.tables);
  await composeActionsV3({
    ...f.composition(),
    operation: async (access) => {
      await access.dispatch(["first"], "system.import", first);
      await access.dispatch(["second"], "system.import", second);
    },
  });
  const [run] = await f.capture.runs();
  expect(parseAssetManifest(JSON.parse(run.assets!)).entries.map(({ name }) => name)).toEqual(
    [1, 2, 3].map(imageName),
  );
  expect((await inspectAssetManifest(f.db as unknown as HostDB, f.staging)).record.state).toBe(
    "released",
  );
  const owner = await inspectAssetManifest(f.db as unknown as HostDB, {
    kind: "effect-set",
    id: "run-1",
  });
  expect(owner.record.state).toBe("retained");
  expect(owner.manifest).toEqual(f.catalog);
  const empty = {
    args: {},
    body: { tables: Object.fromEntries(Object.keys(f.tables).map((name) => [name, []])) },
  };
  await f.run("system.import", empty);
  expect(await f.cards()).toEqual([]);
  const protectedNames = await withTx(f.db, (tx) => retainedImageNames(tx as unknown as HostTx));
  expect([...protectedNames].sort()).toEqual([1, 2, 3].map((n) => imageName(n).split("/").pop()));
  const reopened = await openCapturedWorkspace(f.db);
  const before = await f.state();
  const original = f.storage.get(imageName(3))!;
  f.storage.set(imageName(3), new TextEncoder().encode("Changed bytes"));
  const database = async () => (await createTestDB()) as unknown as DB;
  await expect(reopened.restore(database, ["run-1"], f.read)).rejects.toThrow(
    "Asset bytes do not match",
  );
  const pending = await f.state();
  expect({ ...pending, owners: before.owners }).toEqual(before);
  expect(
    pending.owners.filter((row) =>
      before.owners.some(
        (original) => original.ownerKind === row.ownerKind && original.ownerId === row.ownerId,
      ),
    ),
  ).toEqual(before.owners);
  f.storage.set(imageName(3), original);
  const clocks = f.now.mock.calls.length;
  await reopened.restore(database, ["run-1"], f.read);
  expect((await f.cards())[0].content).toBe(imageRef(3));
  expect(f.now).toHaveBeenCalledTimes(clocks);
  expect(
    await inspectAssetManifest(f.db as unknown as HostDB, { kind: "effect-set", id: "run-1" }),
  ).toEqual(owner);
  await reopened.verify();
});

it.each(["missing manifest", "verification", "publication", "commit"] as const)(
  "preserves image staging, local rows and durable history after import %s failure",
  async (phase) => {
    let fail = true;
    const f = await imageFixture([2], async (_tx, publication) => {
      if (phase === "publication" && fail && publication.kind === "effect-set")
        throw new Error("Import publication failed");
    });
    f.tables.card[0].content = imageRef(2);
    const input = prepareSharedImportInput(f.tables);
    if (phase === "commit") {
      await f.db.run(sql`CREATE TABLE import_deferred_parent(id TEXT PRIMARY KEY)`);
      await f.db.run(
        sql`CREATE TABLE import_deferred_child(id TEXT REFERENCES import_deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
      await f.db.run(
        sql`CREATE TRIGGER reject_import_publication AFTER UPDATE ON local_asset_manifest WHEN NEW.owner_id='incoming-import' AND NEW.state='released' BEGIN INSERT INTO import_deferred_child VALUES('missing'); END`,
      );
    }
    const before = await f.state();
    const original = f.storage.get(imageName(2))!;
    if (phase === "verification")
      f.storage.set(imageName(2), new TextEncoder().encode("Changed bytes"));
    await expect(
      f.run(
        "system.import",
        input,
        undefined,
        phase === "missing manifest" ? selectAssetManifest(f.catalog, [imageName(1)]) : undefined,
      ),
    ).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    expect((await inspectAssetManifest(f.db as unknown as HostDB, f.staging)).record.state).toBe(
      "pending",
    );
    fail = false;
    f.storage.set(imageName(2), original);
    if (phase === "commit") {
      await f.db.run(sql`DROP TRIGGER reject_import_publication`);
      await f.db.run(sql`DROP TABLE import_deferred_child`);
      await f.db.run(sql`DROP TABLE import_deferred_parent`);
    }
    await f.run("system.import", input);
    expect((await f.cards())[0].content).toBe(imageRef(2));
    expect((await inspectAssetManifest(f.db as unknown as HostDB, f.staging)).record.state).toBe(
      "released",
    );
    expect(await f.capture.runs()).toHaveLength(1);
    await f.capture.verify();
  },
);

it("pins shared import to version 3 and preserves earlier declarations and schema compatibility", async () => {
  const f = await fixture();
  expect(Object.hasOwn(actionContractsV1, "system.import")).toBe(false);
  expect(Object.hasOwn(actionContractsV2, "system.import")).toBe(false);
  expect(actionContractsV3["system.import"]).toBe("syncable");
  expect(actionContractsV3["taskspaces.create"]).toBe("syncable");
  expect(actionContractsV3["taskspaces.createFile"]).toBe("local-only");
  expectTypeOf<
    Extract<SyncableActionKindV3, "system.import" | "taskspaces.createFile">
  >().toEqualTypeOf<"system.import">();
  const catalog = createActionRegistryCatalog([f.v1, f.v2, f.registry]);
  for (let schemaVersion = 20; schemaVersion <= migrations.at(-1)!.idx; schemaVersion++)
    expect(catalog.select(3, schemaVersion)).toBe(f.registry);
  expect(() => catalog.select(3, 19)).toThrow();
  expect(() => catalog.select(3, migrations.at(-1)!.idx + 1)).toThrow();
  for (const old of [f.v1, f.v2])
    await expect(
      runActionGroup({
        ...f.options(),
        registry: old,
        invocation: { ...f.options().invocation, contractVersion: old.contractVersion },
      }),
    ).rejects.toThrow("Unknown action kind");
  await expect(runActionGroup({ ...f.options(), schemaVersion: 19 })).rejects.toMatchObject({
    code: "action-contract-required",
  });
  await expect(
    runActionGroup({
      ...f.options(),
      invocation: { ...f.options().invocation, contractVersion: 2 },
    }),
  ).rejects.toMatchObject({ code: "action-contract-required" });
  expect(f.enter).not.toHaveBeenCalled();
  expect(f.recover).not.toHaveBeenCalled();
  expect(await f.capture.runs()).toEqual([]);
});

it("records and replays a registered import with original input and retained local metadata", async () => {
  const f = await fixture();
  const local = await f.local();
  const recorded = await f.run();
  expect(recorded.invocation).toMatchObject({
    kind: "system.import",
    contractVersion: 3,
    input: f.input,
  });
  expect(recorded.executions).toHaveLength(1);
  expect(await f.cards()).toEqual([
    { id: "card", content: "Imported", created: 123, updated: 123 },
  ]);
  const destination = await fixture();
  const replayed = await destination.run("system.import", f.input, recorded.generated);
  expect(replayed.invocation).toEqual(recorded.invocation);
  expect(replayed.generated).toEqual(recorded.generated);
  expect(f.now).toHaveBeenCalledOnce();
  expect(f.allocateId).not.toHaveBeenCalled();
  expect(await f.local()).toEqual(local);
  expect(await destination.local()).toEqual(local);
  expect(destination.now).not.toHaveBeenCalled();
  await destination.capture.verify();
});

it("executes a public prepared import without exposing local or unused source fields", async () => {
  const f = await fixture();
  f.tables.taskspace_local = [
    { taskspace_id: "absent", path: "/private/remote", path_kind: "absolute", last_seen_at: 1 },
  ];
  f.tables.card[0].private_note = "host-only";
  const local = await f.local();
  const input = prepareSharedImportInput(f.tables);
  f.tables.card[0].content = "Changed after preparation";
  const group = await f.run("system.import", input);
  expect(group.invocation.input).toEqual(input);
  expect(JSON.stringify(group.invocation.input)).not.toMatch(
    /private_note|host-only|\/private\/remote/,
  );
  expect((await f.cards())[0]).toMatchObject({ content: "Imported", created: 123, updated: 123 });
  expect(await f.local()).toEqual(local);
  expect(f.now).toHaveBeenCalledOnce();
  await f.capture.verify();
});

it.each([1, 2])("refuses serialized imports inside a version %s composition", async (version) => {
  const f = await fixture();
  const registry = version === 1 ? f.v1 : f.v2;
  const options = f.options("system.compose", {
    args: {},
    body: { children: [{ id: "import", path: ["import"], kind: "system.import", input: f.input }] },
  });
  await expect(
    runActionGroup({
      ...options,
      registry,
      invocation: { ...options.invocation, contractVersion: version },
    }),
  ).rejects.toThrow("Invalid recorded composition child");
  expect(f.now).not.toHaveBeenCalled();
  expect(f.allocateId).not.toHaveBeenCalled();
  expect(await f.capture.runs()).toEqual([]);
});

it("records import, edits and explicit repair as version 3 composition children and replays without the callback", async () => {
  const f = await fixture();
  const operation = vi.fn(
    async (access: Parameters<Parameters<typeof composeActionsV3>[0]["operation"]>[0]) => {
      await access.dispatch(["import"], "system.import", f.input);
      await access.dispatch(["edit"], "cards.update", {
        args: { namespaceId: "n", cardId: "card" },
        body: { content: "After" },
      });
      await access.dispatch(["taskspace"], "taskspaces.create", {
        args: { namespaceId: "n" },
        body: { name: "Imported workspace", scopeId: "s" },
      });
      await access.dispatch(["repair"], "system.repair", {
        args: {},
        body: { target: "inventories" },
      });
    },
  );
  const recorded = await composeActionsV3({ ...f.composition(), operation });
  expect(recorded.executions.map(({ kind, contractVersion }) => [kind, contractVersion])).toEqual([
    ["system.compose", 3],
    ["system.import", 3],
    ["cards.update", 3],
    ["taskspaces.create", 3],
    ["system.repair", 3],
  ]);
  const rows = await captureApplicationRows(f.db);
  const destination = await fixture();
  await withActionReplayTransaction(destination.db, async (session) => {
    await replayComposition({
      session,
      registry: f.registry,
      schemaVersion: 39,
      invocation: recorded.invocation,
      generated: recorded.generated,
      value,
      ...destination.compositionPersistence(),
    });
  });
  expect(operation).toHaveBeenCalledOnce();
  expect(await captureApplicationRows(destination.db)).toEqual(rows);
  expect((await destination.cards())[0].content).toBe("After");
  await destination.capture.verify();
});

it("interprets nested version 3 compositions containing imports", async () => {
  const f = await fixture();
  const input: ActionInputsV3["system.compose"] = {
    args: {},
    body: {
      children: [{ id: "allocated-2", path: ["import"], kind: "system.import", input: f.input }],
    },
  };
  const recorded = await composeActionsV3({
    ...f.composition(),
    operation: async (access) => access.dispatch(["nested"], "system.compose", input),
  });
  expect(recorded.executions.map(({ kind }) => kind)).toEqual([
    "system.compose",
    "system.compose",
    "system.import",
  ]);
  expect(recorded.executions.every(({ contractVersion }) => contractVersion === 3)).toBe(true);
  const destination = await fixture();
  await replayComposition({
    db: destination.db,
    registry: f.registry,
    schemaVersion: 39,
    invocation: recorded.invocation,
    generated: recorded.generated,
    value,
    ...destination.compositionPersistence(),
  });
  expect(f.allocateId).toHaveBeenCalledTimes(2);
  expect(f.now).toHaveBeenCalledOnce();
  await destination.capture.verify();
});

it("rolls back an imported replacement when a later child error is caught", async () => {
  const f = await fixture();
  const before = await captureApplicationRows(f.db);
  const local = await f.local();
  await expect(
    composeActionsV3({
      ...f.composition(),
      operation: async (access) => {
        await access.dispatch(["import"], "system.import", f.input);
        try {
          await access.dispatch(["edit"], "cards.update", {
            args: { namespaceId: "n", cardId: "missing" },
            body: { content: "After" },
          });
        } catch {}
      },
    }),
  ).rejects.toThrow();
  expect(await captureApplicationRows(f.db)).toEqual(before);
  expect(await f.local()).toEqual(local);
  expect(await f.capture.runs()).toEqual([]);
  await f.run();
  await f.capture.verify();
});

type MutableInput = {
  args: Record<string, never>;
  body: { tables: Record<string, Record<string, SharedImportCell>[]>; extra?: number };
};
const invalid = [
  [
    "routing",
    (input: MutableInput) => {
      Object.assign(input.args, { namespaceId: "n" });
    },
  ],
  [
    "extra body",
    (input: MutableInput) => {
      input.body.extra = 1;
    },
  ],
  [
    "missing map",
    (input: MutableInput) => {
      Reflect.deleteProperty(input.body, "tables");
    },
  ],
  [
    "local rows",
    (input: MutableInput) => {
      input.body.tables.taskspace_local = [];
    },
  ],
  [
    "missing table",
    (input: MutableInput) => {
      delete input.body.tables.card;
    },
  ],
  [
    "null timestamp",
    (input: MutableInput) => {
      input.body.tables.card[0].created_at = null;
    },
  ],
  [
    "boolean timestamp",
    (input: MutableInput) => {
      input.body.tables.card[0].created_at = true;
    },
  ],
  [
    "string timestamp",
    (input: MutableInput) => {
      input.body.tables.card[0].created_at = "123";
    },
  ],
  [
    "fractional timestamp",
    (input: MutableInput) => {
      input.body.tables.card[0].created_at = 1.5;
    },
  ],
] as const;
it.each(invalid)(
  "refuses %s envelopes without clocks or committed history and permits corrected retry",
  async (_label, change) => {
    const f = await fixture();
    const input = structuredClone(f.input) as MutableInput;
    change(input);
    const before = await captureApplicationRows(f.db);
    await expect(f.run("system.import", input)).rejects.toThrow();
    expect(await captureApplicationRows(f.db)).toEqual(before);
    expect(await f.capture.runs()).toEqual([]);
    expect(f.now).not.toHaveBeenCalled();
    expect(f.complete).not.toHaveBeenCalled();
    await f.run();
    expect((await f.cards())[0].content).toBe("Imported");
  },
);

it("requires exactly the existing five local recovery handlers and owns its import implementation", async () => {
  const f = await fixture();
  const missing = { ...f.recovery };
  Reflect.deleteProperty(missing, "taskspaces.saveFile");
  expect(() => createServiceActionRegistryV3(missing)).toThrow("Missing action handler");
  expect(() =>
    createServiceActionRegistryV3({
      ...f.recovery,
      "system.import": { recover: f.recover },
    } as unknown as LocalRecoveryHandlersV3),
  ).toThrow("Unexpected local recovery handler");
  expect(f.recover).not.toHaveBeenCalled();
});

it.each(["missing", "recovery"] as const)(
  "requires a syncable import handler in a generic version 3 registry (%s)",
  (fault) => {
    const handler = vi.fn(async () => {});
    const handlers = Object.fromEntries(
      Object.entries(actionContractsV3).map(([kind, eligibility]) => [
        kind,
        eligibility === "syncable" ? { replay: handler } : { recover: handler },
      ]),
    ) as unknown as ActionHandlersV3<unknown>;
    if (fault === "missing") Reflect.deleteProperty(handlers, "system.import");
    else Reflect.set(handlers, "system.import", { recover: handler });
    expect(() => createActionRegistryV3(handlers)).toThrow("Missing action handler: system.import");
    expect(handler).not.toHaveBeenCalled();
  },
);

it.each(["record", "replay"] as const)(
  "requires an owning live scope for direct %s registry import",
  async (mode) => {
    const f = await fixture();
    const before = await captureApplicationRows(f.db);
    await expect(
      withTx(f.db, (db) =>
        f.registry[mode === "record" ? "execute" : "replay"]("system.import", f.input, {
          context: { db, value, actions: undefined as never },
          bindings: f.bindings(mode === "replay" ? {} : undefined),
        }),
      ),
    ).rejects.toBeInstanceOf(ActionScopeRequiredError);
    expect(await captureApplicationRows(f.db)).toEqual(before);
  },
);

it("refuses older recording wrappers and local-only composition children", async () => {
  const f = await fixture();
  const operation = vi.fn(async () => {});
  const options = { ...f.composition(), operation };
  await expect(composeActions(options)).rejects.toThrow("contract 1");
  await expect(composeActionsV2(options)).rejects.toThrow("contract 2");
  Reflect.set(options, "registry", f.v2);
  await expect(composeActionsV3(options)).rejects.toThrow("contract 3");
  await expect(
    f.run("system.compose", {
      args: {},
      body: {
        children: [
          {
            id: "file",
            path: ["file"],
            kind: "taskspaces.createFile",
            input: { args: { namespaceId: "n", taskspaceId: "t" }, body: { path: "x.md" } },
          },
        ],
      },
    }),
  ).rejects.toThrow("local-only");
  expect(operation).not.toHaveBeenCalled();
  expect(f.recover).not.toHaveBeenCalled();
  expect(await f.capture.runs()).toEqual([]);
});

async function publicFixture() {
  const f = await fixture();
  const registry = publicActions.createServiceActionRegistryV3(f.recovery);
  const db = f.db as unknown as HostDB;
  let childId = 0;
  const now = vi.fn(() => 123);
  const bindings = () =>
    publicActions.createActionBindings({
      mode: "record",
      allocateId: () => `public-child-${++childId}`,
      now,
    });
  // The test-only capture fixture brands the same runtime transaction through its source entry.
  const persistence = (id: string) => {
    const hooks = f.capture.hooks(id);
    return {
      enter: (tx: HostTx, execution: Omit<publicActions.ActionExecutionRecord, "generated">) =>
        hooks.enter(tx as unknown as Tx, execution),
      leave: (tx: HostTx, id: string, parentId: string | null) =>
        hooks.leave(tx as unknown as Tx, id, parentId),
      complete: (tx: HostTx, group: publicActions.ActionGroupResult) =>
        hooks.complete(tx as unknown as Tx, group),
    };
  };
  const context = (actions: publicActions.ActionFrameAccess, db: HostTx) => ({
    actions,
    db,
    value,
  });
  return { ...f, db, registry, bindings, persistence, context, publicNow: now };
}

it("executes a prepared import through the public actions entry with the same core ownership", async () => {
  const f = await publicFixture();
  expect(publicActions.runActionGroup).toBe(runActionGroup);
  expect(publicActions.createActionBindings).toBe(createActionBindings);
  expect(publicActions.ActionScopeRequiredError).toBe(ActionScopeRequiredError);
  const input = prepareSharedImportInput(f.tables);
  const result = await publicActions.runActionGroup({
    db: f.db,
    registry: f.registry,
    schemaVersion: 39,
    invocation: {
      id: "public-root",
      kind: "system.import",
      contractVersion: publicActions.ACTION_CONTRACT_VERSION_V3,
      input,
    },
    bindings: f.bindings(),
    createContext: f.context,
    ...f.persistence("public-import"),
  });
  expect(result.invocation.input).toEqual(input);
  expect(result.executions).toHaveLength(1);
  expect((await f.cards())[0]).toMatchObject({ content: "Imported", created: 123, updated: 123 });
  expect(f.publicNow).toHaveBeenCalledOnce();
  await f.capture.verify();
});

it("records and replays public version 3 compositions through the same persistent capture", async () => {
  const f = await publicFixture();
  const input = prepareSharedImportInput(f.tables);
  const options: publicActions.CompositionOptionsV3<typeof value, {}> = {
    db: f.db,
    registry: f.registry,
    schemaVersion: 39,
    id: "public-composition",
    value,
    readers: {},
    bindings: f.bindings(),
    ...f.persistence("public-composition"),
    operation: async (access: publicActions.CompositionAccessV3<{}>) => {
      await access.dispatch(["import"], "system.import", input);
      await access.dispatch(["repair"], "system.repair", {
        args: {},
        body: { target: "inventories" },
      });
    },
  };
  const recorded = await publicActions.composeActionsV3(options);
  expect(recorded.executions.map(({ kind }) => kind)).toEqual([
    "system.compose",
    "system.import",
    "system.repair",
  ]);
  const clocks = f.publicNow.mock.calls.length;
  const destination = await publicFixture();
  await publicActions.withActionReplayTransaction(destination.db, async (session) => {
    await session.replay({
      registry: f.registry,
      schemaVersion: 39,
      invocation: recorded.invocation,
      bindings: publicActions.createActionBindings({
        mode: "replay",
        bindings: recorded.generated,
      }),
      createContext: destination.context,
      ...destination.persistence("public-replay"),
    });
  });
  expect(f.publicNow).toHaveBeenCalledTimes(clocks);
  expect(await f.capture.runs()).toHaveLength(1);
  expect(await destination.capture.runs()).toHaveLength(1);
  expect(destination.publicNow).not.toHaveBeenCalled();
  await destination.capture.verify();
});

it("rolls back public action publication failures and accepts a fresh provider on retry", async () => {
  const f = await publicFixture();
  const before = await captureApplicationRows(f.db as unknown as DB);
  const failure = new publicActions.ActionExecutionError("Public publication refused");
  const run = (reject: boolean) => {
    const hooks = f.persistence("public-retry");
    return publicActions.runActionGroup({
      db: f.db,
      registry: f.registry,
      schemaVersion: 39,
      invocation: {
        id: "public-root",
        kind: "system.import",
        contractVersion: 3,
        input: prepareSharedImportInput(f.tables),
      },
      bindings: f.bindings(),
      createContext: f.context,
      ...hooks,
      complete: async (tx, group) => {
        await hooks.complete(tx, group);
        if (reject) throw failure;
      },
    });
  };
  await expect(run(true)).rejects.toBe(failure);
  expect(await captureApplicationRows(f.db as unknown as DB)).toEqual(before);
  expect(await f.capture.runs()).toEqual([]);
  await run(false);
  expect(await f.capture.runs()).toHaveLength(1);
  await f.capture.verify();
});
