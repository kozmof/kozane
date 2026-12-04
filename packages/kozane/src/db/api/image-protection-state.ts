import { sql } from "drizzle-orm";
import type { Tx } from "../database.js";
import type { AssetManifestOwner } from "./asset-manifest.js";

type ProtectionRow = {
  kind: string;
  identity: string;
  metadata: string;
  real1: number | null;
  real2: number | null;
  real3: number | null;
  real4: number | null;
};
export type ImageProtectionState = readonly ProtectionRow[];

/** Caller holds the writer lock. Only explicitly declared publication targets may change. */
export async function readImageProtectionStateInTx(
  tx: Tx,
  except: AssetManifestOwner | null,
  exceptUploads: readonly string[] = [],
) {
  const manifests = except ? sql`NOT(owner_kind=${except.kind} AND owner_id=${except.id})` : sql`1`;
  const uploads = exceptUploads.length
    ? sql`filename NOT IN (SELECT value FROM json_each(${JSON.stringify(exceptUploads)}))`
    : sql`1`;
  const rows = await tx.values(sql`SELECT 'manifest' AS kind,
    json_array(typeof(owner_kind),hex(owner_kind),typeof(owner_id),hex(owner_id)) AS identity,
    json_array(typeof(owner_kind),hex(owner_kind),typeof(owner_id),hex(owner_id),
      typeof(manifest),hex(manifest),typeof(state),hex(state),
      typeof(created_at),hex(created_at),typeof(verified_at),hex(verified_at),
      typeof(released_at),hex(released_at),typeof(release_reason),hex(release_reason)) AS metadata,
    CASE WHEN typeof(created_at)='real' THEN created_at ELSE NULL END AS real1,
    CASE WHEN typeof(verified_at)='real' THEN verified_at ELSE NULL END AS real2,
    CASE WHEN typeof(released_at)='real' THEN released_at ELSE NULL END AS real3,
    NULL AS real4
    FROM local_asset_manifest WHERE ${manifests}
    UNION ALL
    SELECT 'upload' AS kind,json_array(typeof(filename),hex(filename)) AS identity,
    json_array(typeof(filename),hex(filename),typeof(byte_length),hex(byte_length),
      typeof(sha256),hex(sha256),typeof(state),hex(state),
      typeof(created_at),hex(created_at),typeof(installed_at),hex(installed_at),
      typeof(completed_at),hex(completed_at),typeof(error),hex(error),
      typeof(abandoned_at),hex(abandoned_at),typeof(abandon_reason),hex(abandon_reason)) AS metadata,
    CASE WHEN typeof(created_at)='real' THEN created_at ELSE NULL END AS real1,
    CASE WHEN typeof(installed_at)='real' THEN installed_at ELSE NULL END AS real2,
    CASE WHEN typeof(completed_at)='real' THEN completed_at ELSE NULL END AS real3,
    CASE WHEN typeof(abandoned_at)='real' THEN abandoned_at ELSE NULL END AS real4
    FROM local_image_upload WHERE ${uploads} ORDER BY kind,identity`);
  return rows.map((row): ProtectionRow => {
    // Raw .all() rows differ between the native and WASM adapters. The values
    // interface preserves positions, including native array-like result rows.
    const values = Array.from(row);
    if (
      values.length !== 7 ||
      values.slice(0, 3).some((value) => typeof value !== "string") ||
      values.slice(3).some((value) => value !== null && typeof value !== "number")
    )
      throw new Error("Image protection snapshot is unreadable");
    const [kind, identity, metadata, real1, real2, real3, real4] = values as [
      string,
      string,
      string,
      number | null,
      number | null,
      number | null,
      number | null,
    ];
    return { kind, identity, metadata, real1, real2, real3, real4 };
  });
}

/** Compare REAL values separately because SQLite's text rendering can round distinct values alike. */
export async function assertImageProtectionStateInTx(
  tx: Tx,
  except: AssetManifestOwner | null,
  expected: ImageProtectionState,
  exceptUploads: readonly string[] = [],
) {
  const actual = await readImageProtectionStateInTx(tx, except, exceptUploads);
  const fields: (keyof ProtectionRow)[] = [
    "kind",
    "identity",
    "metadata",
    "real1",
    "real2",
    "real3",
    "real4",
  ];
  if (
    actual.length !== expected.length ||
    expected.some((row, index) =>
      fields.some((field) => !Object.is(actual[index][field], row[field])),
    )
  )
    throw new Error("Image protection changed during publication");
}
