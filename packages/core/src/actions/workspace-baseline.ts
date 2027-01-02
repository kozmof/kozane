/** Canonical baseline rows and image protection for normal workspace epochs. */
import { sql } from "drizzle-orm";
import type { Tx, ReadTx } from "../database.js";
import { fields, id } from "./recovery-action-data.js";
import { captureRowSql, decodeCapturedRow } from "./sql-codec.js";
import {
  parseSharedRecoveryProjection,
  sharedRecoveryPlan,
  type SharedRecoveryProjection,
} from "./shared-recovery.js";
import {
  baselineAssetNames,
  parseAssetManifest,
  selectAssetManifest,
  mergeAssetManifests,
  verifyAssetManifest,
  type AssetManifest,
  type ReadAsset,
} from "./asset-manifest.js";
import type { ActionWorkspaceIdentity } from "./workspace-enrollment.js";
import { migrations } from "../generated/migrations.js";
import { ROW_ENCODING_VERSION, type TaggedRow } from "./row-codec.js";

export interface ActionWorkspaceBaseline {
  readonly version: 1;
  readonly identity: ActionWorkspaceIdentity;
  readonly projection: SharedRecoveryProjection;
  readonly sha256: string;
  readonly assets: AssetManifest;
  readonly ownerId: string;
}
export function ownWorkspaceIdentity(input: unknown): ActionWorkspaceIdentity {
  const value = fields(input, ["workspaceId", "deviceId", "epochId"]);
  return Object.freeze({
    workspaceId: id(value.workspaceId),
    deviceId: id(value.deviceId),
    epochId: id(value.epochId),
  });
}
export async function workspaceDigest(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return Array.from(
    new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes)),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}
export function workspaceProjectionRows(projection: SharedRecoveryProjection) {
  return projection.tables.flatMap(({ name, rows }) => rows.map((row) => ({ table: name, row })));
}
export async function captureWorkspaceProjection(
  tx: Tx | ReadTx,
): Promise<SharedRecoveryProjection> {
  const tables = [];
  for (const table of sharedRecoveryPlan.loadOrder) {
    const rows = await tx.values(
      sql`SELECT ${sql.raw(captureRowSql(table.columns))} FROM ${sql.identifier(table.name)}`,
    );
    tables.push({ name: table.name, rows: rows.map((row) => decodeCapturedRow(String(row[0]))) });
  }
  return parseSharedRecoveryProjection({
    version: 1,
    rowEncodingVersion: ROW_ENCODING_VERSION,
    schemaId: migrations.at(-1)!.id,
    tables,
  });
}
export async function describeWorkspaceBaseline(
  identity: ActionWorkspaceIdentity,
  input: unknown,
  catalog: unknown,
): Promise<ActionWorkspaceBaseline> {
  const owned = ownWorkspaceIdentity(identity),
    projection = parseSharedRecoveryProjection(input);
  const assets = selectAssetManifest(
    parseAssetManifest(catalog),
    baselineAssetNames(workspaceProjectionRows(projection)),
  );
  const sha256 = await workspaceDigest(workspaceProjectionRows(projection));
  const ownerId =
    "workspace-baseline:v1:" +
    (await workspaceDigest([owned, projection.schemaId, sha256, assets]));
  return Object.freeze({ version: 1, identity: owned, projection, sha256, assets, ownerId });
}
export async function parseWorkspaceBaseline(input: unknown): Promise<ActionWorkspaceBaseline> {
  const value = fields(input, ["version", "identity", "projection", "sha256", "assets", "ownerId"]);
  const expected = await describeWorkspaceBaseline(
    ownWorkspaceIdentity(value.identity),
    value.projection,
    value.assets,
  );
  if (value.version !== 1 || JSON.stringify(value) !== JSON.stringify(expected))
    throw Error("Workspace baseline content or identity mismatch");
  return expected;
}
// Parsing and hashing are pure. Equal stored bytes decode to one immutable row, so a baseline
// already verified for that row can be shared. The stored row is still read on every call.
const verifiedBaselines = new WeakMap<TaggedRow, ActionWorkspaceBaseline>();
export async function readWorkspaceBaseline(
  tx: Tx | ReadTx,
  epochId: string,
): Promise<ActionWorkspaceBaseline | null> {
  const rows = await tx.values(
    sql`SELECT ${sql.raw(captureRowSql(["epoch_id", "descriptor"]))} FROM action_workspace_baseline WHERE epoch_id=${epochId}`,
  );
  if (!rows.length) return null;
  const row = decodeCapturedRow(String(rows[0][0]));
  if (
    rows.length !== 1 ||
    row.epoch_id[0] !== "text" ||
    row.epoch_id[1] !== epochId ||
    row.descriptor[0] !== "text"
  )
    throw Error("Workspace baseline storage mismatch");
  const baseline =
    verifiedBaselines.get(row) ?? (await parseWorkspaceBaseline(JSON.parse(row.descriptor[1])));
  verifiedBaselines.set(row, baseline);
  if (baseline.identity.epochId !== epochId) throw Error("Workspace baseline epoch mismatch");
  return baseline;
}
export async function workspaceAssetReceipt(tx: Tx | ReadTx, baseline: ActionWorkspaceBaseline) {
  const rows = await tx.values(
    sql`SELECT ${sql.raw(captureRowSql(["owner_kind", "owner_id", "manifest", "state", "created_at", "verified_at", "released_at", "release_reason"]))} FROM local_asset_manifest WHERE owner_kind='baseline' AND owner_id=${baseline.ownerId}`,
  );
  if (rows.length !== 1) throw Error("Workspace baseline image protection is missing");
  const row = decodeCapturedRow(String(rows[0][0]));
  if (
    row.manifest[0] !== "text" ||
    row.manifest[1] !== JSON.stringify(baseline.assets) ||
    row.state[0] !== "text" ||
    !["pending", "retained"].includes(row.state[1]) ||
    row.created_at[0] !== "integer" ||
    BigInt(row.created_at[1]) < 0n ||
    row.released_at[0] !== "null" ||
    row.release_reason[0] !== "null" ||
    (row.state[1] === "retained" ? row.verified_at[0] !== "integer" : row.verified_at[0] !== "null")
  )
    throw Error("Workspace baseline image protection changed or was released");
  return Object.freeze({ state: row.state[1], receipt: JSON.stringify(row) });
}
export async function reserveWorkspaceAssets(tx: Tx, baseline: ActionWorkspaceBaseline) {
  // Any write takes the same SQLite writer lock used by image cleanup and owner release.
  await tx.run(sql`UPDATE local_asset_manifest SET state=state WHERE 0`);
  const known = (await tx.values(sql`SELECT manifest FROM local_asset_manifest`)).map((row) =>
    parseAssetManifest(JSON.parse(String(row[0]))),
  );
  const uploads = await tx.values(sql`SELECT filename,byte_length,sha256 FROM local_image_upload`);
  mergeAssetManifests([
    ...known,
    baseline.assets,
    parseAssetManifest({
      version: 1,
      entries: uploads.map((row) => ({
        name: ".kozane/assets/images/" + String(row[0]),
        byteLength: row[1],
        sha256: row[2],
      })),
    }),
  ]);
  const existing = await tx.values(
    sql`SELECT 1 FROM local_asset_manifest WHERE owner_kind='baseline' AND owner_id=${baseline.ownerId}`,
  );
  if (!existing.length)
    await tx.run(
      sql`INSERT INTO local_asset_manifest(owner_kind,owner_id,manifest,state,created_at) VALUES('baseline',${baseline.ownerId},${JSON.stringify(baseline.assets)},'pending',${Math.floor(Date.now() / 1000)})`,
    );
  return workspaceAssetReceipt(tx, baseline);
}
export async function verifyWorkspaceAssets(
  tx: Tx | ReadTx,
  baseline: ActionWorkspaceBaseline,
  readAsset?: ReadAsset,
  retained = false,
) {
  const before = await workspaceAssetReceipt(tx, baseline);
  if (retained && before.state !== "retained")
    throw Error("Workspace baseline images are not retained");
  await verifyAssetManifest(
    baseline.assets,
    baseline.assets.entries.map((entry) => entry.name),
    readAsset ??
      (async () => {
        throw Error("Workspace baseline requires an image reader");
      }),
  );
  if ((await workspaceAssetReceipt(tx, baseline)).receipt !== before.receipt)
    throw Error("Workspace baseline image owner changed during verification");
  return before;
}
export async function retainWorkspaceAssets(
  tx: Tx,
  baseline: ActionWorkspaceBaseline,
  readAsset?: ReadAsset,
) {
  await verifyWorkspaceAssets(tx, baseline, readAsset);
  await tx.run(
    sql`UPDATE local_asset_manifest SET state='retained',verified_at=coalesce(verified_at,${Math.floor(Date.now() / 1000)}) WHERE owner_kind='baseline' AND owner_id=${baseline.ownerId}`,
  );
  if ((await workspaceAssetReceipt(tx, baseline)).state !== "retained")
    throw Error("Workspace baseline images were not retained");
}
