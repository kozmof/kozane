import {
  root,
  validationDatabase,
  fixture,
  count,
} from "../../test-utils/action-history-recovery-staging.js";
import { unloggedSharedWrite } from "../../test-utils/unlogged-shared-write.js";
import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import { inspectAssetManifest } from "../../db/api/asset-manifest.js";
import * as installations from "./recovery-bundle-installation.js";
import * as artifacts from "./staged-recovery-bundle.js";
import { stageRegisteredActionHistoryRecoveryBundle as stage } from "./action-history-recovery-staging.js";
import { collectUnusedImages } from "./image-assets.js";

it("isolates prepared source catalogs, published files and payloads between fixture copies", async () => {
  const first = await fixture();
  await first.db.run(
    sql`INSERT INTO taskspace_local VALUES('private-observation','local/private','workspace_relative',1)`,
  );
  await fs.writeFile(first.sourceLocal, "Changed first source");
  await fs.writeFile(join(first.sourceRoot, first.catalog.entries[0].name), "Changed first image");
  Reflect.set(first.options.expected, "deviceId", "private-device");
  first.bytes[0].fill(0);

  const second = await fixture("complete", true, join(root, "second"));
  expect(await count(second.db, "taskspace_local")).toBe(0);
  expect(second.options.expected.deviceId).toBe("device");
  expect(JSON.parse(await fs.readFile(second.sourceLocal, "utf8"))).toEqual(
    second.source.contents.localSnapshot,
  );
  expect(await fs.readFile(join(second.sourceRoot, second.catalog.entries[0].name))).toEqual(
    second.bytes[0],
  );
  expect(await fs.readFile(first.sourceLocal, "utf8")).toBe("Changed first source");
  expect(await count(second.destination, "card")).toBe(0);

  const unpublished = await fixture("complete", false, join(root, "unpublished"));
  expect(existsSync(unpublished.sourceLocal)).toBe(false);
  expect(await count(unpublished.db, "local_recovery_checkpoint")).toBe(1);
});

it.each(["complete", "shared-only"] as const)(
  "stages canonical %s rows, all required images and nine artifacts",
  async (mode) => {
    const f = await fixture(mode),
      result = await stage(f.options);
    expect(result).toMatchObject({
      localChanged: mode === "complete",
      sharedChanged: true,
      imagesChanged: true,
      artifactsChanged: true,
      changed: true,
    });
    expect(result.bundle.contents).toEqual(f.source.contents);
    expect(result.bundle.mode).toBe(mode);
    expect(result.bundle.destinationIdentity).toEqual(f.options.destinationExpected);
    expect(await count(f.destination, "action")).toBe(0);
    expect(await count(f.destination, "card")).toBe(2);
    expect(
      (
        await f.destination.values(
          sql`SELECT CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card WHERE id='retained'`,
        )
      )[0],
    ).toMatchObject({ 0: "9223372036854775807", 1: "-9223372036854775808" });
    expect(await count(f.destination, "local_recovery_installation")).toBe(
      mode === "complete" ? 1 : 0,
    );
    expect(await count(f.destination, "shared_recovery_installation")).toBe(
      mode === "complete" ? 1 : 0,
    );
    expect(await count(f.destination, "shared_only_recovery_installation")).toBe(
      mode === "shared-only" ? 1 : 0,
    );
    expect(await count(f.destination, "taskspace_local")).toBe(mode === "complete" ? 1 : 0);
    expect(await count(f.destination, "local_image_upload")).toBe(mode === "complete" ? 1 : 0);
    expect(await count(f.destination, "local_recovery_checkpoint")).toBe(0);
    expect((await inspectAssetManifest(f.destination, result.bundle.owner)).record.state).toBe(
      "retained",
    );
    expect((await inspectAssetManifest(f.db, f.prior)).record.state).toBe("pending");
    await collectUnusedImages(
      f.destinationRoot,
      f.destination,
      Date.now() + 1000 * 60 * 60 * 24 * 100,
    );
    for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 9, 10])
      expect(await fs.readFile(join(f.destinationRoot, f.catalog.entries[index].name))).toEqual(
        f.bytes[index],
      );
    expect(
      (await fs.readdir(join(f.destinationRoot, ".kozane", "recovery", "staged-bundles"))).filter(
        (name) => name.endsWith(".json"),
      ),
    ).toHaveLength(9);
  },
  120_000,
);
it("revalidates completed artifacts without source access and preserves later receiving edits", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  await unloggedSharedWrite(
    f.destination,
    sql`UPDATE card SET content='Later receiving edit' WHERE id='retained'`,
  );
  await f.destination.run(
    sql`INSERT INTO taskspace_local VALUES('later','receiving/path','workspace_relative',9007199254740995)`,
  );
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  const read = vi.fn(async () => {
      throw Error("Source is offline");
    }),
    write = vi.fn(async () => {
      throw Error("Source is offline");
    }),
    unavailable = createDatabaseAdapter(new Proxy(f.db, {}), { read, write });
  const result = await stage({ ...f.options, db: unavailable });
  expect(result).toMatchObject({
    localChanged: false,
    sharedChanged: false,
    imagesChanged: false,
    artifactsChanged: false,
    changed: false,
  });
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(
    (await f.destination.values(sql`SELECT content FROM card WHERE id='retained'`))[0][0],
  ).toBe("Later receiving edit");
  expect(
    (
      await f.destination.values(
        sql`SELECT path,CAST(last_seen_at AS TEXT) FROM taskspace_local WHERE taskspace_id='later'`,
      )
    )[0],
  ).toMatchObject({ 0: "receiving/path", 1: "9007199254740995" });
}, 120_000);
it("resumes after local staging without replaying later local observations", async () => {
  const f = await fixture(),
    failure = Error("Shared staging interrupted");
  vi.spyOn(installations, "installRegisteredRecoveryBundleSharedSnapshot").mockRejectedValueOnce(
    failure,
  );
  await expect(stage(f.options)).rejects.toBe(failure);
  expect(await count(f.destination, "local_recovery_installation")).toBe(1);
  expect(await count(f.destination, "shared_recovery_installation")).toBe(0);
  expect(await count(f.destination, "card")).toBe(0);
  await f.destination.run(
    sql`UPDATE taskspace_local SET path='later/local',last_seen_at=9007199254740995`,
  );
  const result = await stage(f.options);
  expect(result.localChanged).toBe(false);
  expect(result.sharedChanged).toBe(true);
  expect(
    (
      await f.destination.values(sql`SELECT path,CAST(last_seen_at AS TEXT) FROM taskspace_local`)
    )[0],
  ).toMatchObject({ 0: "later/local", 1: "9007199254740995" });
}, 120_000);
it("keeps staged rows and pending pins after an image conflict and resumes after explicit review", async () => {
  const f = await fixture(),
    path = join(f.destinationRoot, f.catalog.entries[0].name);
  await fs.mkdir(join(f.destinationRoot, ".kozane", "assets", "images"), { recursive: true });
  await fs.writeFile(path, "Conflicting bytes");
  await expect(stage(f.options)).rejects.toThrow();
  expect(await count(f.destination, "card")).toBe(2);
  expect((await inspectAssetManifest(f.destination, await f.owner())).record.state).toBe("pending");
  expect(await fs.readFile(path, "utf8")).toBe("Conflicting bytes");
  expect(existsSync(f.destinationIndex)).toBe(false);
  await fs.rm(path);
  const result = await stage(f.options);
  expect(result.localChanged).toBe(false);
  expect(result.sharedChanged).toBe(false);
  expect(result.imagesChanged).toBe(true);
  expect(result.artifactsChanged).toBe(true);
}, 120_000);
it("accepts a freshly verified completed artifact set after its earlier retention commit failed", async () => {
  const f = await fixture();
  let failed = false;
  const destination = createDatabaseAdapter(new Proxy(f.destination, {}), {
    read: (work) => withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.destination, async (tx) => {
        const result = await work(tx);
        if ((result as any)?.index && (result as any)?.copied === 9) {
          failed = true;
          await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
          await tx.run(
            sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
          );
          await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
        }
        return result;
      }),
  });
  await expect(stage({ ...f.options, destination })).rejects.toThrow();
  expect(failed).toBe(true);
  expect(existsSync(f.destinationIndex)).toBe(true);
  expect((await inspectAssetManifest(f.destination, await f.owner())).record.state).toBe(
    "retained",
  );
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  expect((await stage(f.options)).changed).toBe(false);
}, 120_000);
it("withholds success after final staged verification fails and verifies the completed retry", async () => {
  const f = await fixture(),
    failure = Error("Final staged verification failed");
  vi.spyOn(artifacts, "loadStagedRecoveryBundle").mockRejectedValueOnce(failure);
  await expect(stage(f.options)).rejects.toBe(failure);
  expect(existsSync(f.destinationIndex)).toBe(true);
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  expect((await stage(f.options)).changed).toBe(false);
}, 120_000);
it("refuses matching-byte source replacement between durable row stages", async () => {
  const f = await fixture(),
    original = installations.installRegisteredRecoveryBundleSharedSnapshot;
  vi.spyOn(installations, "installRegisteredRecoveryBundleSharedSnapshot").mockImplementationOnce(
    async (options) => {
      const bytes = await fs.readFile(f.sourceLocal);
      await fs.rename(f.sourceLocal, `${f.sourceLocal}.prior`);
      await fs.writeFile(f.sourceLocal, bytes);
      return original(options);
    },
  );
  await expect(stage(f.options)).rejects.toThrow("identity changed");
  expect(existsSync(f.destinationIndex)).toBe(false);
  expect(await count(f.destination, "local_recovery_installation")).toBe(1);
  await unloggedSharedWrite(
    f.destination,
    sql`UPDATE card SET content='Later edit' WHERE id='retained'`,
  );
  const result = await stage(f.options);
  expect(result.localChanged).toBe(false);
  expect(result.sharedChanged).toBe(false);
  expect(
    (await f.destination.values(sql`SELECT content FROM card WHERE id='retained'`))[0][0],
  ).toBe("Later edit");
}, 120_000);
it("owns mode, both identities, roots and callbacks before validation yields", async () => {
  const f = await fixture(),
    options = {
      ...f.options,
      checkpoint: structuredClone(f.options.checkpoint),
      expected: { ...f.options.expected },
      destinationExpected: { ...f.options.destinationExpected },
    };
  const sourceFactory = options.createValidationDatabase;
  options.createValidationDatabase = vi.fn(async () => {
    options.mode = "shared-only";
    options.destinationRoot = join(root, "redirected");
    options.destinationExpected.deviceId = "changed";
    options.expected.deviceId = "changed";
    (options.checkpoint as { sha256: string }).sha256 = "f".repeat(64);
    return sourceFactory();
  });
  const result = await stage(options);
  expect(result.bundle.mode).toBe("complete");
  expect(result.bundle.destinationIdentity).toEqual(f.options.destinationExpected);
  expect(existsSync(join(root, "redirected"))).toBe(false);
}, 120_000);
it("refuses source directory replacement during validation without installing destination rows", async () => {
  const f = await fixture(),
    directory = join(f.sourceRoot, ".kozane", "recovery");
  f.validate.mockImplementationOnce(async () => {
    await fs.rename(directory, `${directory}.prior`);
    await fs.mkdir(directory);
    return validationDatabase();
  });
  await expect(stage(f.options)).rejects.toThrow("directory changed");
  expect(await count(f.destination, "local_recovery_installation")).toBe(0);
  expect(await count(f.destination, "card")).toBe(0);
}, 120_000);
it("refuses temporary destination artifacts before installing rows or image pins", async () => {
  const f = await fixture(),
    directory = join(f.destinationRoot, ".kozane", "recovery", "staged-bundles"),
    pending = join(directory, `.pending-${f.source.assets.runAssets.checkpoint.sha256}.json`);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(pending, "Interrupted evidence");
  await expect(stage(f.options)).rejects.toThrow("needs review");
  expect(await count(f.destination, "card")).toBe(0);
  expect(await count(f.destination, "local_asset_manifest")).toBe(0);
  expect(await fs.readFile(pending, "utf8")).toBe("Interrupted evidence");
});
