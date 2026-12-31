/** Local manifest ownership and protection. Host verification precedes trusted finalization. */
import { and, eq, inArray } from "drizzle-orm";
import { mergeAssetManifests, parseAssetManifest, type AssetManifest } from "@kozane/core";
import { withTx, withReadTx, type DB, type Tx, type ReadTx } from "../database.js";
import { localAssetManifestTable, localImageUploadTable } from "../schema.js";
import { lockImageAssetWork } from "./image-upload.js";
import {
  assetManifestIdentity,
  readAssetManifestReceipt,
  type AssetManifestRecord,
} from "./asset-manifest-state.js";
import { imageWriteCountInTx, assertImageWriteCountInTx } from "./image-protection-state.js";

type Row = typeof localAssetManifestTable.$inferSelect;
export type AssetManifestOwner = Readonly<{ kind: Row["ownerKind"]; id: string }>;
const kinds = ["baseline", "effect-set", "pending-work", "transfer", "recovery"];
function owner(input: AssetManifestOwner): AssetManifestOwner {
  if (
    !kinds.includes(input.kind) ||
    typeof input.id !== "string" ||
    !input.id.trim() ||
    input.id.length > 1000 ||
    input.id.includes("\0") ||
    !input.id.isWellFormed()
  )
    throw new Error("Invalid asset manifest owner");
  return Object.freeze({ kind: input.kind, id: input.id });
}
function where(input: AssetManifestOwner) {
  return and(
    eq(localAssetManifestTable.ownerKind, input.kind),
    eq(localAssetManifestTable.ownerId, input.id),
  );
}
export async function readAssetManifest(db: DB | Tx | ReadTx, input: AssetManifestOwner) {
  const key = owner(input);
  const row = await db.select().from(localAssetManifestTable).where(where(key)).get();
  if (!row) throw new Error("Asset manifest owner not found");
  return { record: row, manifest: parseAssetManifest(JSON.parse(row.manifest)) };
}

/** Check immutable names in one snapshot. Publication callers hold the asset writer lock. */
export async function assertImageAssetIdentityInTx(
  tx: Tx | ReadTx,
  input: unknown,
): Promise<AssetManifest> {
  const manifest = parseAssetManifest(input);
  mergeAssetManifests([manifest, await recordedImageAssetsInTx(tx)]);
  return manifest;
}

// Keep the parsed identities only while SQLite reports no write in the same transaction.
const recordedAssets = new WeakMap<Tx | ReadTx, { count: bigint; assets: AssetManifest }>();

/** Released owners and completed or abandoned uploads still identify immutable filenames. */
export async function recordedImageAssetsInTx(tx: Tx | ReadTx): Promise<AssetManifest> {
  const count = await imageWriteCountInTx(tx);
  const known = recordedAssets.get(tx);
  if (known?.count === count) return known.assets;
  const assets = await readRecordedImageAssets(tx);
  recordedAssets.set(tx, { count, assets });
  return assets;
}
/** Extend the identities after one counted manifest write whose exact row was read back. */
function rememberRecordedManifest(tx: Tx, start: bigint, manifest: AssetManifest) {
  const known = recordedAssets.get(tx);
  if (known?.count !== start) return;
  recordedAssets.set(tx, {
    count: start + 1n,
    assets: mergeAssetManifests([known.assets, manifest]),
  });
}
async function readRecordedImageAssets(tx: Tx | ReadTx): Promise<AssetManifest> {
  const uploads = await tx
    .select({
      filename: localImageUploadTable.filename,
      byteLength: localImageUploadTable.byteLength,
      sha256: localImageUploadTable.sha256,
    })
    .from(localImageUploadTable);
  // Many owners share one manifest text, and equal manifests merge to the same identities.
  const retained = await tx
    .selectDistinct({ manifest: localAssetManifestTable.manifest })
    .from(localAssetManifestTable);
  // Released owners and completed/abandoned uploads still record immutable name identity.
  return mergeAssetManifests([
    {
      version: 1,
      entries: uploads.map((row) => ({
        name: `.kozane/assets/images/${row.filename}`,
        byteLength: row.byteLength,
        sha256: row.sha256,
      })),
    },
    ...retained.map((row) => JSON.parse(row.manifest)),
  ]);
}

export async function reserveAssetManifestInTx(tx: Tx, input: AssetManifestOwner, value: unknown) {
  const key = owner(input);
  const manifest = parseAssetManifest(value);
  await lockImageAssetWork(tx);
  await assertImageAssetIdentityInTx(tx, manifest);
  const existing = await tx.select().from(localAssetManifestTable).where(where(key)).get();
  if (existing) {
    if (existing.state === "released") throw new Error("Released manifest owners cannot be reused");
    if (
      JSON.stringify(parseAssetManifest(JSON.parse(existing.manifest))) !== JSON.stringify(manifest)
    )
      throw new Error("Owner already has a different asset manifest");
    return { record: existing, manifest, changed: false };
  }
  const expected: AssetManifestRecord = {
    ownerKind: key.kind,
    ownerId: key.id,
    manifest: JSON.stringify(manifest),
    state: "pending",
    createdAt: new Date(Math.floor(Date.now() / 1000) * 1000),
    verifiedAt: null,
    releasedAt: null,
    releaseReason: null,
  };
  const start = await imageWriteCountInTx(tx);
  await tx.insert(localAssetManifestTable).values(expected);
  const record = await readAssetManifestReceipt(tx, expected);
  await assertImageWriteCountInTx(tx, start, 1);
  rememberRecordedManifest(tx, start, manifest);
  return { record, manifest, changed: true };
}

export function reserveAssetManifest(db: DB, input: AssetManifestOwner, value: unknown) {
  const key = owner(input);
  const manifest = parseAssetManifest(value);
  return withTx(db, (tx) => reserveAssetManifestInTx(tx, key, manifest));
}

function safeDates(record: Row) {
  if (
    ![record.createdAt, record.verifiedAt, record.releasedAt].every(
      (date) => date === null || Number.isSafeInteger(date.getTime()),
    )
  )
    throw new Error("Asset manifest timestamps cannot be represented safely");
}

function releaseReason(input: string) {
  if (typeof input !== "string") throw new Error("Release reason must be a string");
  const reason = input.trim();
  if (!reason || reason.length > 1000 || reason.includes("\0") || !reason.isWellFormed())
    throw new Error("Release reason must contain 1–1000 well-formed characters without NUL");
  return reason;
}

/** Trusted host finalization. Verify protected local bytes in this transaction before calling. */
export async function confirmVerifiedAssetManifestInTx(
  tx: Tx,
  input: AssetManifestOwner,
  expected: string,
) {
  const key = owner(input);
  await lockImageAssetWork(tx);
  const current = await readAssetManifest(tx, key);
  safeDates(current.record);
  if (current.record.manifest !== expected)
    throw new Error("Asset manifest changed during verification");
  if (current.record.state === "released") throw new Error("Asset manifest was released");
  if (current.record.state === "retained") return { ...current, changed: false };
  const start = await imageWriteCountInTx(tx);
  const expectedRecord: AssetManifestRecord = {
    ...current.record,
    state: "retained",
    verifiedAt: new Date(Math.floor(Date.now() / 1000) * 1000),
  };
  const [changed] = await tx
    .update(localAssetManifestTable)
    .set({ state: expectedRecord.state, verifiedAt: expectedRecord.verifiedAt })
    .where(assetManifestIdentity(current.record))
    .returning({ ownerId: localAssetManifestTable.ownerId });
  if (!changed) throw new Error("Asset manifest changed or is missing");
  const record = await readAssetManifestReceipt(tx, expectedRecord);
  await assertImageWriteCountInTx(tx, start, 1);
  rememberRecordedManifest(tx, start, current.manifest);
  return { record, manifest: current.manifest, changed: true };
}

export async function releaseAssetManifestInTx(
  tx: Tx,
  input: AssetManifestOwner,
  inputReason: string,
) {
  const key = owner(input);
  const reason = releaseReason(inputReason);
  await lockImageAssetWork(tx);
  const current = await readAssetManifest(tx, key);
  safeDates(current.record);
  if (current.record.state === "released") {
    if (current.record.releaseReason !== reason)
      throw new Error("Asset manifest was released with another reason");
    return { ...current, changed: false };
  }
  const start = await imageWriteCountInTx(tx);
  const expected: AssetManifestRecord = {
    ...current.record,
    state: "released",
    releasedAt: new Date(Math.floor(Date.now() / 1000) * 1000),
    releaseReason: reason,
  };
  const [changed] = await tx
    .update(localAssetManifestTable)
    .set({ state: expected.state, releasedAt: expected.releasedAt, releaseReason: reason })
    .where(assetManifestIdentity(current.record))
    .returning({ ownerId: localAssetManifestTable.ownerId });
  if (!changed) throw new Error("Asset manifest changed or is missing");
  const record = await readAssetManifestReceipt(tx, expected);
  await assertImageWriteCountInTx(tx, start, 1);
  rememberRecordedManifest(tx, start, current.manifest);
  return { record, manifest: current.manifest, changed: true };
}

export function releaseAssetManifest(db: DB, input: AssetManifestOwner, inputReason: string) {
  const key = owner(input);
  const reason = inputReason.trim();
  return withTx(db, (tx) => releaseAssetManifestInTx(tx, key, reason));
}

/** Read under the asset writer lock before cleanup. Corrupt active records fail closed. */
export async function retainedImageNames(tx: Tx): Promise<Set<string>> {
  const rows = await tx
    .select({ manifest: localAssetManifestTable.manifest })
    .from(localAssetManifestTable)
    .where(inArray(localAssetManifestTable.state, ["pending", "retained"]));
  const names = new Set<string>();
  for (const row of rows)
    for (const entry of parseAssetManifest(JSON.parse(row.manifest)).entries)
      names.add(entry.name.slice(".kozane/assets/images/".length));
  return names;
}

export function inspectAssetManifest(db: DB, input: AssetManifestOwner) {
  const key = owner(input);
  return withReadTx(db, (tx) => readAssetManifest(tx, key));
}
