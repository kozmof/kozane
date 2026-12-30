import { fixture, root } from "../../test-utils/action-history-recovery-bundle.js";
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
import { releaseAssetManifest, inspectAssetManifest } from "../../db/api/asset-manifest.js";
import { collectUnusedImages } from "./image-assets.js";
import * as archiveFiles from "./shared-recovery-action-archive-payload.js";
import * as bundleFiles from "./recovery-bundle.js";
import { saveRegisteredActionHistoryRecoveryBundle as save } from "./action-history-recovery-bundle.js";

it("assembles and reopens all eight canonical payloads without live source history and protects archived-only images", async () => {
  const f = await fixture(),
    saved = await save(f.options);
  expect((await f.db.values(sql`SELECT count(*) FROM action`))[0][0]).toBe(0);
  expect(saved.contents).toEqual(f.source.contents);
  expect(saved.publication.index).toEqual(f.source.bundle.index);
  expect(saved.publication.changed).toBe(true);
  expect(Object.values(saved.payloads).every((file) => file.changed)).toBe(true);
  expect(Object.isFrozen(saved.payloads)).toBe(true);
  expect((await inspectAssetManifest(f.db, f.prior)).record.state).toBe("pending");
  await releaseAssetManifest(f.db, f.prior, "Complete recovery bundle verified");
  await collectUnusedImages(root, f.db, Date.now() + 1000 * 60 * 60 * 24 * 100);
  for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 9, 10])
    expect(await fs.readFile(join(root, f.catalog.entries[index].name))).toEqual(f.bytes[index]);
  for (const index of [8, 11])
    expect(existsSync(join(root, f.catalog.entries[index].name))).toBe(false);
  expect((await bundleFiles.loadRegisteredRecoveryBundle(f.options)).contents).toEqual(
    f.source.contents,
  );
  const retried = await save(f.options);
  expect(retried.publication.changed).toBe(false);
  expect(Object.values(retried.payloads).every((file) => !file.changed)).toBe(true);
}, 120_000);
it("retains a completed four-file prefix after interruption and reuses it on a fresh retry", async () => {
  const f = await fixture(),
    failure = Error("Interrupted before archive publication");
  vi.spyOn(archiveFiles, "saveRegisteredSharedRecoveryActionArchivePayload").mockRejectedValueOnce(
    failure,
  );
  await expect(save(f.options)).rejects.toBe(failure);
  expect(existsSync(f.localPath)).toBe(true);
  expect(existsSync(f.indexPath)).toBe(false);
  expect((await inspectAssetManifest(f.db, f.prior)).record.state).toBe("pending");
  const retried = await save(f.options);
  for (const role of ["local", "shared", "executions", "actions"] as const)
    expect(retried.payloads[role].changed).toBe(false);
  expect(retried.payloads.actionArchive.changed).toBe(true);
  expect(retried.publication.changed).toBe(true);
}, 120_000);
it("preserves pending protection and a candidate index after final publication commit failure", async () => {
  const f = await fixture(),
    db = createDatabaseAdapter(new Proxy(f.db, {}), {
      read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
      write: (work) =>
        withTx(f.db, async (tx) => {
          const result = await work(tx);
          if ((result as any)?.index && "changed" in (result as object)) {
            await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
            await tx.run(
              sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
            );
            await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
          }
          return result;
        }),
    });
  await expect(save({ ...f.options, db })).rejects.toThrow();
  expect(existsSync(f.indexPath)).toBe(true);
  expect((await inspectAssetManifest(f.db, f.owner)).record.state).toBe("pending");
  await expect(bundleFiles.loadRegisteredRecoveryBundle(f.options)).rejects.toThrow("protection");
  const retried = await save(f.options);
  expect(retried.publication.changed).toBe(false);
  expect(Object.values(retried.payloads).every((file) => !file.changed)).toBe(true);
  expect((await inspectAssetManifest(f.db, f.owner)).record.state).toBe("retained");
}, 120_000);
it("returns no success after final revalidation fails while retaining a valid published candidate", async () => {
  const f = await fixture(),
    failure = Error("Final read failed");
  vi.spyOn(bundleFiles, "loadRegisteredRecoveryBundle").mockRejectedValueOnce(failure);
  await expect(save(f.options)).rejects.toBe(failure);
  expect(existsSync(f.indexPath)).toBe(true);
  expect((await inspectAssetManifest(f.db, f.owner)).record.state).toBe("retained");
  expect((await save(f.options)).publication.changed).toBe(false);
}, 120_000);
