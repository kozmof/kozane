import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { createTestDB } from "../../test-utils/db.js";
import { createNamespace } from "../../db/api/namespace.js";
import { releaseAssetManifest } from "../../db/api/asset-manifest.js";
import {
  localAssetManifestTable,
  localImageUploadTable,
  layerTable,
  partitionTable,
} from "../../db/schema.js";
import {
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DatabaseHandle,
} from "../../db/database.js";
import { imageDirectory, storeImage } from "./image-assets.js";
import { abandonImageUpload, recoverImageUpload } from "./image-upload-recovery.js";
import * as evidence from "./image-upload-evidence.js";

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
}));
let root: string;
let db: Awaited<ReturnType<typeof createTestDB>>;
const other = "00000000-0000-4000-8000-000000000001.svg";
const source = '<svg xmlns="http://www.w3.org/2000/svg"/>';
const bytes = new TextEncoder().encode(source);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const store = () => storeImage(root, db, "image.svg", bytes);
const state = async () => ({
  owners: await db.select().from(localAssetManifestTable),
  uploads: await db
    .select()
    .from(localImageUploadTable)
    .where(eq(localImageUploadTable.filename, other)),
});
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "kozane-upload-protection-"));
  db = await createTestDB(join(root, "db.sqlite"));
  await createNamespace({ db, name: "Protection" });
  await db.insert(localImageUploadTable).values({
    filename: other,
    byteLength: bytes.length,
    sha256,
    state: "pending",
    createdAt: new Date(1000),
    error: "Original error",
  });
  await db.insert(localAssetManifestTable).values({
    ownerKind: "baseline",
    ownerId: "other-owner",
    manifest: JSON.stringify({
      version: 1,
      entries: [{ name: `.kozane/assets/images/${other}`, byteLength: bytes.length, sha256 }],
    }),
    state: "pending",
    createdAt: new Date(1000),
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

const mutations = {
  "deleted owner": "DELETE FROM local_asset_manifest",
  "released owner":
    "UPDATE local_asset_manifest SET state='released',released_at=1,release_reason='Unreviewed'",
  "changed owner timestamp": "UPDATE local_asset_manifest SET created_at=9007199254740993",
  "deleted upload": `DELETE FROM local_image_upload WHERE filename='${other}'`,
  "abandoned upload": `UPDATE local_image_upload SET state='abandoned',abandoned_at=1,abandon_reason='Unreviewed' WHERE filename='${other}'`,
  "changed upload error": `UPDATE local_image_upload SET error='Changed error' WHERE filename='${other}'`,
};
for (const phase of ["reservation", "installation", "error", "recovery", "abandonment"] as const) {
  it.each(Object.entries(mutations))(
    `preserves other protection after ${phase} causes %s`,
    async (_change, mutation) => {
      let target: string | undefined;
      if (phase === "recovery" || phase === "abandonment") {
        target = (await store()).split("/").pop()!;
        if (phase === "recovery")
          await db.run(
            sql`UPDATE local_image_upload SET state='pending',installed_at=NULL WHERE filename=${target}`,
          );
      }
      const before = await state();
      const event = phase === "reservation" ? "INSERT" : "UPDATE";
      const condition =
        phase === "reservation"
          ? "1"
          : phase === "error"
            ? "OLD.error IS NULL AND NEW.error IS NOT NULL"
            : phase === "abandonment"
              ? "OLD.state!='abandoned' AND NEW.state='abandoned'"
              : "OLD.state='pending' AND NEW.state='installed'";
      await db.run(
        sql.raw(`CREATE TRIGGER change_other_protection AFTER ${event} ON local_image_upload
      WHEN NEW.filename!='${other}' AND ${condition} BEGIN ${mutation}; END`),
      );
      const links = vi.spyOn(fs, "link");
      if (phase === "error") links.mockRejectedValueOnce(new Error("Disk publication failed"));
      let failure: unknown;
      try {
        if (phase === "recovery") await recoverImageUpload(db, root, target!, true);
        else if (phase === "abandonment") await abandonImageUpload(db, target!, "Reviewed", true);
        else await store();
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(Error);
      const messages: string[] = [];
      for (let error = failure; error instanceof Error; error = error.cause)
        messages.push(error.message);
      expect(messages.some((message) => message.includes("Image protection changed"))).toBe(true);
      if (phase === "error") expect(failure).toBeInstanceOf(AggregateError);
      expect(await state()).toEqual(before);
      const targets = (await db.select().from(localImageUploadTable)).filter(
        (row) => row.filename !== other,
      );
      if (phase === "reservation") {
        expect(targets).toEqual([]);
        expect(existsSync(imageDirectory(root))).toBe(false);
      } else {
        expect(targets).toHaveLength(1);
        const record = targets[0];
        expect(record).toMatchObject({
          state: phase === "abandonment" ? "installed" : "pending",
          error: null,
        });
        const live = join(imageDirectory(root), record.filename);
        const temporary = join(imageDirectory(root), `.upload-${record.filename}`);
        expect(existsSync(live)).toBe(phase !== "error");
        expect(existsSync(temporary)).toBe(phase === "error");
        expect(await fs.readFile(phase === "error" ? temporary : live, "utf8")).toBe(source);
      }
      expect(links).toHaveBeenCalledTimes(phase === "installation" || phase === "error" ? 1 : 0);
    },
  );
}

it.each(["store", "error", "recovery", "abandonment"])(
  "preserves opaque unrelated timestamps during %s",
  async (phase) => {
    let target: string | undefined;
    if (phase === "recovery" || phase === "abandonment") {
      target = (await store()).split("/").pop()!;
      if (phase === "recovery")
        await db.run(
          sql`UPDATE local_image_upload SET state='pending',installed_at=NULL WHERE filename=${target}`,
        );
    }
    await db.run(
      sql`UPDATE local_image_upload SET created_at=9223372036854775807 WHERE filename=${other}`,
    );
    await db.run(sql`UPDATE local_asset_manifest SET created_at=x'80ff00'`);
    const opaque = async () => ({
      owners: (
        await db.values(
          sql`SELECT owner_kind,owner_id,state,manifest,typeof(created_at),hex(created_at) FROM local_asset_manifest`,
        )
      ).map((row) => Array.from(row)),
      uploads: (
        await db.values(
          sql`SELECT filename,state,error,typeof(created_at),hex(created_at) FROM local_image_upload WHERE filename=${other}`,
        )
      ).map((row) => Array.from(row)),
    });
    const before = await opaque();
    if (phase === "error") {
      vi.spyOn(fs, "link").mockRejectedValueOnce(new Error("Disk publication failed"));
      await expect(store()).rejects.toThrow("needs review");
    } else if (phase === "recovery") await recoverImageUpload(db, root, target!, true);
    else if (phase === "abandonment") await abandonImageUpload(db, target!, "Reviewed", true);
    else await store();
    expect(await opaque()).toEqual(before);
    const [record] = (
      await db
        .select({
          filename: localImageUploadTable.filename,
          state: localImageUploadTable.state,
          error: localImageUploadTable.error,
        })
        .from(localImageUploadTable)
    ).filter((row) => row.filename !== other);
    expect(record.state).toBe(
      phase === "abandonment" ? "abandoned" : phase === "error" ? "pending" : "installed",
    );
    if (phase === "error") expect(record.error).toContain("Disk publication failed");
  },
);

it.each(["read", "final-read", "installed-retry", "retry-intent", "retry-reference"])(
  "refuses changed recovery evidence during %s",
  async (phase) => {
    const target = (await store()).split("/").pop()!;
    if (phase === "read" || phase === "final-read")
      await db.run(
        sql`UPDATE local_image_upload SET state='pending',installed_at=NULL WHERE filename=${target}`,
      );
    const before = await state();
    const own = (await db.select().from(localImageUploadTable)).find(
      (row) => row.filename === target,
    )!;
    const [layer] = await db.select().from(layerTable);
    const [partition] = await db.select().from(partitionTable);
    let reads = 0;
    const inspect = evidence.inspectImageUpload;
    const wrapped = createDatabaseAdapter(new Proxy(db, {}), {
      read: (work) => withReadTx(db, (tx) => work(tx as unknown as DatabaseHandle)),
      write: (work) =>
        withTx(db, async (tx) => {
          vi.spyOn(evidence, "inspectImageUpload").mockImplementation(async (...args) => {
            const result = await inspect(...args);
            if (++reads === (phase === "final-read" ? 2 : 1)) {
              if (phase === "retry-intent")
                await tx.run(
                  sql`UPDATE local_image_upload SET created_at=created_at+1 WHERE filename=${target}`,
                );
              else if (phase === "retry-reference")
                await tx.run(
                  sql`INSERT INTO card(id,layer_id,partition_id,content,created_at,updated_at) VALUES('late',${layer.id},${partition.id},${"kozane-image:/api/images/" + target},123,123)`,
                );
              else
                await tx.run(
                  sql`UPDATE local_asset_manifest SET state='released',released_at=1,release_reason='Unreviewed'`,
                );
            }
            return result;
          });
          return work(tx);
        }),
    });
    await expect(recoverImageUpload(wrapped, root, target, true)).rejects.toThrow("changed");
    expect(reads).toBeGreaterThan(0);
    expect(await state()).toEqual(before);
    expect(
      (await db.select().from(localImageUploadTable)).find((row) => row.filename === target),
    ).toEqual(own);
    expect(await db.values(sql`SELECT id FROM card`)).toEqual([]);
    expect(await fs.readFile(join(imageDirectory(root), target), "utf8")).toBe(source);
  },
);

it("preserves a separate owner release committed after installation rollback", async () => {
  let writes = 0;
  const wrapped = createDatabaseAdapter(new Proxy(db, {}), {
    read: (work) => withReadTx(db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: async (work) => {
      const phase = ++writes;
      try {
        return await withTx(db, (tx) => work(tx));
      } catch (error) {
        if (phase === 2)
          await releaseAssetManifest(
            db,
            { kind: "baseline", id: "other-owner" },
            "Reviewed separately",
          );
        throw error;
      }
    },
  });
  const links = vi.spyOn(fs, "link").mockRejectedValueOnce(new Error("Disk publication failed"));
  await expect(storeImage(root, wrapped, "image.svg", bytes)).rejects.toThrow("needs review");
  expect(writes).toBe(3);
  expect(links).toHaveBeenCalledTimes(1);
  expect((await db.select().from(localAssetManifestTable))[0]).toMatchObject({
    state: "released",
    releaseReason: "Reviewed separately",
  });
  const target = (await db.select().from(localImageUploadTable)).find(
    (row) => row.filename !== other,
  )!;
  expect(target).toMatchObject({ state: "pending", error: "Error: Disk publication failed" });
  expect(await fs.readFile(join(imageDirectory(root), `.upload-${target.filename}`), "utf8")).toBe(
    source,
  );
});
