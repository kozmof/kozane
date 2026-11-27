import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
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

async function snapshot(db: DB) {
  return db.all<{ value: string }>(sql`SELECT json_array(
    typeof(owner_kind),hex(owner_kind),typeof(owner_id),hex(owner_id),
    typeof(manifest),hex(manifest),typeof(state),hex(state),
    typeof(created_at),hex(created_at),typeof(verified_at),hex(verified_at),
    typeof(released_at),hex(released_at),typeof(release_reason),hex(release_reason)) AS value
    FROM local_asset_manifest ORDER BY owner_kind,owner_id`);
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
