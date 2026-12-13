import { beforeEach, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { withTx } from "../database.js";
import { createTestDB } from "../../test-utils/db.js";
import { createNamespace } from "./namespace.js";
import {
  cardTable,
  layerTable,
  partitionTable,
  localImageUploadTable,
  localAssetManifestTable,
} from "../schema.js";
import { completeImageUploadsInTx, pinnedImageNames, abandonedImageNames } from "./image-upload.js";

const history = "00000000-0000-4000-8000-000000000004.svg";
const abandoned = "00000000-0000-4000-8000-000000000005.svg";
const protectedManifest = JSON.stringify({
  version: 1,
  entries: [
    {
      name: ".kozane/assets/images/00000000-0000-4000-8000-000000000001.svg",
      byteLength: 3,
      sha256: "a".repeat(64),
    },
  ],
});

let db: Awaited<ReturnType<typeof createTestDB>>;
const first = "00000000-0000-4000-8000-000000000001.svg";
const second = "00000000-0000-4000-8000-000000000002.svg";
const pending = "00000000-0000-4000-8000-000000000003.svg";
let layerId: string;
let partitionId: string;
const reference = (id: string, filename: string) =>
  db
    .insert(cardTable)
    .values({ id, layerId, partitionId, content: "kozane-image:/api/images/" + filename });
const complete = () => withTx(db, completeImageUploadsInTx);
beforeEach(async () => {
  db = await createTestDB();
  await createNamespace({ db, name: "Main" });
  layerId = (await db.select().from(layerTable))[0].id;
  partitionId = (await db.select().from(partitionTable))[0].id;
  const installed = {
    byteLength: 3,
    sha256: "a".repeat(64),
    state: "installed" as const,
    createdAt: new Date(1000),
    installedAt: new Date(2000),
  };
  await db.insert(localImageUploadTable).values([
    { ...installed, filename: first },
    { ...installed, filename: second },
    { ...installed, filename: pending, state: "pending", installedAt: null },
  ]);
  await reference("first", first);
});

async function timestamps() {
  return (
    await db.values(sql`SELECT typeof(created_at),hex(created_at),
    CASE WHEN typeof(created_at)='real' THEN created_at ELSE NULL END,
    typeof(installed_at),hex(installed_at),
    CASE WHEN typeof(installed_at)='real' THEN installed_at ELSE NULL END
    FROM local_image_upload WHERE filename=${first}`)
  ).map((row) => Array.from(row));
}

it.each([
  "9007199254740993",
  "-9007199254740995",
  "9223372036854775807",
  "-9223372036854775808",
  "1.0000000000000002",
  "CAST(x'610062' AS TEXT)",
  "x'80ff00'",
  "CAST('1e999' AS REAL)",
])("preserves every other protection state without decoding timestamps %s", async (value) => {
  const timestamp = sql.raw(value);
  for (const state of ["pending", "retained", "released"] as const)
    await db.run(sql`INSERT INTO local_asset_manifest(owner_kind,owner_id,manifest,state,
      created_at,verified_at,released_at,release_reason) VALUES('baseline',${state},${protectedManifest},${state},
      ${timestamp},${state === "pending" ? sql`NULL` : timestamp},
      ${state === "released" ? timestamp : sql`NULL`},${state === "released" ? "Reviewed" : null})`);
  await db.run(sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,
    created_at,installed_at,completed_at) VALUES(${history},3,${"a".repeat(64)},'completed',
    ${timestamp},${timestamp},${timestamp})`);
  await db.run(sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,
    created_at,abandoned_at,abandon_reason,error) VALUES(${abandoned},3,${"a".repeat(64)},'abandoned',
    ${timestamp},${timestamp},'Reviewed','Original error')`);
  const state = async () => ({
    owners: (
      await db.values(sql`SELECT json_array(typeof(owner_kind),hex(owner_kind),typeof(owner_id),hex(owner_id),
      typeof(manifest),hex(manifest),typeof(state),hex(state),typeof(created_at),hex(created_at),
      typeof(verified_at),hex(verified_at),typeof(released_at),hex(released_at),typeof(release_reason),hex(release_reason)),
      CASE WHEN typeof(created_at)='real' THEN created_at END,
      CASE WHEN typeof(verified_at)='real' THEN verified_at END,
      CASE WHEN typeof(released_at)='real' THEN released_at END
      FROM local_asset_manifest ORDER BY owner_kind,owner_id`)
    ).map((row) => Array.from(row)),
    uploads: (
      await db.values(sql`SELECT json_array(typeof(filename),hex(filename),typeof(byte_length),hex(byte_length),
      typeof(sha256),hex(sha256),typeof(state),hex(state),typeof(created_at),hex(created_at),
      typeof(installed_at),hex(installed_at),typeof(completed_at),hex(completed_at),typeof(error),hex(error),
      typeof(abandoned_at),hex(abandoned_at),typeof(abandon_reason),hex(abandon_reason)),
      CASE WHEN typeof(created_at)='real' THEN created_at END,
      CASE WHEN typeof(installed_at)='real' THEN installed_at END,
      CASE WHEN typeof(completed_at)='real' THEN completed_at END,
      CASE WHEN typeof(abandoned_at)='real' THEN abandoned_at END
      FROM local_image_upload WHERE filename!=${first} ORDER BY filename`)
    ).map((row) => Array.from(row)),
  });
  const before = await state();
  await complete();
  expect(
    (
      await db
        .select({ state: localImageUploadTable.state })
        .from(localImageUploadTable)
        .where(eq(localImageUploadTable.filename, first))
    )[0].state,
  ).toBe("completed");
  expect(await state()).toEqual(before);
});

it("completes a large declared batch while preserving unselected protection", async () => {
  await db.run(sql`WITH RECURSIVE pins(n) AS (SELECT 100 UNION ALL SELECT n+1 FROM pins WHERE n<1199)
    INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at,installed_at)
    SELECT printf('00000000-0000-4000-8000-%012d.svg',n),3,${"a".repeat(64)},'installed',1,2 FROM pins`);
  await db.run(sql`WITH RECURSIVE pins(n) AS (SELECT 100 UNION ALL SELECT n+1 FROM pins WHERE n<1199)
    INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at)
    SELECT printf('batch-%d',n),${partitionId},${layerId},
      printf('kozane-image:/api/images/00000000-0000-4000-8000-%012d.svg',n),123,123 FROM pins`);
  await complete();
  expect(
    (
      await db.values(
        sql`SELECT state,count(*) FROM local_image_upload GROUP BY state ORDER BY state`,
      )
    ).map((row) => Array.from(row)),
  ).toEqual([
    ["completed", 1101],
    ["installed", 1],
    ["pending", 1],
  ]);
  expect(await withTx(db, pinnedImageNames)).toEqual(new Set([second, pending]));
});

it.each(
  Object.entries({
    "deleted manifest": "DELETE FROM local_asset_manifest",
    "released manifest":
      "UPDATE local_asset_manifest SET state='released',released_at=1,release_reason='Unreviewed'",
    "changed manifest": 'UPDATE local_asset_manifest SET manifest=\'{"version":1,"entries":[]}\'',
    "changed manifest time": "UPDATE local_asset_manifest SET created_at=9007199254740993",
    "changed manifest verification REAL time":
      "UPDATE local_asset_manifest SET verified_at=1.0000000000000004",
    "changed manifest release REAL time":
      "UPDATE local_asset_manifest SET released_at=1.0000000000000004",
    "added manifest":
      "INSERT INTO local_asset_manifest(owner_kind,owner_id,manifest,state,created_at) VALUES('transfer','added','{\"version\":1,\"entries\":[]}','pending',1)",
    "deleted completed upload": `DELETE FROM local_image_upload WHERE filename='${history}'`,
    "changed completed upload identity": `UPDATE local_image_upload SET sha256=printf('%064d',0) WHERE filename='${history}'`,
    "changed completed upload time": `UPDATE local_image_upload SET completed_at=9007199254740993 WHERE filename='${history}'`,
    "changed completed upload REAL time": `UPDATE local_image_upload SET completed_at=1.0000000000000004 WHERE filename='${history}'`,
    "deleted abandoned upload": `DELETE FROM local_image_upload WHERE filename='${abandoned}'`,
    "changed abandoned decision": `UPDATE local_image_upload SET abandon_reason='Changed decision' WHERE filename='${abandoned}'`,
    "changed abandoned error": `UPDATE local_image_upload SET error='Changed error' WHERE filename='${abandoned}'`,
    "changed abandoned time": `UPDATE local_image_upload SET abandoned_at=9007199254740993 WHERE filename='${abandoned}'`,
    "changed abandoned REAL time": `UPDATE local_image_upload SET abandoned_at=1.0000000000000004 WHERE filename='${abandoned}'`,
    "added pending upload":
      "INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at) VALUES('00000000-0000-4000-8000-000000000006.svg',3,printf('%064d',0),'pending',1)",
  }),
)("rolls back completion and card writes after %s", async (_change, mutation) => {
  await db.insert(localAssetManifestTable).values({
    ownerKind: "baseline",
    ownerId: "retained-history",
    manifest: protectedManifest,
    state: "pending",
    createdAt: new Date(1000),
  });
  await db.insert(localImageUploadTable).values([
    {
      filename: history,
      byteLength: 3,
      sha256: "a".repeat(64),
      state: "completed",
      createdAt: new Date(1000),
      installedAt: new Date(2000),
      completedAt: new Date(3000),
    },
    {
      filename: abandoned,
      byteLength: 3,
      sha256: "a".repeat(64),
      state: "abandoned",
      createdAt: new Date(1000),
      abandonedAt: new Date(2000),
      abandonReason: "Reviewed",
      error: "Original error",
    },
  ]);
  const state = async () => ({
    uploads: await db.select().from(localImageUploadTable),
    owners: await db.select().from(localAssetManifestTable),
    cards: await db.select().from(cardTable),
  });
  // Native SQLite can render adjacent REALs alike. Check all timestamp positions
  // that appear only in retained manifests and finished upload evidence.
  if (_change === "changed manifest verification REAL time")
    await db.run(
      sql`UPDATE local_asset_manifest SET state='retained',verified_at=1.0000000000000002`,
    );
  if (_change === "changed manifest release REAL time")
    await db.run(
      sql`UPDATE local_asset_manifest SET state='released',released_at=1.0000000000000002,release_reason='Reviewed'`,
    );
  if (_change === "changed completed upload REAL time")
    await db.run(
      sql`UPDATE local_image_upload SET completed_at=1.0000000000000002 WHERE filename=${history}`,
    );
  if (_change === "changed abandoned REAL time")
    await db.run(
      sql`UPDATE local_image_upload SET abandoned_at=1.0000000000000002 WHERE filename=${abandoned}`,
    );
  const before = await state();
  await db.run(
    sql.raw(`CREATE TRIGGER change_other_protection AFTER UPDATE ON local_image_upload
    WHEN OLD.state='installed' AND NEW.state='completed' BEGIN ${mutation}; END`),
  );
  await expect(
    withTx(db, async (tx) => {
      await tx.update(cardTable).set({ posX: 42 });
      await completeImageUploadsInTx(tx);
    }),
  ).rejects.toThrow("Image protection changed");
  expect(await state()).toEqual(before);
});

it.each([
  "9007199254740993",
  "-9007199254740995",
  "9223372036854775807",
  "-9223372036854775808",
  "1.0000000000000002",
  "CAST(x'610062' AS TEXT)",
  "x'80ff00'",
  "CAST('1e999' AS REAL)",
])("completes a linked pin without decoding or changing SQL timestamps %s", async (value) => {
  await db.run(
    sql.raw(`UPDATE local_image_upload SET created_at=${value},installed_at=${value}
  WHERE filename='${first}'`),
  );
  const before = await timestamps();
  await complete();
  expect(await timestamps()).toEqual(before);
  expect(
    (
      await db
        .select({ state: localImageUploadTable.state })
        .from(localImageUploadTable)
        .where(eq(localImageUploadTable.filename, first))
    )[0].state,
  ).toBe("completed");
  expect(
    (
      await db
        .select()
        .from(localImageUploadTable)
        .where(eq(localImageUploadTable.filename, second))
    )[0].state,
  ).toBe("installed");
});

it("verifies every receipt after the entire completion batch", async () => {
  await reference("second", second);
  const before = await db.select().from(localImageUploadTable);
  await db.run(
    sql.raw(`CREATE TRIGGER rewrite_earlier AFTER UPDATE ON local_image_upload
  WHEN NEW.filename='${second}' AND OLD.state='installed' AND NEW.state='completed'
  BEGIN UPDATE local_image_upload SET sha256=printf('%064d',0) WHERE filename='${first}'; END`),
  );
  await expect(complete()).rejects.toThrow("completion");
  expect(await db.select().from(localImageUploadTable)).toEqual(before);
});

it.each([
  "9223372036854775807",
  "-9223372036854775808",
  "1.0000000000000002",
  "CAST(x'610062' AS TEXT)",
  "x'80ff00'",
  "CAST('1e999' AS REAL)",
])("enumerates active and abandoned names without decoding timestamps %s", async (value) => {
  const abandoned = "00000000-0000-4000-8000-000000000004.svg";
  await db.run(sql`INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at,
    abandoned_at,abandon_reason,error) VALUES(${abandoned},3,${"b".repeat(64)},'abandoned',1,2,'Reviewed','Original error')`);
  await db.run(
    sql.raw(`UPDATE local_image_upload SET created_at=${value},
    installed_at=CASE WHEN installed_at IS NOT NULL THEN ${value} ELSE NULL END,
    abandoned_at=CASE WHEN abandoned_at IS NOT NULL THEN ${value} ELSE NULL END`),
  );
  expect(await withTx(db, pinnedImageNames)).toEqual(new Set([first, second, pending]));
  expect(await withTx(db, abandonedImageNames)).toEqual(new Set([abandoned]));
  const before = await timestamps();
  await complete();
  expect(await timestamps()).toEqual(before);
  expect(await withTx(db, pinnedImageNames)).toEqual(new Set([second, pending]));
  expect(await withTx(db, abandonedImageNames)).toEqual(new Set([abandoned]));
});

it.each(["statement", "commit"])(
  "rolls back a new card reference and upload completion after %s failure",
  async (failure) => {
    await db.delete(cardTable);
    const before = await db.select().from(localImageUploadTable);
    if (failure === "commit") {
      await db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
      await db.run(
        sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
    }
    let observed: string | undefined;
    await expect(
      withTx(db, async (tx) => {
        await tx.insert(cardTable).values({
          id: "new-reference",
          layerId,
          partitionId,
          content: "kozane-image:/api/images/" + first,
        });
        await completeImageUploadsInTx(tx);
        observed = (
          await tx
            .select({ state: localImageUploadTable.state })
            .from(localImageUploadTable)
            .where(eq(localImageUploadTable.filename, first))
        )[0]?.state;
        if (failure === "commit") await tx.run(sql`INSERT INTO deferred_child VALUES('missing')`);
        else throw new Error("Reference publication failed");
      }),
    ).rejects.toThrow();
    expect(observed).toBe("completed");
    expect(await db.select().from(cardTable)).toEqual([]);
    expect(await db.select().from(localImageUploadTable)).toEqual(before);
    expect(await withTx(db, pinnedImageNames)).toEqual(new Set([first, second, pending]));
  },
);

it.each(["delete", "replace"])(
  "refuses completion after a trigger changes the live card reference (%s)",
  async (change) => {
    const before = await db.select().from(localImageUploadTable);
    const cards = await db.select().from(cardTable);
    await db.run(
      sql.raw(`CREATE TRIGGER change_reference AFTER UPDATE ON local_image_upload
      WHEN OLD.state='installed' AND NEW.state='completed' BEGIN ${
        change === "delete"
          ? "DELETE FROM card WHERE id='first'"
          : `UPDATE card SET content='kozane-image:/api/images/${second}' WHERE id='first'`
      }; END`),
    );
    await expect(complete()).rejects.toThrow("completion");
    expect(await db.select().from(cardTable)).toEqual(cards);
    expect(await db.select().from(localImageUploadTable)).toEqual(before);
  },
);

it.each(["created_at", "installed_at"])("refuses changed %s REAL timestamp bits", async (field) => {
  await db.run(
    sql.raw(`UPDATE local_image_upload SET ${field}=1.0000000000000002 WHERE filename='${first}'`),
  );
  const before = await timestamps();
  await db.run(
    sql.raw(`CREATE TRIGGER rewrite_real AFTER UPDATE ON local_image_upload
  WHEN OLD.state='installed' AND NEW.state='completed'
  BEGIN UPDATE local_image_upload SET ${field}=1.0000000000000004 WHERE filename=NEW.filename; END`),
  );
  await expect(complete()).rejects.toThrow("completion");
  expect(await timestamps()).toEqual(before);
});

it("preserves a large imported pending pin set while completing a linked image", async () => {
  await db.run(
    sql.raw(`WITH RECURSIVE pins(n) AS (SELECT 100 UNION ALL SELECT n+1 FROM pins WHERE n<1199)
    INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at)
    SELECT printf('00000000-0000-4000-8000-%012d.svg',n),1,printf('%064d',0),'pending',1 FROM pins`),
  );
  const before = await db.values(
    sql`SELECT * FROM local_image_upload WHERE state='pending' ORDER BY filename`,
  );
  await complete();
  expect(
    await db.values(sql`SELECT * FROM local_image_upload WHERE state='pending' ORDER BY filename`),
  ).toEqual(before);
  expect(
    (
      await db
        .select({ state: localImageUploadTable.state })
        .from(localImageUploadTable)
        .where(eq(localImageUploadTable.filename, first))
    )[0].state,
  ).toBe("completed");
});

it("rolls back completion if a trigger introduces another referenced installation", async () => {
  const before = await db.select().from(localImageUploadTable);
  const cards = await db.select().from(cardTable);
  const late = "00000000-0000-4000-8000-000000000004.svg";
  await db.run(
    sql.raw(`CREATE TRIGGER extend_selection AFTER UPDATE ON local_image_upload
    WHEN OLD.state='installed' AND NEW.state='completed' BEGIN
    INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at,installed_at)
    VALUES('${late}',3,'${"a".repeat(64)}','installed',1,2);
    INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at)
    VALUES('late','${partitionId}','${layerId}','kozane-image:/api/images/${late}',123,123); END`),
  );
  await expect(complete()).rejects.toThrow("completion selection changed");
  expect(await db.select().from(localImageUploadTable)).toEqual(before);
  expect(await db.select().from(cardTable)).toEqual(cards);
});

it("leaves unreferenced installations and referenced pending pins protected", async () => {
  await reference("pending", pending);
  await complete();
  const rows = await db.select().from(localImageUploadTable);
  expect(rows.find((row) => row.filename === first)).toMatchObject({
    state: "completed",
    completedAt: expect.any(Date),
  });
  expect(rows.find((row) => row.filename === second)).toMatchObject({
    state: "installed",
    completedAt: null,
  });
  expect(rows.find((row) => row.filename === pending)).toMatchObject({
    state: "pending",
    installedAt: null,
  });
  const before = await db.select().from(localImageUploadTable);
  await complete();
  expect(await db.select().from(localImageUploadTable)).toEqual(before);
});
