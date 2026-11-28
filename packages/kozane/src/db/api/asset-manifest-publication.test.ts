import { expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { createTestDB } from "../../test-utils/db.js";
import { withTx, type DB } from "../database.js";
import { namespaceTable } from "../schema.js";
import {
  confirmVerifiedAssetManifestInTx,
  releaseAssetManifestInTx,
  reserveAssetManifest,
  reserveAssetManifestInTx,
} from "./asset-manifest.js";

const owner = { kind: "baseline" as const, id: "reviewed-owner" };
const manifest = {
  version: 1,
  entries: [
    {
      name: ".kozane/assets/images/00000000-0000-4000-8000-000000000001.svg",
      byteLength: 3,
      sha256: "a".repeat(64),
    },
  ],
};
const common = {
  kind: "owner_kind='recovery'",
  owner: "owner_id='replacement-owner'",
  manifest: 'manifest=\'{"version":1,"entries":[]}\'',
  created: "created_at=created_at+1",
  "large-created": "created_at=9007199254740993",
  "blob-created": "created_at=x'313233'",
  "text-created": "created_at='Changed timestamp'",
  deleted: null,
};
const changes = {
  reservation: {
    ...common,
    released: "state='released',released_at=1,release_reason='Unreviewed release'",
    retained: "state='retained',verified_at=1",
  },
  retention: {
    ...common,
    pending: "state='pending',verified_at=NULL",
    verified: "verified_at=verified_at+1",
    "large-verified": "verified_at=9007199254740993",
    released: "state='released',released_at=1,release_reason='Unreviewed release'",
  },
  release: {
    ...common,
    pending: "state='pending',verified_at=NULL,released_at=NULL,release_reason=NULL",
    released: "released_at=released_at+1",
    "large-released": "released_at=9007199254740993",
    reason: "release_reason='Changed decision'",
    verified: "verified_at=42",
  },
};

async function snapshot(db: DB, where: SQL = sql`1`) {
  return db.all<{ value: string }>(sql`SELECT json_array(
    typeof(owner_kind),hex(owner_kind),typeof(owner_id),hex(owner_id),
    typeof(manifest),hex(manifest),typeof(state),hex(state),
    typeof(created_at),hex(created_at),typeof(verified_at),hex(verified_at),
    typeof(released_at),hex(released_at),typeof(release_reason),hex(release_reason)) AS value
    FROM local_asset_manifest WHERE ${where} ORDER BY owner_kind,owner_id`);
}

it.each([
  "9007199254740993",
  "-9007199254740993",
  "9223372036854775807",
  "-9223372036854775808",
  "1.0000000000000002",
  "CAST(x'310032' AS TEXT)",
  "x'0001ff'",
  "1e999",
])("preserves unrelated SQL timestamps through all manifest transitions (%s)", async (value) => {
  const db = await createTestDB();
  const timestamp = sql.raw(value);
  for (const state of ["pending", "retained", "released"] as const) {
    await db.run(sql`INSERT INTO local_asset_manifest(owner_kind,owner_id,manifest,state,
        created_at,verified_at,released_at,release_reason) VALUES('transfer',${state},${JSON.stringify(manifest)},${state},
        ${timestamp},${state === "pending" ? sql`NULL` : timestamp},
        ${state === "released" ? timestamp : sql`NULL`},${state === "released" ? "Reviewed" : null})`);
  }
  for (const [index, state] of (
    ["pending", "installed", "completed", "abandoned"] as const
  ).entries()) {
    const filename = `00000000-0000-4000-8000-${String(index + 2).padStart(12, "0")}.svg`;
    await db.run(sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,
        created_at,installed_at,completed_at,error,abandoned_at,abandon_reason)
        VALUES(${filename},3,${"b".repeat(64)},${state},${timestamp},
        ${state === "installed" || state === "completed" ? timestamp : sql`NULL`},
        ${state === "completed" ? timestamp : sql`NULL`},
        ${state === "pending" || state === "abandoned" ? "Original error" : null},
        ${state === "abandoned" ? timestamp : sql`NULL`},${state === "abandoned" ? "Reviewed" : null})`);
  }
  const state = async () => ({
    owners: await snapshot(db, sql`owner_id!='reviewed-owner'`),
    uploads:
      await db.all(sql`SELECT filename,state,hex(created_at) AS created,typeof(created_at) AS kind,
        hex(installed_at) AS installed,hex(completed_at) AS completed,hex(error) AS error,
        hex(abandoned_at) AS abandoned,hex(abandon_reason) AS reason FROM local_image_upload ORDER BY filename`),
  });
  const before = await state();
  const reserved = await reserveAssetManifest(db, owner, manifest);
  expect(reserved.record.state).toBe("pending");
  await withTx(db, (tx) => confirmVerifiedAssetManifestInTx(tx, owner, reserved.record.manifest));
  await withTx(db, (tx) => releaseAssetManifestInTx(tx, owner, "Reviewed release"));
  expect(await state()).toEqual(before);
});

it.each(["local_asset_manifest", "local_image_upload"])(
  "detects changes to adjacent REAL timestamps in %s",
  async (table) => {
    const db = await createTestDB();
    const pending = await reserveAssetManifest(db, owner, manifest);
    if (table === "local_asset_manifest")
      await db.run(sql`INSERT INTO local_asset_manifest(owner_kind,owner_id,manifest,state,created_at)
        VALUES('transfer','other-owner',${JSON.stringify(manifest)},'pending',1.0000000000000002)`);
    else
      await db.run(sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at)
      VALUES('00000000-0000-4000-8000-000000000002.svg',3,${"b".repeat(64)},'pending',1.0000000000000002)`);
    const name = sql.raw(table);
    const predicate = table === "local_asset_manifest" ? sql`owner_id='other-owner'` : sql`1`;
    const rows = () =>
      db.all(sql`SELECT created_at,hex(created_at) AS text FROM ${name} WHERE ${predicate}`);
    const original = await rows();
    // SQLite builds differ in how many digits hex(REAL) renders. The values
    // differ even on builds where their text representations are identical.
    await db.run(
      sql.raw(`CREATE TRIGGER change_real AFTER UPDATE ON local_asset_manifest
      WHEN OLD.state='pending' AND NEW.state='retained' BEGIN
      UPDATE ${table} SET created_at=1.0000000000000004 ${table === "local_asset_manifest" ? "WHERE owner_id='other-owner'" : ""}; END`),
    );
    await expect(
      withTx(db, (tx) => confirmVerifiedAssetManifestInTx(tx, owner, pending.record.manifest)),
    ).rejects.toThrow("Image protection changed");
    expect(await rows()).toEqual(original);
  },
);

const collateralChanges = {
  "deleted owner": "DELETE FROM local_asset_manifest WHERE owner_id='other-owner'",
  "released owner":
    "UPDATE local_asset_manifest SET state='released',released_at=1,release_reason='Unreviewed' WHERE owner_id='other-owner'",
  "changed manifest":
    "UPDATE local_asset_manifest SET manifest='{\"version\":1,\"entries\":[]}' WHERE owner_id='other-owner'",
  "renamed owner":
    "UPDATE local_asset_manifest SET owner_id='renamed-owner' WHERE owner_id='other-owner'",
  "changed owner time":
    "UPDATE local_asset_manifest SET created_at=9007199254740994 WHERE owner_id='other-owner'",
  "added owner":
    "INSERT INTO local_asset_manifest(owner_kind,owner_id,manifest,state,created_at) VALUES('transfer','new-owner','{\"version\":1,\"entries\":[]}','pending',1)",
  "deleted upload": "DELETE FROM local_image_upload",
  "abandoned upload":
    "UPDATE local_image_upload SET state='abandoned',abandoned_at=1,abandon_reason='Unreviewed'",
  "changed upload identity": "UPDATE local_image_upload SET sha256=printf('%064d',0)",
  "changed upload time": "UPDATE local_image_upload SET created_at=9007199254740994",
};

for (const stage of ["reservation", "retention", "release"] as const) {
  it.each(Object.entries(collateralChanges))(
    `preserves other image protection after ${stage} triggers cause %s`,
    async (_change, mutation) => {
      const db = await createTestDB();
      await db.insert(namespaceTable).values({ id: "n", name: "Original" });
      const pending =
        stage === "reservation" ? null : await reserveAssetManifest(db, owner, manifest);
      // Other records may contain timestamps that must never pass through a JS number or Date.
      await db.run(sql`INSERT INTO local_asset_manifest(owner_kind,owner_id,manifest,state,created_at)
        VALUES('transfer','other-owner',${JSON.stringify(manifest)},'pending',9007199254740993)`);
      await db.run(sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at)
        VALUES('00000000-0000-4000-8000-000000000002.svg',3,${"b".repeat(64)},'pending',9007199254740993)`);
      const before = await snapshot(db);
      const uploads = () =>
        db.all(sql`SELECT filename,state,sha256,CAST(created_at AS TEXT) AS created,
        CAST(abandoned_at AS TEXT) AS abandoned,abandon_reason AS reason FROM local_image_upload`);
      const originalUploads = await uploads();
      const event = stage === "reservation" ? "INSERT" : "UPDATE";
      const condition =
        stage === "reservation"
          ? "NEW.owner_id='reviewed-owner'"
          : stage === "retention"
            ? "OLD.state='pending' AND NEW.state='retained'"
            : "OLD.state!='released' AND NEW.state='released'";
      await db.run(
        sql.raw(`CREATE TRIGGER alter_other_protection AFTER ${event} ON local_asset_manifest
        WHEN ${condition} BEGIN ${mutation}; END`),
      );
      await expect(
        withTx(db, async (tx) => {
          await tx.update(namespaceTable).set({ name: "Uncommitted publication" });
          if (stage === "reservation") await reserveAssetManifestInTx(tx, owner, manifest);
          else if (stage === "retention")
            await confirmVerifiedAssetManifestInTx(tx, owner, pending!.record.manifest);
          else await releaseAssetManifestInTx(tx, owner, "Reviewed release");
        }),
      ).rejects.toThrow("Image protection changed");
      expect(await snapshot(db)).toEqual(before);
      expect(await uploads()).toEqual(originalUploads);
      expect((await db.select().from(namespaceTable))[0].name).toBe("Original");
    },
  );
}

for (const stage of ["reservation", "retention", "release"] as const) {
  it.each(Object.entries(changes[stage]))(
    `rolls back ${stage} and dependent writes after changed %s receipt`,
    async (_field, assignment) => {
      const db = await createTestDB();
      await db.insert(namespaceTable).values({ id: "n", name: "Original" });
      const pending =
        stage === "reservation" ? null : await reserveAssetManifest(db, owner, manifest);
      const before = await snapshot(db);
      await db.run(sql`CREATE TABLE publication_audit(value TEXT)`);
      const event = stage === "reservation" ? "INSERT" : "UPDATE";
      const condition =
        stage === "reservation"
          ? "1"
          : stage === "retention"
            ? "OLD.state='pending' AND NEW.state='retained'"
            : "OLD.state!='released' AND NEW.state='released'";
      const mutation =
        assignment === null
          ? "DELETE FROM local_asset_manifest WHERE owner_kind=NEW.owner_kind AND owner_id=NEW.owner_id"
          : `UPDATE local_asset_manifest SET ${assignment} WHERE owner_kind=NEW.owner_kind AND owner_id=NEW.owner_id`;
      await db.run(
        sql.raw(`CREATE TRIGGER alter_publication AFTER ${event} ON local_asset_manifest
        WHEN ${condition} BEGIN INSERT INTO publication_audit VALUES('changed'); ${mutation}; END`),
      );
      await expect(
        withTx(db, async (tx) => {
          await tx.update(namespaceTable).set({ name: "Uncommitted publication" });
          if (stage === "reservation") await reserveAssetManifestInTx(tx, owner, manifest);
          else if (stage === "retention")
            await confirmVerifiedAssetManifestInTx(tx, owner, pending!.record.manifest);
          else await releaseAssetManifestInTx(tx, owner, "Reviewed release");
        }),
      ).rejects.toThrow("Asset manifest publication changed or is missing");
      expect(await snapshot(db)).toEqual(before);
      expect((await db.select().from(namespaceTable))[0].name).toBe("Original");
      expect(await db.all(sql`SELECT value FROM publication_audit`)).toEqual([]);
    },
  );
}
