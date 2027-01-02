import { sql } from "drizzle-orm";
import { recallCommitted, rememberCommitted, type Tx, type ReadTx } from "../database.js";
import type { AssetManifestOwner } from "./asset-manifest.js";

/** Exact contents of both protection tables, and the write count when they were read. */
export interface ImageProtectionState {
  readonly contents: string;
  readonly count: bigint;
  readonly scope: string;
}
/**
 * Encode rows without loss. JSON rounds REAL values and refuses blobs, so quote() writes both.
 * The type names tell those apart from text. hex() keeps bytes that are not valid UTF-8.
 */
const rowText = (columns: readonly string[]) =>
  `json_array(${columns.map((name) => `typeof(${name})`).join("||")},${columns
    .map(
      (name) => `CASE WHEN typeof(${name}) IN ('real','blob') THEN quote(${name}) ELSE ${name} END`,
    )
    .join(",")})`;
const exactRows = (columns: readonly string[]) =>
  sql.raw(`hex(json_group_array(${rowText(columns)}))`);
const manifestNames = [
  "owner_kind",
  "owner_id",
  "manifest",
  "state",
  "created_at",
  "verified_at",
  "released_at",
  "release_reason",
];
const manifestColumns = exactRows(manifestNames);
const uploadColumns = exactRows([
  "filename",
  "byte_length",
  "sha256",
  "state",
  "created_at",
  "installed_at",
  "completed_at",
  "error",
  "abandoned_at",
  "abandon_reason",
]);
function parseCount(value: unknown): bigint {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]*)$/.test(value))
    throw new Error("The database write count is unreadable");
  return BigInt(value);
}

/** Caller holds the writer lock. Only explicitly declared publication targets may change. */
export async function readImageProtectionStateInTx(
  tx: Tx,
  except: AssetManifestOwner | null,
  exceptUploads: readonly string[] = [],
): Promise<ImageProtectionState> {
  const manifests = except ? sql`NOT(owner_kind=${except.kind} AND owner_id=${except.id})` : sql`1`;
  const uploads = exceptUploads.length
    ? sql`filename NOT IN (SELECT value FROM json_each(${JSON.stringify(exceptUploads)}))`
    : sql`1`;
  const row = (
    await tx.values(sql`SELECT
      (SELECT ${manifestColumns} FROM local_asset_manifest WHERE ${manifests}),
      (SELECT ${uploadColumns} FROM local_image_upload WHERE ${uploads}),
      CAST(total_changes() AS TEXT)`)
  )[0];
  const [retained, uploaded, count] = Array.from(row ?? []);
  if (typeof retained !== "string" || typeof uploaded !== "string")
    throw new Error("Image protection snapshot is unreadable");
  return Object.freeze({
    contents: `${retained}\n${uploaded}`,
    count: parseCount(count),
    scope: JSON.stringify([except, exceptUploads]),
  });
}

/** Refuses a publication because rows other than its own changed. */
export class ImageProtectionChangedError extends Error {
  constructor() {
    super("Image protection changed during publication");
  }
}
/**
 * Run an image write that depends on other records. The write count shows that some row changed,
 * but not which one. `explain` checks those records and throws a more precise error if one of them
 * is the cause.
 */
export async function explainImageChange<T>(work: Promise<T>, explain: () => Promise<void>) {
  try {
    return await work;
  } catch (error) {
    if (error instanceof ImageProtectionChangedError) await explain();
    throw error;
  }
}

/** Skip the read only when this connection has written nothing since the expected one. */
export async function assertImageProtectionStateInTx(
  tx: Tx,
  except: AssetManifestOwner | null,
  expected: ImageProtectionState,
  exceptUploads: readonly string[] = [],
) {
  if (
    expected.scope === JSON.stringify([except, exceptUploads]) &&
    (await imageWriteCountInTx(tx)) === expected.count
  )
    return;
  const actual = await readImageProtectionStateInTx(tx, except, exceptUploads);
  if (actual.contents !== expected.contents) throw new ImageProtectionChangedError();
}

/**
 * Exact manifests in row order, without the one that the current publication owns. `NOT INDEXED`
 * makes SQLite scan the table itself, and a new row always follows the existing ones. Joining both
 * parts therefore gives the same text as reading every row.
 */
export async function readManifestContentsInTx(
  tx: Tx | ReadTx,
  own: AssetManifestOwner | null = null,
) {
  const rows = sql.raw(`coalesce(hex(group_concat(${rowText(manifestNames)},char(10))),'')`);
  const owned = own ? sql`owner_kind=${own.kind} AND owner_id=${own.id}` : sql`0`;
  const row = (
    await tx.values(sql`SELECT
      (SELECT ${rows} FROM local_asset_manifest NOT INDEXED WHERE NOT(${owned})),
      (SELECT ${rows} FROM local_asset_manifest WHERE ${owned})`)
  )[0];
  const [others, published] = Array.from(row ?? []);
  if (typeof others !== "string" || typeof published !== "string")
    throw new Error("Image protection snapshot is unreadable");
  return { others, all: [others, published].filter(Boolean).join("0A") };
}
/** Exact uploads, and the write count when they were read. */
export async function readUploadContentsInTx(tx: Tx) {
  const row = (
    await tx.values(
      sql`SELECT (SELECT ${uploadColumns} FROM local_image_upload),CAST(total_changes() AS TEXT)`,
    )
  )[0];
  if (typeof row?.[0] !== "string") throw new Error("Image protection snapshot is unreadable");
  return Object.freeze({ contents: row[0], count: parseCount(row[1]) });
}
const manifests = Object.freeze({});
/** Keep the manifests for the next write on this connection, when it has one. */
export const rememberManifestContents = (tx: Tx, contents?: string) =>
  rememberCommitted(
    tx,
    manifests,
    async () => contents ?? (await readManifestContentsInTx(tx)).all,
  );
/** The manifests as an earlier write left them, if nothing was written since. */
export const recallManifestContents = (tx: Tx) => recallCommitted<string>(tx, manifests);

/** Count every row this connection has written, including rows written by triggers. */
export async function imageWriteCountInTx(tx: Tx | ReadTx): Promise<bigint> {
  return parseCount((await tx.values(sql`SELECT CAST(total_changes() AS TEXT)`))[0]?.[0]);
}
/**
 * Refuse any write other than `written` rows since `start`. Callers match the exact old row in
 * each write and read back the new one, so an equal count proves that no other row changed.
 */
export async function assertImageWriteCountInTx(tx: Tx, start: bigint, written: number) {
  if ((await imageWriteCountInTx(tx)) - start !== BigInt(written))
    throw new ImageProtectionChangedError();
}
