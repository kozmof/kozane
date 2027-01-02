/** Local upload bookkeeping shares the writer lock with reference changes and cleanup. */
import { eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Tx } from "../database.js";
import { localImageUploadTable } from "../schema.js";
import {
  readImageProtectionStateInTx,
  assertImageProtectionStateInTx,
} from "./image-protection-state.js";

export async function lockImageAssetWork(tx: Tx): Promise<void> {
  // Acquire SQLite's writer lock before inspecting references or local pins, even on deferred adapters.
  await tx.run(sql`UPDATE local_image_upload SET state=state WHERE 0`);
}

type PinSnapshot = {
  filename: string;
  state: string;
  metadata: string;
  createdReal: number | null;
  installedReal: number | null;
  completionType: string;
  completionValue: string | null;
  linked: number;
};

/** Keep local timestamps opaque, with separate REAL values to detect text-format rounding. */
async function pinSnapshots(tx: Tx, where: SQL) {
  const rows = await tx.values(sql`SELECT filename,state,
    json_array(typeof(byte_length),hex(byte_length),typeof(sha256),hex(sha256),
      typeof(created_at),hex(created_at),typeof(installed_at),hex(installed_at),
      typeof(error),hex(error),typeof(abandoned_at),hex(abandoned_at),
      typeof(abandon_reason),hex(abandon_reason)) AS metadata,
    CASE WHEN typeof(created_at)='real' THEN created_at ELSE NULL END AS createdReal,
    CASE WHEN typeof(installed_at)='real' THEN installed_at ELSE NULL END AS installedReal,
    typeof(completed_at) AS completionType,CAST(completed_at AS TEXT) AS completionValue,
    EXISTS(SELECT 1 FROM card WHERE card.content='kozane-image:/api/images/' || local_image_upload.filename) AS linked
    FROM local_image_upload WHERE ${where} ORDER BY filename`);
  return rows.map((row): PinSnapshot => {
    const values = Array.from(row);
    if (
      values.length !== 8 ||
      [0, 1, 2, 5].some((index) => typeof values[index] !== "string") ||
      [3, 4].some((index) => values[index] !== null && typeof values[index] !== "number") ||
      (values[6] !== null && typeof values[6] !== "string") ||
      (values[7] !== 0 && values[7] !== 1)
    )
      throw new Error("Image upload completion snapshot is unreadable");
    const [
      filename,
      state,
      metadata,
      createdReal,
      installedReal,
      completionType,
      completionValue,
      linked,
    ] = values as [
      string,
      string,
      string,
      number | null,
      number | null,
      string,
      string | null,
      number,
    ];
    return {
      filename,
      state,
      metadata,
      createdReal,
      installedReal,
      completionType,
      completionValue,
      linked,
    };
  });
}

/** Bind one ID list so imported pin sets do not exceed SQLite's parameter limit. */
function namedPins(names: readonly string[]) {
  return sql`${localImageUploadTable.filename} IN (SELECT value FROM json_each(${JSON.stringify(names)}))`;
}

export async function completeImageUploadsInTx(tx: Tx): Promise<void> {
  await lockImageAssetWork(tx);
  const before = await pinSnapshots(tx, sql`state IN ('pending','installed')`);
  const candidates = before.filter((row) => row.state === "installed" && row.linked === 1);
  if (!candidates.length) return;
  const names = candidates.map((row) => row.filename);
  const protection = await readImageProtectionStateInTx(tx, null, names);
  const clock = await tx.values(sql`SELECT CAST(strftime('%s','now') AS INTEGER)`);
  const now = clock[0]?.[0];
  if (typeof now !== "number" || !Number.isSafeInteger(now))
    throw new Error("Image upload completion clock is unreadable");
  await tx.run(sql`UPDATE local_image_upload SET state='completed',completed_at=${now}
    WHERE state='installed' AND ${namedPins(names)}
    AND EXISTS(SELECT 1 FROM card WHERE card.content='kozane-image:/api/images/' || local_image_upload.filename)`);
  const selected = new Set(names);
  const expected = before.map((row) =>
    selected.has(row.filename)
      ? { ...row, state: "completed", completionType: "integer", completionValue: String(now) }
      : row,
  );
  const after = await pinSnapshots(tx, namedPins(before.map((row) => row.filename)));
  const fields: (keyof PinSnapshot)[] = [
    "filename",
    "state",
    "metadata",
    "createdReal",
    "installedReal",
    "completionType",
    "completionValue",
    "linked",
  ];
  if (
    after.length !== expected.length ||
    expected.some((row, index) =>
      fields.some((field) => !Object.is(after[index][field], row[field])),
    )
  )
    throw new Error("Image upload completion changed or is missing");
  const remaining = await tx.values(sql`SELECT filename FROM local_image_upload
    WHERE state='installed' AND EXISTS(SELECT 1 FROM card WHERE card.content='kozane-image:/api/images/' || local_image_upload.filename) LIMIT 1`);
  if (remaining.length) throw new Error("Image upload completion selection changed");
  await assertImageProtectionStateInTx(tx, null, protection, names);
}

/** How long an upload that no card uses keeps its file. */
export const UNUSED_UPLOAD_MS = 24 * 60 * 60 * 1000;
const UNUSED_UPLOAD_REASON = "No card used this image within a day of its upload";

/**
 * Release the pin of every installed upload that no card has used for a day. Its record stays, and
 * the file becomes a candidate for normal cleanup. Pending uploads stay for review, because their
 * installation is uncertain. Timestamps that are not plain integers are left alone.
 */
export async function expireUnusedUploadsInTx(tx: Tx, now: number): Promise<readonly string[]> {
  await lockImageAssetWork(tx);
  const seconds = Math.trunc(now / 1000);
  const unused = sql`state='installed' AND typeof(installed_at)='integer'
    AND installed_at<${seconds - UNUSED_UPLOAD_MS / 1000}
    AND NOT EXISTS(SELECT 1 FROM card WHERE card.content='kozane-image:/api/images/' || local_image_upload.filename)`;
  const names = (
    await tx.values(sql`SELECT filename FROM local_image_upload WHERE ${unused} ORDER BY filename`)
  ).map((row) => String(row[0]));
  if (!names.length) return names;
  const protection = await readImageProtectionStateInTx(tx, null, names);
  await tx.run(sql`UPDATE local_image_upload
    SET state='abandoned',abandoned_at=${seconds},abandon_reason=${UNUSED_UPLOAD_REASON}
    WHERE ${unused}`);
  const expired = await tx.values(sql`SELECT filename FROM local_image_upload
    WHERE state='abandoned' AND abandoned_at=${seconds} AND abandon_reason=${UNUSED_UPLOAD_REASON}
    AND ${namedPins(names)}`);
  if (expired.length !== names.length) throw new Error("Image upload expiry changed or is missing");
  await assertImageProtectionStateInTx(tx, null, protection, names);
  return names;
}

export async function pinnedImageNames(tx: Tx): Promise<Set<string>> {
  const rows = await tx
    .select({ filename: localImageUploadTable.filename })
    .from(localImageUploadTable)
    .where(inArray(localImageUploadTable.state, ["pending", "installed"]));
  return new Set(rows.map((row) => row.filename));
}

export async function abandonedImageNames(tx: Tx): Promise<Set<string>> {
  const rows = await tx
    .select({ filename: localImageUploadTable.filename })
    .from(localImageUploadTable)
    .where(eq(localImageUploadTable.state, "abandoned"));
  return new Set(rows.map((row) => row.filename));
}
