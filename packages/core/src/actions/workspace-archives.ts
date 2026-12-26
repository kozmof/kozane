/** Complete checkpoint and branch archives from durable production materialization contexts. */
import { sql } from "drizzle-orm";
import type { DB, ReadTx } from "../database.js";
import { chunked, STATEMENT_PARAMS_MAX } from "../constants/limits.js";
import { migrations } from "../generated/migrations.js";
import { ownWorkspaceIdentity, workspaceDigest } from "./workspace-baseline.js";
import type { ActionWorkspaceIdentity } from "./workspace-enrollment.js";
import { readActionWorkspaceMaterialization } from "./workspace-materialization.js";
import {
  resolveWorkspaceSelections,
  WORKSPACE_SELECTION_BATCH_MAX,
} from "./workspace-selection.js";
import { readActionHistoryRootsInTx } from "./history-reader.js";
import {
  captureActionHistoryArchives,
  type ActionHistoryArchivesSelection,
} from "./action-history-archives.js";
import { captureRowSql, decodeCapturedRow } from "./sql-codec.js";
import { fields, id } from "./recovery-action-data.js";
import { describeActionHistoryArchiveAssets } from "./action-history-archive-assets.js";
import { describeRecoveryBundleIndex } from "./recovery-bundle-index.js";
import { parseAssetManifest, type AssetManifest } from "./asset-manifest.js";
import { parseSharedRecoveryProjection, type SharedRecoveryProjection } from "./shared-recovery.js";

type PreparedRun = Omit<ActionHistoryArchivesSelection["runs"][number], "baseline"> & {
  projection?: SharedRecoveryProjection;
};

async function readRunContexts(tx: ReadTx, setIds: string[]) {
  const result = new Map<string, string>();
  for (const batch of chunked(setIds, { size: STATEMENT_PARAMS_MAX })) {
    const wanted = new Set(batch);
    const ids = sql.join(
      batch.map((id) => sql`${id}`),
      sql`, `,
    );
    const rows = await tx.values(
      sql`SELECT ${sql.raw(captureRowSql(["effect_set_id", "descriptor"]))}
        FROM action_workspace_run_context WHERE effect_set_id IN (${ids})`,
    );
    for (const row of rows) {
      const context = decodeCapturedRow(String(row[0]));
      if (
        context.effect_set_id[0] !== "text" ||
        context.descriptor[0] !== "text" ||
        !wanted.has(context.effect_set_id[1]) ||
        result.has(context.effect_set_id[1])
      )
        throw Error("Workspace archive run context storage mismatch");
      result.set(context.effect_set_id[1], context.descriptor[1]);
    }
  }
  return result;
}

export function captureActionWorkspaceArchives(
  db: DB,
  expected: ActionWorkspaceIdentity,
  checkpointId: string,
) {
  const identity = ownWorkspaceIdentity(expected),
    checkpoint = id(checkpointId);
  return captureActionHistoryArchives(
    db,
    { ...identity, schemaId: migrations.at(-1)!.id, checkpointId: checkpoint },
    async (tx) => {
      const selected = await readActionWorkspaceMaterialization(tx, identity);
      const rows = await tx.values(
        sql`SELECT id FROM action WHERE id=root_id AND epoch_id=${identity.epochId} ORDER BY seq`,
      );
      const roots = [],
        actions = [],
        runs: ActionHistoryArchivesSelection["runs"][number][] = [];
      for (const batch of chunked(rows.map((row) => String(row[0])))) {
        const histories = await readActionHistoryRootsInTx(tx, batch);
        const setIds: string[] = [];
        for (const root of histories.values()) {
          if (
            !root ||
            root.root.epochId !== identity.epochId ||
            root.root.schemaId !== migrations.at(-1)!.id
          )
            throw Error("Workspace archive root differs from its epoch");
          setIds.push(...root.effectSets.map((set) => set.id));
        }
        const contexts = await readRunContexts(tx, setIds);
        const entries: Omit<PreparedRun, "projection">[] = [];
        for (const rootId of batch) {
          const root = histories.get(rootId)!;
          roots.push(root.root.id);
          actions.push(...root.actions.map((action) => action.id));
          for (const set of root.effectSets) {
            entries.push({
              id: set.id,
              rootId: root.root.id,
              source: set.source,
              effectCount: set.effects.length,
              executionCount: set.execution.executions.length,
            });
          }
        }
        for (const group of chunked(entries, { size: WORKSPACE_SELECTION_BATCH_MAX })) {
          const prepared: PreparedRun[] = [];
          const pending: { run: PreparedRun; selection: unknown }[] = [];
          for (const entry of group) {
            const descriptor = contexts.get(entry.id);
            if (descriptor === undefined)
              throw Error("Workspace archive is missing a complete run context");
            const parsed = JSON.parse(descriptor);
            const value = fields(parsed, [
              "version",
              "identity",
              parsed.version === 2 ? "baseline" : "selection",
              "sha256",
            ]);
            if (
              ![1, 2].includes(Number(value.version)) ||
              JSON.stringify(ownWorkspaceIdentity(value.identity)) !== JSON.stringify(identity)
            )
              throw Error("Workspace archive run context identity mismatch");
            if (
              value.sha256 !==
              (await workspaceDigest({
                version: value.version,
                identity: ownWorkspaceIdentity(value.identity),
                ...(value.version === 2
                  ? { baseline: value.baseline }
                  : { selection: value.selection }),
              }))
            )
              throw Error("Workspace archive run context content mismatch");
            const run: PreparedRun = { ...entry };
            if (value.version === 2)
              run.projection = parseSharedRecoveryProjection(
                fields(value.baseline, ["id", "projection"]).projection,
              );
            else pending.push({ run, selection: value.selection });
            prepared.push(run);
          }
          if (pending.length) {
            const resolved = await resolveWorkspaceSelections(
              tx,
              identity,
              pending.map(({ selection }) => selection),
            );
            for (const [index, { run }] of pending.entries())
              run.projection = resolved[index].projection;
          }
          for (const { projection, ...entry } of prepared) {
            if (!projection) throw Error("Workspace archive run context was not resolved");
            runs.push({ ...entry, baseline: { id: entry.id, projection } });
          }
        }
      }
      return { checkpoint: selected, originals: { rootIds: roots, actionIds: actions }, runs };
    },
  );
}

/** One consistent read supplies every content. This does not publish files or release prior owners. */
export async function describeActionWorkspaceRecoveryBundle(
  db: DB,
  expected: ActionWorkspaceIdentity,
  checkpointId: string,
  catalog: AssetManifest,
) {
  const identity = ownWorkspaceIdentity(expected),
    checkpoint = id(checkpointId),
    available = parseAssetManifest(catalog);
  const captured = await captureActionWorkspaceArchives(db, identity, checkpoint);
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
  const assets = await describeActionHistoryArchiveAssets(sources, available);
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
  return Object.freeze({
    captured,
    sources: Object.freeze(sources),
    assets,
    contents: Object.freeze(contents),
    bundle,
  });
}
