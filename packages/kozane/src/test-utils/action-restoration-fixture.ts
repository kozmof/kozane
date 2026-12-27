import { migrations } from "../../../core/src/generated/migrations.js";
/** Portable populated restoration fixtures shared by the required adapter suites. */
import { vi } from "vitest";
import { eq, sql } from "drizzle-orm";
// Keep the adapter gate's fixture substitution explicit for Node WASM and browsers.
import { createTestDB } from "../test-utils/db.js";
import { captureApplicationRows, createCapturedWorkspace } from "./captured-workspace.js";
import { type DB } from "../../../core/src/database.js";
import { captureRowSql } from "../../../core/src/actions/sql-codec.js";
import { buildAssetManifest } from "../../../core/src/actions/asset-manifest.js";
import * as tables from "../../../core/src/schema.js";
import { runActionGroup } from "../../../core/src/actions/execution.js";
import { createActionBindings } from "../../../core/src/actions/bindings.js";
import {
  createServiceActionRegistry,
  type LocalRecoveryHandlers,
} from "../../../core/src/actions/service-registry.js";
import { createServiceContext } from "../../../core/src/services/context.js";

export const createDatabase = async () => (await createTestDB()) as unknown as DB;
export const emptyMarker = [
  { mode: "record", runId: null, actionId: null, executionOrd: null, nextEffectOrd: 0 },
];
export const imageName = ".kozane/assets/images/00000000-0000-4000-8000-000000000001.svg";
export const imageBytes = new TextEncoder().encode("<svg>restore</svg>");
export async function fixture(image = false) {
  const db = await createDatabase();
  await db.insert(tables.namespaceTable).values({ id: "n", name: "Namespace", isDefault: true });
  await db
    .insert(tables.partitionTable)
    .values({ id: "p", namespaceId: "n", name: "Inbox", isDefault: true });
  await db
    .insert(tables.layerTable)
    .values({ id: "l", namespaceId: "n", name: "Base", isDefault: true });
  await db.insert(tables.scopeTable).values({ id: "s", name: "Scope" });
  await db.insert(tables.inventoryTable).values({ id: "i", namespaceId: "n", name: "Box" });
  await db.insert(tables.taskspaceTable).values({
    id: "t",
    namespaceId: "n",
    scopeId: "s",
    name: "Taskspace",
    createdAt: new Date(1000),
    updatedAt: new Date(2000),
  });
  await db.insert(tables.taskspaceLocalTable).values([
    { taskspaceId: "t", path: "local/original", lastSeenAt: new Date(3000) },
    { taskspaceId: "absent", path: "local/retained", pathKind: "workspace_relative" },
  ]);
  await db.insert(tables.cardTable).values({
    id: "c",
    partitionId: "p",
    layerId: "l",
    inventoryId: "i",
    inventorySlot: 0,
    content: image
      ? "kozane-image:/api/images/" + imageName.split("/").pop()
      : "\ufeffContent\u0000🪁",
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
  });
  await db
    .update(tables.cardTable)
    .set({ createdAt: new Date(0), updatedAt: new Date(0) })
    .where(eq(tables.cardTable.id, "c"));
  await db.insert(tables.scopeRelTable).values({ scopeId: "s", cardId: "c" });
  const catalog = image ? await buildAssetManifest([imageName], async () => imageBytes) : undefined;
  const capture = await createCapturedWorkspace(
    db,
    catalog,
    undefined,
    image ? { readAsset: async () => imageBytes } : {},
  );
  const recover = vi.fn(async () => {
    throw new Error("Unexpected recovery");
  });
  const host = {
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  } satisfies LocalRecoveryHandlers;
  const registry = createServiceActionRegistry(host);
  const allocateId = vi.fn(() => {
    throw new Error("Unexpected ID");
  });
  const now = vi.fn(() => {
    throw new Error("Unexpected clock");
  });
  const run = (id: string, kind: string, input: unknown) =>
    runActionGroup({
      db,
      registry,
      schemaVersion: migrations.at(-1)!.idx,
      invocation: { id: `${id}-root`, kind, contractVersion: 1, input },
      bindings: createActionBindings({ mode: "record", allocateId, now }),
      createContext: (actions, db) => ({ actions, db, value: createServiceContext() }),
      ...capture.hooks(id),
    });
  await run("inventory", "inventories.remove", { args: { namespaceId: "n", inventoryId: "i" } });
  const afterInventory = await captureApplicationRows(db);
  await run("namespace", "namespaces.remove", { args: { namespaceId: "n" } });
  const afterNamespace = await captureApplicationRows(db);
  const history = async () => ({
    runs: await capture.runs(),
    inventory: {
      effects: await capture.effects("inventory"),
      executions: await capture.executions("inventory"),
    },
    namespace: {
      effects: await capture.effects("namespace"),
      executions: await capture.executions("namespace"),
    },
  });
  return { db, capture, run, history, afterInventory, afterNamespace, allocateId, now, recover };
}

export async function exactState(db: DB) {
  const schema = (
    await db.values(
      sql`SELECT 'main',type,name,tbl_name,sql FROM main.sqlite_schema UNION ALL SELECT 'temp',type,name,tbl_name,sql FROM sqlite_temp_schema ORDER BY 1,2,3`,
    )
  ).map((row) => Array.from(row));
  const rows: Record<string, string[]> = {};
  const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
  for (const table of await db.values(
    sql`SELECT name FROM main.sqlite_schema WHERE type='table' ORDER BY name`,
  )) {
    const name = String(table[0]);
    const columns = (await db.values(sql.raw(`PRAGMA main.table_info(${quote(name)})`))).map(
      (column) => String(column[1]),
    );
    rows[name] = (
      await db.values(sql.raw(`SELECT ${captureRowSql(columns)} FROM main.${quote(name)}`))
    )
      .map((row) => String(row[0]))
      .sort();
  }
  return { schema, rows };
}

const authorityIdentity = {
  workspaceId: "w",
  deviceId: "d",
  epochId: "e",
  checkpointId: "c",
  schemaId: "schema",
};
const authorityDescriptor = JSON.stringify({
  version: 1,
  runAssetCheckpoint: { version: 1, binding: { localCheckpoint: { identity: authorityIdentity } } },
  byteLength: 1,
  sha256: "a".repeat(64),
});
export async function localEvidence(db: DB, includeAuthority = false) {
  await db.run(
    sql`INSERT INTO local_file_operation(id,kind,version,taskspace_id,namespace_id,path,path_kind,state,intent,created_at) VALUES('receipt-operation','taskspace.file',1,'absent','n','local/pending','workspace_relative','pending','opaque intent',9007199254740993)`,
  );
  await db.run(
    sql`INSERT INTO local_asset_manifest(owner_kind,owner_id,manifest,state,created_at) VALUES('pending-work','receipt-owner','{"version":1,"entries":[]}','pending',9007199254740993)`,
  );
  if (!includeAuthority) return;
  for (const name of ["local_recovery_installation", "shared_recovery_installation"])
    await db.run(
      sql`INSERT INTO ${sql.raw(name)} VALUES(1,${authorityDescriptor},9007199254740993)`,
    );
  await db.run(
    sql`INSERT INTO shared_only_recovery_installation VALUES(1,${authorityDescriptor},${JSON.stringify(authorityIdentity)},9007199254740993)`,
  );
}

export const protectedChanges = [
  ["unselected run", "UPDATE action_effect_set SET root_id='changed' WHERE id='namespace'"],
  [
    "unselected execution",
    "UPDATE action_execution SET kind='changed' WHERE effect_set_id='namespace'",
  ],
  [
    "unselected effect",
    "UPDATE action_effect SET action_id='changed' WHERE effect_set_id='namespace'",
  ],
  ["local attachment", "UPDATE taskspace_local SET path='changed' WHERE taskspace_id='absent'"],
  [
    "pending journal",
    "UPDATE local_file_operation SET error='changed' WHERE id='receipt-operation'",
  ],
  [
    "image protection",
    "UPDATE local_asset_manifest SET created_at=9007199254740994 WHERE owner_id='receipt-owner'",
  ],
  [
    "local authority",
    `INSERT INTO local_recovery_installation VALUES(1,'${authorityDescriptor}',9007199254740993)`,
  ],
  [
    "shared authority",
    `INSERT INTO shared_recovery_installation VALUES(1,'${authorityDescriptor}',9007199254740993)`,
  ],
  [
    "shared-only authority",
    `INSERT INTO shared_only_recovery_installation VALUES(1,'${authorityDescriptor}','${JSON.stringify(authorityIdentity)}',9007199254740993)`,
  ],
  ["migration history", "UPDATE __drizzle_migrations SET hash=hash||'-changed'"],
  ["capture sequence", "UPDATE sqlite_sequence SET seq=seq+1 WHERE name='action'"],
] as const;
