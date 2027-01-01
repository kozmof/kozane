import { fixture, count } from "../../test-utils/action-history-recovery-staging.js";
import { unloggedSharedWrite } from "../../test-utils/unlogged-shared-write.js";
import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { sql } from "drizzle-orm";
import { createTestDB } from "../../test-utils/db.js";
import { inspectAssetManifest } from "../../db/api/asset-manifest.js";
import * as installations from "./recovery-bundle-installation.js";
import * as artifacts from "./staged-recovery-bundle.js";
import { stageRegisteredActionHistoryRecoveryBundle as stage } from "./action-history-recovery-staging.js";
import {
  installStagedRecoveryActionHistory,
  installStagedRecoveryMaterialization,
  verifyStagedRecoveryActivation,
  blockStagedRecoveryWrites,
  activateStagedRecoveryEpoch,
} from "./recovery-action-history-installation.js";

it.each([
  "localMaxBytes",
  "sharedMaxBytes",
  "executionMaxBytes",
  "actionMaxBytes",
  "actionArchiveMaxBytes",
  "runArchiveMaxBytes",
  "assetMaxBytes",
  "runAssetMaxBytes",
  "maxBytes",
] as const)("refuses a small %s before destination mutation", async (limit) => {
  const f = await fixture("complete", false);
  await expect(stage({ ...f.options, [limit]: f.options[limit] - 1 })).rejects.toThrow("limit");
  expect(f.validate).not.toHaveBeenCalled();
  expect(await count(f.destination, "card")).toBe(0);
  expect(existsSync(join(f.destinationRoot, ".kozane"))).toBe(false);
});
it("requires an explicit mode and matching receiving identity before source reads", async () => {
  const f = await fixture("complete", false);
  await expect(stage({ ...f.options, mode: undefined as any })).rejects.toThrow("explicit");
  await expect(
    stage({
      ...f.options,
      destinationExpected: { ...f.options.destinationExpected, deviceId: "foreign" },
    }),
  ).rejects.toThrow("identity");
  await expect(
    stage({
      ...f.options,
      mode: "shared-only",
      destinationExpected: { ...f.options.destinationExpected, workspaceId: "foreign" },
    }),
  ).rejects.toThrow("identity");
  expect(f.validate).not.toHaveBeenCalled();
  expect(await count(f.destination, "card")).toBe(0);
});
it("refuses aliased databases or workspace roots before mutation", async () => {
  const f = await fixture("complete", false);
  await expect(stage({ ...f.options, destination: f.db })).rejects.toThrow("separate destination");
  await expect(stage({ ...f.options, destinationRoot: f.sourceRoot })).rejects.toThrow(
    "separate workspace",
  );
  expect(await count(f.destination, "card")).toBe(0);
});
it("refuses changed source catalogs before acknowledging a new staging result", async () => {
  const f = await fixture(),
    original = artifacts.loadStagedRecoveryBundle;
  vi.spyOn(artifacts, "loadStagedRecoveryBundle").mockImplementationOnce(async (options) => {
    const result = await original(options);
    await f.db.run(sql`DELETE FROM local_recovery_run_assets`);
    return result;
  });
  await expect(stage(f.options)).rejects.toThrow("binding changed");
  expect(existsSync(f.destinationIndex)).toBe(true);
  // Independently verified destination artifacts no longer need the source catalogs.
  expect((await stage(f.options)).changed).toBe(false);
  expect(await count(f.db, "local_recovery_run_assets")).toBe(0);
}, 120_000);
it("refuses damaged completed artifacts without falling back to row installation", async () => {
  const f = await fixture();
  await stage(f.options);
  await fs.rm(join(f.destinationRoot, f.catalog.entries[10].name));
  const local = vi.spyOn(installations, "installRegisteredRecoveryBundleLocalSnapshot"),
    shared = vi.spyOn(installations, "installRegisteredRecoveryBundleSharedSnapshot");
  await expect(stage(f.options)).rejects.toThrow();
  expect(local).not.toHaveBeenCalled();
  expect(shared).not.toHaveBeenCalled();
  expect((await inspectAssetManifest(f.destination, await f.owner())).record.state).toBe(
    "retained",
  );
}, 120_000);
it.each(["source", "destination"] as const)(
  "refuses the %s database as the validation factory result",
  async (kind) => {
    const f = await fixture();
    await expect(
      stage({
        ...f.options,
        createValidationDatabase: async () => (kind === "source" ? f.db : f.destination),
      }),
    ).rejects.toThrow("separate empty database");
    expect(await count(f.destination, "card")).toBe(0);
    expect(await count(f.destination, "local_recovery_installation")).toBe(0);
  },
);
it("stages shared-only artifacts with a WASM destination and WASM validation databases", async () => {
  const f = await fixture("shared-only"),
    { createTestDB: createWasm } =
      await import("../../../../../scripts/database-parity/node-db.js"),
    destination = (await createWasm()) as unknown as typeof f.destination,
    options = {
      ...f.options,
      destination,
      createValidationDatabase: async () => (await createWasm()) as unknown as typeof f.destination,
    };
  const result = await stage(options);
  expect(result.bundle.contents).toEqual(f.source.contents);
  expect(result.bundle.mode).toBe("shared-only");
  expect(await count(destination, "card")).toBe(2);
  expect(await count(destination, "taskspace_local")).toBe(0);
  expect((await stage(options)).changed).toBe(false);
}, 120_000);
it("restores canonical history from completed destination artifacts after the source is offline", async () => {
  const f = await fixture();
  await stage(f.options);
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  const options = { ...f.options, db: f.destination, root: f.destinationRoot },
    result = await installStagedRecoveryActionHistory(options);
  expect(result).toMatchObject({
    changed: true,
    actionCount: 4,
    executionCount: 6,
    rootIds: ["image-root", "unselected-image-root"],
  });
  expect(await count(f.destination, "action")).toBe(4);
  expect(
    (
      await f.destination.values(
        sql`SELECT CAST(seq AS TEXT) FROM sqlite_sequence WHERE name='action'`,
      )
    )[0][0],
  ).toBe("9007199254740996");
  expect((await installStagedRecoveryActionHistory(options)).changed).toBe(false);
  expect((await installStagedRecoveryMaterialization(options)).changed).toBe(true);
  expect(
    (await verifyStagedRecoveryActivation(options)).selection.effectSets.map((set) => set.id),
  ).toEqual(["later"]);
  await unloggedSharedWrite(
    f.destination,
    sql`UPDATE card SET content='Later receiving edit' WHERE id='retained'`,
  );
  await expect(verifyStagedRecoveryActivation(options)).rejects.toThrow();
  expect((await installStagedRecoveryMaterialization(options)).changed).toBe(false);
  expect((await stage(f.options)).changed).toBe(false);
}, 120_000);
it("refuses matching-byte staged file replacement during history validation before writing the ledger", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  f.validate.mockImplementationOnce(async () => {
    const bytes = await fs.readFile(f.destinationIndex);
    await fs.rename(f.destinationIndex, `${f.destinationIndex}.prior`);
    await fs.writeFile(f.destinationIndex, bytes);
    return createTestDB();
  });
  const options = { ...f.options, db: f.destination, root: f.destinationRoot };
  await expect(installStagedRecoveryActionHistory(options)).rejects.toThrow("identity changed");
  expect(await count(f.destination, "action")).toBe(0);
  expect((await installStagedRecoveryActionHistory(options)).changed).toBe(true);
}, 120_000);
it("blocks staged recovery writes across fresh processes and retains receiving observations", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  const options = { ...f.options, db: f.destination, root: f.destinationRoot };
  await installStagedRecoveryActionHistory(options);
  await installStagedRecoveryMaterialization(options);
  await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
  expect((await blockStagedRecoveryWrites(options)).changed).toBe(true);
  const script = `
    import assert from 'node:assert/strict';
    import {createClient} from '@libsql/client';
    const db=createClient({url:process.argv[1]});
    try {
      await db.execute('PRAGMA recursive_triggers=OFF');
      await db.execute('PRAGMA foreign_keys=OFF');
      const active=(await db.execute('SELECT 1 FROM recovery_epoch_activation')).rows.length;
      const selected=(await db.execute('SELECT CAST(position AS TEXT) AS position,effect_set_id FROM recovery_materialization ORDER BY position')).rows;
      assert.equal(selected.length,active?1:0);
      if(active){
        assert.equal(selected[0].effect_set_id,'later');
        await assert.rejects(db.execute('DELETE FROM recovery_materialization'),/append-only/);
        await assert.rejects(db.execute('UPDATE recovery_materialization SET position=1'),/append-only/);
        await assert.rejects(db.execute('INSERT INTO recovery_materialization SELECT 1,root_id,effect_set_id FROM recovery_materialization'),/publication ownership/);
      }
      const card = (await db.execute("SELECT content FROM card WHERE id='retained'")).rows;
      const mode = (await db.execute('SELECT mode FROM action_context')).rows;
      const blocked = {code:'SQLITE_CONSTRAINT',message:/Recovery writes are blocked|Enrolled workspace requires stamped capture or its owning maintenance boundary/};
      await assert.rejects(db.execute("UPDATE card SET content='Blocked' WHERE id='retained'"),blocked);
      await assert.rejects(db.execute("UPDATE action_context SET mode='restore'"),blocked);
      assert.deepEqual((await db.execute("SELECT content FROM card WHERE id='retained'")).rows,card);
      assert.deepEqual((await db.execute('SELECT mode FROM action_context')).rows,mode);
      await db.execute("INSERT OR REPLACE INTO taskspace_local VALUES('receiving-observation','local/later','workspace_relative',9007199254740995)");
      assert.equal((await db.execute("SELECT CAST(last_seen_at AS TEXT) AS observation FROM taskspace_local WHERE taskspace_id='receiving-observation'")).rows[0].observation,'9007199254740995');
    } finally {db.close();}
  `;
  for (let attempt = 0; attempt < 2; attempt++)
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        script,
        `file:${join(f.destinationRoot, "destination.sqlite")}`,
      ],
      { stdio: "pipe", timeout: 30_000, killSignal: "SIGKILL" },
    );
  expect((await blockStagedRecoveryWrites(options)).changed).toBe(false);
  expect((await verifyStagedRecoveryActivation(options)).mode).toBe("shared-only");
  expect((await activateStagedRecoveryEpoch(options)).changed).toBe(true);
  execFileSync(
    process.execPath,
    ["--input-type=module", "-e", script, `file:${join(f.destinationRoot, "destination.sqlite")}`],
    { stdio: "pipe", timeout: 30_000, killSignal: "SIGKILL" },
  );
  expect((await activateStagedRecoveryEpoch(options)).changed).toBe(false);
}, 120_000);
it("refuses activation verification if protected image bytes change after the staged load", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  const options = { ...f.options, db: f.destination, root: f.destinationRoot };
  await installStagedRecoveryActionHistory(options);
  await installStagedRecoveryMaterialization(options);
  const read = async () =>
      (
        await f.destination.values(
          sql`SELECT descriptor,CAST(installed_at AS TEXT) FROM recovery_materialization_installation`,
        )
      ).map((row) => [row[0], row[1]]),
    before = await read(),
    original = artifacts.loadStagedRecoveryBundle,
    path = join(f.destinationRoot, f.catalog.entries[10].name);
  vi.spyOn(artifacts, "loadStagedRecoveryBundle").mockImplementationOnce(async (options) => {
    const result = await original(options);
    await fs.writeFile(path, "Changed image bytes");
    return result;
  });
  await expect(verifyStagedRecoveryActivation(options)).rejects.toThrow();
  expect(await read()).toEqual(before);
  await fs.writeFile(path, f.bytes[10]);
  expect((await verifyStagedRecoveryActivation(options)).mode).toBe("shared-only");
  vi.spyOn(artifacts, "loadStagedRecoveryBundle").mockImplementationOnce(async (options) => {
    const loaded = await original(options);
    await fs.writeFile(path, "Changed image bytes");
    return loaded;
  });
  await expect(blockStagedRecoveryWrites(options)).rejects.toThrow();
  expect(await count(f.destination, "recovery_write_block")).toBe(0);
  await fs.writeFile(path, f.bytes[10]);
  expect((await blockStagedRecoveryWrites(options)).changed).toBe(true);
  vi.spyOn(artifacts, "loadStagedRecoveryBundle").mockImplementationOnce(async (options) => {
    const loaded = await original(options);
    await fs.writeFile(path, "Changed image bytes");
    return loaded;
  });
  await expect(activateStagedRecoveryEpoch(options)).rejects.toThrow();
  expect(await count(f.destination, "recovery_epoch_activation")).toBe(0);
  await fs.writeFile(path, f.bytes[10]);
  expect((await activateStagedRecoveryEpoch(options)).changed).toBe(true);
}, 120_000);
it("rolls back initial bookkeeping after protected image bytes change during the staged load", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  const options = { ...f.options, db: f.destination, root: f.destinationRoot };
  await installStagedRecoveryActionHistory(options);
  const original = artifacts.loadStagedRecoveryBundle,
    path = join(f.destinationRoot, f.catalog.entries[10].name);
  vi.spyOn(artifacts, "loadStagedRecoveryBundle").mockImplementationOnce(async (options) => {
    const result = await original(options);
    await fs.writeFile(path, "Changed image bytes");
    return result;
  });
  await expect(installStagedRecoveryMaterialization(options)).rejects.toThrow();
  expect(await count(f.destination, "recovery_materialization_installation")).toBe(0);
  await fs.writeFile(path, f.bytes[10]);
  expect((await installStagedRecoveryMaterialization(options)).changed).toBe(true);
}, 120_000);
