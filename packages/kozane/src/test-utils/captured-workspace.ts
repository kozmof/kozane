/** Test hosts delegate capture, enrollment and restoration to production protocols. */
import { sql } from "drizzle-orm";
import { withReadTx, withTx, type DB, type Tx } from "../../../core/src/database.js";
import { migrations } from "../../../core/src/generated/migrations.js";
import { createActionHistoryCaptureHooks } from "../../../core/src/actions/history-capture.js";
import { readActionWorkspaceEnrollment } from "../../../core/src/actions/workspace-enrollment.js";
import { readActionWorkspaceMaterialization } from "../../../core/src/actions/workspace-materialization.js";
import { readWorkspaceBaseline } from "../../../core/src/actions/workspace-baseline.js";
import {
  stageActionWorkspaceInitialization,
  prepareActionWorkspaceBaseline,
  activateActionWorkspaceBaseline,
  stageActionWorkspaceRestoration,
  installActionWorkspaceRestorationInTx,
} from "../../../core/src/actions/workspace-maintenance.js";
import {
  effectAssetNames,
  parseAssetManifest,
  selectAssetManifest,
  mergeAssetManifests,
  type AssetManifest,
  type ReadAsset,
} from "../../../core/src/actions/asset-manifest.js";
import {
  createRowProjection,
  type ProjectionEffect,
} from "../../../core/src/actions/projection.js";
import { capturedTables, captureApplicationRows } from "./action-tables.js";
import { reserveAssetManifestInTx, readAssetManifest } from "../db/api/asset-manifest.js";
export { capturedTables, captureApplicationRows } from "./action-tables.js";

const emptyAssets: AssetManifest = { version: 1, entries: [] };
export const capturedWorkspaceIdentity = {
  workspaceId: "workspace",
  deviceId: "device",
  epochId: "initial",
};
export type CaptureAssetPublisher = (
  tx: Tx,
  publication:
    | { readonly kind: "baseline"; readonly manifest: AssetManifest }
    | { readonly kind: "effect-set"; readonly id: string; readonly manifest: AssetManifest },
) => Promise<void>;
export interface CapturedEffect extends ProjectionEffect {
  readonly actionId: string;
  readonly executionOrd: number;
}
type HostOptions = { readAsset?: ReadAsset; createDatabase?: () => Promise<DB> };
const database = async () =>
  (await (await import("../test-utils/db.js")).createTestDB()) as unknown as DB;

export async function createCapturedWorkspace(
  db: DB,
  catalog: AssetManifest = emptyAssets,
  publishAssets?: CaptureAssetPublisher,
  options: HostOptions = {},
) {
  const staged = await stageActionWorkspaceInitialization(
    db,
    { id: "initialize", identity: capturedWorkspaceIdentity },
    catalog,
  );
  await prepareActionWorkspaceBaseline(
    db,
    staged.request,
    options.createDatabase ?? database,
    catalog,
    options.readAsset,
  );
  await activateActionWorkspaceBaseline(db, staged.request, options.readAsset);
  if (publishAssets) {
    const baseline = await withReadTx(db, (tx) =>
      readWorkspaceBaseline(tx, capturedWorkspaceIdentity.epochId),
    );
    await withTx(db, (tx) => publishAssets(tx, { kind: "baseline", manifest: baseline!.assets }));
  }
  return openCapturedWorkspace(db, catalog, publishAssets);
}

export async function openCapturedWorkspace(
  db: DB,
  catalog: AssetManifest = emptyAssets,
  publishAssets?: CaptureAssetPublisher,
) {
  const enrolled = await readActionWorkspaceEnrollment(db);
  if (!enrolled) throw Error("Capture fixture requires production enrollment");
  const identity = {
    workspaceId: enrolled.workspaceId,
    deviceId: enrolled.deviceId,
    epochId: enrolled.epochId,
  };
  const initial = await withReadTx(db, (tx) => readWorkspaceBaseline(tx, identity.epochId));
  if (!initial) throw Error("Capture fixture requires a production baseline");
  const baseline = capturedTables.flatMap((table) =>
    initial.projection.tables
      .find((entry) => entry.name === table.name)!
      .rows.map((row) => ({ table: table.name, row })),
  );
  const recordedAssets = (
    await db.values(sql`SELECT manifest FROM local_asset_manifest WHERE owner_kind='effect-set'`)
  ).map((row) => parseAssetManifest(JSON.parse(String(row[0]))));
  const assets = mergeAssetManifests([initial.assets, catalog, ...recordedAssets]);
  const effects = async (id: string): Promise<CapturedEffect[]> =>
    (
      await db.values(
        sql`SELECT ord,action_id,tbl,op,row_key,before_image,after_image FROM action_effect WHERE effect_set_id=${id} ORDER BY ord`,
      )
    ).map((row) => ({
      ord: Number(row[0]),
      actionId: String(row[1]),
      table: String(row[2]),
      op: row[3] as "I" | "U" | "D",
      key: JSON.parse(String(row[4])),
      before: row[5] === null ? null : JSON.parse(String(row[5])),
      after: row[6] === null ? null : JSON.parse(String(row[6])),
      executionOrd: -1,
    }));
  const executions = async (id: string) =>
    (
      await db.values(
        sql`SELECT action_id,parent_id,kind,contract_ver,execution_ord,input,generated FROM action_execution WHERE effect_set_id=${id} ORDER BY execution_ord`,
      )
    ).map((row) => ({
      id: String(row[0]),
      parentId: row[1] as string | null,
      kind: String(row[2]),
      contractVersion: Number(row[3]),
      executionOrd: Number(row[4]),
      input: String(row[5]),
      generated: String(row[6]),
    }));
  const runs = async () => {
    const rows = await db.values(
      sql`SELECT s.id,s.root_id,a.contract_ver,s.complete,a.kind,a.input,a.generated FROM action_effect_set s JOIN action a ON a.id=s.root_id WHERE a.epoch_id=${identity.epochId} ORDER BY a.seq,s.id`,
    );
    return Promise.all(
      rows.map(async (row) => {
        const id = String(row[0]);
        const invocation = {
          id: String(row[1]),
          kind: String(row[4]),
          contractVersion: Number(row[2]),
          input: JSON.parse(String(row[5])),
        };
        const recorded = await executions(id);
        const retained = await db.values(
          sql`SELECT manifest FROM local_asset_manifest WHERE owner_kind='effect-set' AND owner_id=${id}`,
        );
        if (retained.length !== 1) throw Error("Captured set requires its recorded image manifest");
        const manifest = parseAssetManifest(JSON.parse(String(retained[0][0])));
        const required = selectAssetManifest(
          manifest,
          effectAssetNames(
            [
              invocation,
              ...recorded.map((entry) => ({
                ...entry,
                input: JSON.parse(entry.input),
                generated: JSON.parse(entry.generated),
              })),
            ],
            await effects(id),
          ),
        );
        if (JSON.stringify(required) !== JSON.stringify(manifest))
          throw Error("Recorded image manifest has extra entries");
        return {
          id,
          rootId: invocation.id,
          contractVersion: invocation.contractVersion,
          complete: Number(row[3]),
          invocation: JSON.stringify(invocation),
          generated: String(row[6]),
          assets: JSON.stringify(manifest),
        };
      }),
    );
  };
  const prepareRestore = async (
    createDatabase: () => Promise<DB>,
    ids: readonly string[],
    readAsset?: ReadAsset,
  ) => {
    const current = { baseline: { id: identity.epochId, projection: initial.projection } };
    const available = await runs();
    const selection = {
      baseline: current.baseline,
      effectSets: await Promise.all(
        ids.map(async (id) => {
          const run = available.find((run) => run.id === id);
          if (!run) throw Error("Missing selected action set");
          return {
            id,
            rootId: run.rootId,
            effectCount: (await effects(id)).length,
            executionCount: (await executions(id)).length,
          };
        }),
      ),
    };
    const pending = await db.values(
      sql`SELECT id FROM action_workspace_transition WHERE state<>'completed' AND json_extract(request,'$.kind')='restore'`,
    );
    const count = Number(
      (await db.values(sql`SELECT count(*) FROM action_workspace_transition`))[0][0],
    );
    const id = pending.length ? String(pending[0][0]) : `restore-${count + 1}`;
    const staged = await stageActionWorkspaceRestoration(db, { id, identity, selection }, assets);
    await prepareActionWorkspaceBaseline(db, staged.request, createDatabase, assets, readAsset);
    return staged.request;
  };
  return {
    baseline,
    baselineManifest: initial.assets,
    hooks: (id: string, catalogInput: AssetManifest = assets) => {
      const selectedCatalog = parseAssetManifest(catalogInput);
      return createActionHistoryCaptureHooks(
        {
          ...identity,
          id,
          source: "origin",
          hlc: `fixture:${id}`,
          schemaVersion: migrations.at(-1)!.idx,
        },
        async (tx, receipt) => {
          const manifest = selectAssetManifest(
            selectedCatalog,
            effectAssetNames([receipt.invocation, ...receipt.executions], receipt.effects),
          );
          if (!publishAssets)
            await reserveAssetManifestInTx(
              tx as unknown as Parameters<typeof reserveAssetManifestInTx>[0],
              { kind: "effect-set", id },
              manifest,
            );
          await publishAssets?.(tx, { kind: "effect-set", id, manifest });
          const retained = await readAssetManifest(
            tx as unknown as Parameters<typeof readAssetManifest>[0],
            { kind: "effect-set", id },
          );
          if (JSON.stringify(retained.manifest) !== JSON.stringify(manifest))
            throw Error("Published image manifest differs from captured requirements");
        },
      );
    },
    effects: async (id: string) => {
      const entries = await executions(id),
        orders = new Map(entries.map((entry) => [entry.id, entry.executionOrd]));
      return (await effects(id)).map((effect) => ({
        ...effect,
        executionOrd: orders.get(effect.actionId)!,
      }));
    },
    executions,
    runs,
    marker: async () =>
      (
        await db.values(
          sql`SELECT a.mode,b.effect_set_id,b.action_id,b.execution_ord,coalesce(b.next_ord,0) FROM action_context a LEFT JOIN kozane_action_capture_context b ON b.singleton=a.singleton`,
        )
      ).map((row) => ({
        mode: String(row[0]),
        runId: row[1] as string | null,
        actionId: row[2] as string | null,
        executionOrd: row[3] === null ? null : Number(row[3]),
        nextEffectOrd: Number(row[4]),
      })),
    selection: async () =>
      (
        await db.values(sql`SELECT effect_set_id FROM action_workspace_selection ORDER BY position`)
      ).map((row) => String(row[0])),
    verify: async () => {
      const materialization = await readActionWorkspaceMaterialization(db, identity);
      const projection = createRowProjection(
        capturedTables,
        materialization.baseline.projection.tables.flatMap((table) =>
          table.rows.map((row) => ({ table: table.name, row })),
        ),
      );
      const loaded = await captureApplicationRows(db);
      let selected = projection;
      for (const set of materialization.effectSets)
        selected = selected.apply(await effects(set.id));
      for (const table of capturedTables)
        selected.verifyInstalledRows(
          table.name,
          loaded.filter((row) => row.table === table.name).map((row) => row.row),
        );
      return selected;
    },
    prepareRestore,
    restore: async (
      createDatabase: () => Promise<DB>,
      ids: readonly string[],
      readAsset?: ReadAsset,
    ) => {
      const request = await prepareRestore(createDatabase, ids, readAsset);
      await withTx(db, (tx) => installActionWorkspaceRestorationInTx(tx, request, readAsset));
    },
  };
}
