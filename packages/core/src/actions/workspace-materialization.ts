/** Normal enrolled history supplies its own baseline and committed materialization order. */
import { sql } from "drizzle-orm";
import { withReadTx, type DB, type Tx, type ReadTx } from "../database.js";
import { isDatabaseHandle } from "../database-handles.js";
import { migrations } from "../generated/migrations.js";
import { fields, id } from "./recovery-action-data.js";
import { recoveryDestinationTableNames } from "./local-tables.js";
import {
  actionWorkspaceEnrollmentInTx,
  ActionWorkspaceEnrollmentError,
  type ActionWorkspaceEnrollment,
  type ActionWorkspaceIdentity,
  requireWorkspaceRecoveryArchive,
} from "./workspace-enrollment.js";
import { readActionHistoryRootsInTx, requireActionHistoryReadState } from "./history-reader.js";
import {
  parseSharedRecoveryProjection,
  reconstructSharedRecoveryProjection,
  sharedRecoveryPlan,
  verifySharedRecoveryProjection,
} from "./shared-recovery.js";
import {
  captureActionHistoryCheckpoint,
  parseActionHistoryCheckpointSelection,
  type ActionHistoryCheckpointSelection,
} from "./action-history-checkpoint.js";
import { ROW_ENCODING_VERSION } from "./row-codec.js";
import {
  readWorkspaceBaseline,
  workspaceAssetReceipt,
  workspaceDigest,
} from "./workspace-baseline.js";
import { captureRowSql } from "./sql-codec.js";
import { populatedTables } from "./table-presence.js";
import { readRecoveryEpochActivation } from "./recovery-action-history.js";
import { readActiveRecoveryMaterialization } from "./recovery-materialization.js";

function own(input: ActionWorkspaceIdentity): ActionWorkspaceIdentity {
  const value = fields(input, ["workspaceId", "deviceId", "epochId"]);
  return Object.freeze({
    workspaceId: id(value.workspaceId),
    deviceId: id(value.deviceId),
    epochId: id(value.epochId),
  });
}
async function read(tx: Tx | ReadTx, expected: ActionWorkspaceIdentity) {
  await requireActionHistoryReadState(tx);
  const enrolled = await actionWorkspaceEnrollmentInTx(tx);
  if (!enrolled) {
    const restored = await readRecoveryEpochActivation(tx);
    if (
      restored &&
      restored.destinationIdentity.workspaceId === expected.workspaceId &&
      restored.destinationIdentity.deviceId === expected.deviceId &&
      restored.destinationIdentity.epochId === expected.epochId
    )
      return readActiveRecoveryMaterialization(tx, restored.destinationIdentity);
  }
  if (
    !enrolled ||
    enrolled.workspaceId !== expected.workspaceId ||
    enrolled.deviceId !== expected.deviceId ||
    enrolled.epochId !== expected.epochId
  )
    throw new ActionWorkspaceEnrollmentError("Workspace materialization identity mismatch");
  const archivedRecovery = await requireWorkspaceRecoveryArchive(tx, enrolled);
  const clearTables = recoveryDestinationTableNames.filter(
    (table) =>
      ![
        "action_workspace_enrollment",
        "action_workspace_baseline",
        "action_workspace_selection",
        "action_workspace_transition",
        "action_workspace_run_context",
      ].includes(table) && !(archivedRecovery && table !== "action_capture_scope"),
  );
  if (
    (
      await populatedTables(
        tx,
        clearTables.map((name) => ({ name })),
      )
    ).size
  )
    throw new ActionWorkspaceEnrollmentError(
      "Workspace materialization requires clear capture and recovery authority",
    );
  if (
    (
      await tx.values(
        sql`SELECT 1 FROM action_workspace_transition WHERE state<>'completed' LIMIT 1`,
      )
    ).length
  )
    throw new ActionWorkspaceEnrollmentError(
      "Workspace materialization is blocked by a transition",
    );
  // Schema 47 enrollment used an implicit empty baseline. New epochs persist exact rows.
  const stored = await readWorkspaceBaseline(tx, enrolled.epochId);
  if (
    (
      await tx.values(
        sql`SELECT 1 FROM action a LEFT JOIN action r ON r.id=a.root_id WHERE r.id IS NULL OR r.id<>r.root_id OR r.parent_id IS NOT NULL LIMIT 1`,
      )
    ).length
  )
    throw new ActionWorkspaceEnrollmentError(
      "Workspace materialization does not cover all retained history",
    );
  if (
    (
      await tx.values(
        sql`SELECT 1 FROM action r WHERE r.id=r.root_id AND (SELECT count(*) FROM action_effect_set s WHERE s.root_id=r.id AND s.source='origin' AND s.complete=1)<>1 UNION ALL SELECT 1 FROM action_effect_set WHERE complete<>1 LIMIT 1`,
      )
    ).length
  )
    throw new ActionWorkspaceEnrollmentError(
      "Workspace materialization requires complete retained origins",
    );
  if (stored && (await workspaceAssetReceipt(tx, stored)).state !== "retained")
    throw new ActionWorkspaceEnrollmentError("Workspace baseline image protection is not retained");
  const baseline = Object.freeze({
    id: enrolled.epochId,
    projection:
      stored?.projection ??
      parseSharedRecoveryProjection({
        version: 1,
        rowEncodingVersion: ROW_ENCODING_VERSION,
        schemaId: enrolled.schemaId,
        tables: sharedRecoveryPlan.loadOrder.map(({ name }) => ({ name, rows: [] })),
      }),
  });
  const selected = [],
    effects = [];
  let actionCount = 0n,
    executionCount = 0n,
    effectCount = 0n;
  // SQLite owns INTEGER sequence ordering, including values beyond Number's safe range.
  const roots = stored
    ? await tx.values(
        sql`SELECT root_id,effect_set_id,typeof(position),CAST(position AS TEXT) FROM action_workspace_selection ORDER BY position`,
      )
    : await tx.values(sql`SELECT id FROM action WHERE id=root_id ORDER BY seq`);
  const rootIds = roots.map((row) => {
    if (typeof row[0] !== "string")
      throw new ActionWorkspaceEnrollmentError("Workspace materialization root is invalid");
    return row[0];
  });
  const histories = await readActionHistoryRootsInTx(tx, rootIds);
  for (const [position, row] of roots.entries()) {
    const rootId = row[0];
    if (typeof rootId !== "string")
      throw new ActionWorkspaceEnrollmentError("Workspace materialization root is invalid");
    const history = histories.get(rootId);
    if (
      !history ||
      history.root.deviceId !== enrolled.deviceId ||
      history.root.epochId !== enrolled.epochId ||
      history.root.schemaId !== enrolled.schemaId ||
      (!stored && (history.effectSets.length !== 1 || history.effectSets[0].source !== "origin")) ||
      (stored && (row[2] !== "integer" || row[3] !== String(position)))
    )
      throw new ActionWorkspaceEnrollmentError("Workspace materialization history mismatch");
    const set = stored
      ? history.effectSets.find((set) => set.id === row[1])
      : history.effectSets[0];
    if (!set) throw new ActionWorkspaceEnrollmentError("Workspace selected effect set is missing");
    actionCount += BigInt(history.actions.length);
    executionCount += BigInt(set.execution.executions.length);
    effectCount += BigInt(set.effects.length);
    selected.push({
      id: set.id,
      rootId,
      effectCount: set.effects.length,
      executionCount: set.execution.executions.length,
    });
    effects.push({
      id: set.id,
      effects: set.effects.map(({ ord, table, key, op, before, after }) => ({
        ord,
        table,
        key,
        op,
        before,
        after,
      })),
    });
  }
  const counts = (
    await tx.values(sql`SELECT
    CAST((SELECT count(*) FROM action) AS TEXT),
    CAST((SELECT count(*) FROM action_effect_set) AS TEXT),
    CAST((SELECT count(*) FROM action_execution) AS TEXT),
    CAST((SELECT count(*) FROM action_effect) AS TEXT)`)
  )[0];
  if (
    !stored &&
    [actionCount, BigInt(selected.length), executionCount, effectCount].some(
      (count, index) => counts[index] !== String(count),
    )
  )
    throw new ActionWorkspaceEnrollmentError(
      "Workspace materialization does not cover all retained history",
    );
  const selection = parseActionHistoryCheckpointSelection({ baseline, effectSets: selected });
  const projection = reconstructSharedRecoveryProjection(
    { baseline, effectSets: effects },
    {
      baselineId: baseline.id,
      effectSets: selected.map(({ id, effectCount }) => ({ id, effectCount })),
    },
  );
  await verifySharedRecoveryProjection(tx, projection);
  return selection;
}

/** Exact ownership receipt checked around local publication callbacks. */
export async function workspaceCaptureAuthorityReceipt(tx: Tx | ReadTx) {
  const names = [
    "action_workspace_baseline",
    "action_workspace_transition",
    "action_workspace_boundary",
    "action_workspace_selection",
    "action_workspace_run_context",
  ];
  // Read live columns together. Receipt boundaries never reuse an earlier schema observation.
  const metadata = await tx.values(
    sql`${sql.join(
      names.map((name, index) => sql`SELECT ${index},name,cid FROM pragma_table_info(${name})`),
      sql` UNION ALL `,
    )} ORDER BY 1,3`,
  );
  const queries = names.map((name, index) => {
    const columns = metadata.filter((row) => Number(row[0]) === index).map((row) => String(row[1]));
    return sql`SELECT ${index},${sql.raw(captureRowSql(columns))} FROM ${sql.identifier(name)}`;
  });
  queries.push(
    sql`SELECT ${names.length},${sql.raw(captureRowSql(["owner_kind", "owner_id", "manifest", "state", "created_at", "verified_at", "released_at", "release_reason"]))} FROM local_asset_manifest WHERE owner_kind='baseline'`,
  );
  const result: string[][] = Array.from({ length: names.length + 1 }, () => []);
  for (const row of await tx.values(sql.join(queries, sql` UNION ALL `)))
    result[Number(row[0])].push(String(row[1]));
  for (const rows of result) rows.sort();
  return JSON.stringify(result);
}
interface MaterializationDigest {
  readonly version: number;
  readonly sha256: string;
}
/** Return the digest stored with this effect set, so the next publication can link to it. */
export async function appendWorkspaceMaterialization(
  tx: Tx,
  rootId: string,
  effectSetId: string,
  previous?: ActionHistoryCheckpointSelection,
  /** Enrollment and last stored digest that this transaction already verified. */
  verified?: {
    readonly enrolled: ActionWorkspaceEnrollment;
    readonly digest: MaterializationDigest | undefined;
  },
): Promise<MaterializationDigest | undefined> {
  const enrolled = verified ? verified.enrolled : await actionWorkspaceEnrollmentInTx(tx);
  const restored = enrolled ? null : await readRecoveryEpochActivation(tx),
    identity = enrolled
      ? {
          workspaceId: enrolled.workspaceId,
          deviceId: enrolled.deviceId,
          epochId: enrolled.epochId,
        }
      : restored
        ? {
            workspaceId: restored.destinationIdentity.workspaceId,
            deviceId: restored.destinationIdentity.deviceId,
            epochId: restored.destinationIdentity.epochId,
          }
        : null;
  if (!identity) return undefined;
  if (!previous) throw Error("Workspace publication requires its original materialization context");
  // Link only to an earlier root whose own before-state is exactly our prefix.
  // Reordered restorations and imported explicit baselines start new full anchors.
  const last = previous.effectSets.at(-1);
  let parent: string | undefined;
  if (last) {
    const rows = await tx.values(sql`SELECT c.descriptor FROM action_workspace_run_context c
      JOIN action_effect_set s ON s.id=c.effect_set_id
      JOIN action p ON p.id=s.root_id JOIN action r ON r.id=${rootId}
      WHERE c.effect_set_id=${last.id} AND p.seq<r.seq AND p.epoch_id=r.epoch_id`);
    if (typeof rows[0]?.[0] === "string") {
      const prior = JSON.parse(rows[0][0]);
      if (
        (prior.version === 1 || prior.version === 3) &&
        prior.sha256 ===
          (verified?.digest?.version === prior.version
            ? verified!.digest!.sha256
            : await workspaceDigest({
                version: prior.version,
                identity,
                selection: {
                  baseline: previous.baseline,
                  effectSets: previous.effectSets.slice(0, -1),
                },
              }))
      )
        parent = last.id;
    }
  }
  // Hash the expanded selection, binding the entire chain including counts and order.
  const version = parent === undefined ? 1 : 3;
  const sha256 = await workspaceDigest({ version, identity, selection: previous });
  const context =
    parent === undefined
      ? { version, identity, selection: previous, sha256 }
      : { version, identity, parent, sha256 };
  const descriptor = JSON.stringify(context);
  await tx.run(
    sql`INSERT INTO action_workspace_run_context(effect_set_id,descriptor) VALUES(${effectSetId},${descriptor})`,
  );
  if (!enrolled) return { version, sha256 };
  const rows = await tx.values(sql`SELECT count(*) FROM action_workspace_selection`);
  const position = Number(rows[0][0]);
  await tx.run(
    sql`INSERT INTO action_workspace_selection(position,root_id,effect_set_id) VALUES(${position},${rootId},${effectSetId})`,
  );
  const stored = await tx.values(
    sql`SELECT 1 FROM action_workspace_selection s JOIN action_workspace_run_context c ON c.effect_set_id=s.effect_set_id
      WHERE s.effect_set_id=${effectSetId} AND s.root_id=${rootId} AND typeof(s.position)='integer' AND s.position=${position} AND c.descriptor=${descriptor}`,
  );
  if (stored.length !== 1)
    throw new ActionWorkspaceEnrollmentError(
      "Workspace publication changed its selected effect set",
    );
  return { version, sha256 };
}

/** Read and verify the enrolled baseline and all committed origin sets in one snapshot. */
export function readActionWorkspaceMaterialization(
  db: DB | Tx | ReadTx,
  expected: ActionWorkspaceIdentity,
): Promise<ActionHistoryCheckpointSelection> {
  const identity = own(expected);
  return isDatabaseHandle(db as DB)
    ? withReadTx(db as DB, (tx) => read(tx, identity))
    : read(db as Tx | ReadTx, identity);
}

/** Capture local rows, exact shared history and original executions without caller selection arrays. */
export function captureActionWorkspaceCheckpoint(
  db: DB,
  expected: ActionWorkspaceIdentity,
  checkpointId: string,
) {
  const identity = own(expected);
  const checkpoint = id(checkpointId);
  return captureActionHistoryCheckpoint(
    db,
    { ...identity, schemaId: migrations.at(-1)!.id, checkpointId: checkpoint },
    (tx) => read(tx, identity),
  );
}
