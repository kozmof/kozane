import { afterEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import { openDb } from "../../db/client.js";
import { migrateNodeDatabase } from "../../db/tx.js";
import {
  stageActionWorkspaceInitialization as stage,
  prepareActionWorkspaceBaseline as prepare,
  activateActionWorkspaceBaseline as activate,
  repairActionWorkspaceInitialization as repair,
  inspectActionWorkspaceTransition as inspect,
} from "../../../../core/src/actions/workspace-maintenance.js";
import { failedCommit, afterStatement } from "../../test-utils/workspace-maintenance-fixture.js";
import { openCapturedWorkspace } from "../../test-utils/captured-workspace.js";
import {
  withReadTx,
  withTx,
  createDatabaseAdapter,
  type DB,
  type DatabaseHandle,
} from "../../../../core/src/database.js";
import { buildAssetManifest } from "../../../../core/src/actions/asset-manifest.js";
import { inspectAssetManifest, releaseAssetManifest } from "../../db/api/asset-manifest.js";
import { collectUnusedImages, imageDirectory, readImage } from "./image-assets.js";

vi.setConfig({ testTimeout: 30_000 });
const roots: string[] = [],
  handles: Awaited<ReturnType<typeof openDb>>[] = [];
const identity = {
  id: "initial-enable",
  identity: { workspaceId: "workspace", deviceId: "device", epochId: "first-active" },
};
const repairing = { ...identity, repair: "inventories" as const };
async function open(path: string) {
  const handle = await openDb(path);
  handles.push(handle);
  return handle;
}
const factory = async () => (await open(":memory:")).db as unknown as DB;
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const handle of handles.splice(0)) handle.close();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
async function fixture() {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  const root = await fs.mkdtemp(join(tmpdir(), "kozane-initial-capture-"));
  roots.push(root);
  const path = `file:${join(root, "db.sqlite")}`,
    handle = await open(path),
    db = handle.db,
    core = db as unknown as DB;
  await migrateNodeDatabase(db, { migrationsFolder: resolve("drizzle") });
  const filename = "00000000-0000-4000-8000-000000000001.svg",
    name = ".kozane/assets/images/" + filename,
    data = new TextEncoder().encode("<svg><text>initial</text></svg>");
  await fs.mkdir(imageDirectory(root), { recursive: true });
  await fs.writeFile(join(root, name), data);
  const read = (name: string) => readImage(root, name.split("/").pop()!);
  const catalog = await buildAssetManifest([name], read);
  await db.run(sql`INSERT INTO namespace(id,name,is_default) VALUES('n','Main',1)`);
  await db.run(sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l','n','Base',1)`);
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','Inbox',1)`,
  );
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('seeded','p','l',${"kozane-image:/api/images/" + filename},123,123)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','local/retained','workspace_relative',9007199254740993)`,
  );
  return { root, path, handle, db, core, name, data, read, catalog };
}
async function seedInitialRepair(db: DB) {
  await db.run(sql`INSERT INTO inventory(id,namespace_id,name) VALUES('i','n','Box')`);
  const trigger = (
    await db.values(sql`SELECT sql FROM sqlite_schema WHERE name='card_inventory_pair_update'`)
  )[0][0];
  await db.run(sql`DROP TRIGGER card_inventory_pair_update`);
  await db.run(sql`UPDATE card SET inventory_id='i' WHERE id='seeded'`);
  await db.run(sql.raw(String(trigger)));
}
it.each(["preparation", "activation"] as const)(
  "inspects a consistent snapshot while another connection commits %s",
  async (phase) => {
    const f = await fixture(),
      staged = await stage(f.core, identity, f.catalog);
    if (phase === "activation") await prepare(f.core, staged.request, factory, f.catalog, f.read);
    const other = await open(f.path);
    const write = vi.fn(async () => {
      throw Error("Inspection must not write");
    });
    const wrapped = createDatabaseAdapter(new Proxy(f.core, {}), {
      read: (work) =>
        withReadTx(f.core, async (tx) => {
          await tx.values(sql`SELECT candidate FROM action_workspace_transition`);
          if (phase === "preparation")
            await prepare(other.db as unknown as DB, staged.request, factory, f.catalog, f.read);
          else await activate(other.db as unknown as DB, staged.request, f.read);
          return work(tx as unknown as DatabaseHandle);
        }),
      write,
    });
    expect((await inspect(wrapped, staged.request)).phase).toBe(
      phase === "preparation" ? "validation-pending" : "activation-pending",
    );
    expect((await inspect(f.core, staged.request)).phase).toBe(
      phase === "preparation" ? "activation-pending" : "active",
    );
    expect(write).not.toHaveBeenCalled();
  },
);

it("inspects a prepared initialization without reading missing image bytes or activating writes", async () => {
  const f = await fixture(),
    staged = await stage(f.core, identity, f.catalog);
  const prepared = await prepare(f.core, staged.request, factory, f.catalog, f.read);
  await fs.unlink(join(f.root, f.name));
  const current = await inspect(f.core, staged.request);
  expect(current.phase).toBe("activation-pending");
  expect(current.baseline).toEqual(prepared.baseline);
  await expect(activate(f.core, staged.request, f.read)).rejects.toThrow();
  await expect(f.db.run(sql`INSERT INTO scope VALUES('raw','unstamped')`)).rejects.toThrow();
});

it.each([false, true])(
  "resumes explicit repair after restart with failed commit=%s and never repeats a committed batch",
  async (fail) => {
    const f = await fixture();
    await seedInitialRepair(f.core);
    const staged = await stage(f.core, repairing, f.catalog);
    const clocks = await f.db.values(
      sql`SELECT CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card`,
    );
    if (fail) {
      await expect(repair(failedCommit(f.core), staged.request)).rejects.toThrow("Commit refused");
      expect(
        (await f.db.values(sql`SELECT next_batch FROM action_workspace_transition`))[0][0],
      ).toBe(0);
    }
    await repair(f.core, staged.request);
    f.handle.close();
    const reopened = await open(f.path),
      core = reopened.db as unknown as DB;
    expect((await repair(core, staged.request)).changed).toBe(false);
    expect(
      (await reopened.db.values(sql`SELECT next_batch FROM action_workspace_transition`))[0][0],
    ).toBe(1);
    await prepare(core, staged.request, factory, f.catalog, f.read);
    await activate(core, staged.request, f.read);
    expect(
      await reopened.db.values(
        sql`SELECT CAST(created_at AS TEXT),CAST(updated_at AS TEXT) FROM card`,
      ),
    ).toEqual(clocks);
    expect(await reopened.db.values(sql`SELECT * FROM action`)).toEqual([]);
    await (await openCapturedWorkspace(core)).verify();
  },
);

it("resumes staged and prepared initialization across reopen without recapturing source rows", async () => {
  const f = await fixture(),
    staged = await stage(f.core, identity, f.catalog);
  const source = (await f.db.values(sql`SELECT source FROM action_workspace_transition`))[0][0];
  f.handle.close();
  const pending = await open(f.path),
    core = pending.db as unknown as DB;
  expect((await stage(core, identity, f.catalog)).changed).toBe(false);
  await expect(
    prepare(
      core,
      staged.request,
      async () => {
        throw Error("Validation interrupted");
      },
      f.catalog,
      f.read,
    ),
  ).rejects.toThrow("Validation interrupted");
  await expect(pending.db.run(sql`UPDATE card SET content='Raw'`)).rejects.toThrow();
  await prepare(core, staged.request, factory, f.catalog, f.read);
  pending.close();
  const ready = await open(f.path),
    reopened = ready.db as unknown as DB;
  expect((await ready.db.values(sql`SELECT source FROM action_workspace_transition`))[0][0]).toBe(
    source,
  );
  await activate(reopened, staged.request, f.read);
  expect((await inspect(reopened, staged.request)).phase).toBe("active");
  expect(
    (await ready.db.values(sql`SELECT CAST(last_seen_at AS TEXT) FROM taskspace_local`))[0][0],
  ).toBe("9007199254740993");
});

it.each(["candidate", "activation"] as const)(
  "keeps protection and resumes after failed %s commit",
  async (phase) => {
    const f = await fixture(),
      staged = await stage(f.core, identity, f.catalog);
    const wrapped = createDatabaseAdapter(new Proxy(f.core, {}), {
      read: (work) => withReadTx(f.core, (tx) => work(tx as unknown as DatabaseHandle)),
      write: (work) =>
        withTx(f.core, async (tx) => {
          const result = await work(tx);
          if (
            phase === "activation" ||
            (result &&
              typeof result === "object" &&
              "phase" in result &&
              result.phase === "prepared")
          )
            throw Error("Publication refused");
          return result;
        }),
    });
    if (phase === "candidate")
      await expect(prepare(wrapped, staged.request, factory, f.catalog, f.read)).rejects.toThrow(
        "Publication refused",
      );
    else {
      await prepare(f.core, staged.request, factory, f.catalog, f.read);
      await expect(activate(wrapped, staged.request, f.read)).rejects.toThrow(
        "Publication refused",
      );
    }
    f.handle.close();
    const resumed = await open(f.path),
      core = resumed.db as unknown as DB;
    await expect(resumed.db.run(sql`UPDATE card SET content='Raw'`)).rejects.toThrow();
    await prepare(core, staged.request, factory, f.catalog, f.read);
    await activate(core, staged.request, f.read);
    await collectUnusedImages(f.root, resumed.db, Date.now() + 3 * 86400000);
    expect(Array.from(await f.read(f.name))).toEqual(Array.from(f.data));
  },
);

it("rolls back changed activation metadata and retries the retained candidate after reopen", async () => {
  const f = await fixture(),
    staged = await stage(f.core, identity, f.catalog);
  await prepare(f.core, staged.request, factory, f.catalog, f.read);
  let injected = false;
  const wrapped = afterStatement(f.core, async (statement, tx) => {
    if (
      injected ||
      !statement.startsWith("UPDATE action_workspace_transition SET state='completed'")
    )
      return;
    injected = true;
    await tx.run(sql`UPDATE action_workspace_baseline SET descriptor='{}'`);
  });
  await expect(activate(wrapped, staged.request, f.read)).rejects.toThrow();
  expect(injected).toBe(true);
  f.handle.close();
  const resumed = await open(f.path),
    core = resumed.db as unknown as DB;
  expect((await inspect(core, staged.request)).phase).toBe("activation-pending");
  await activate(core, staged.request, f.read);
  await (await openCapturedWorkspace(core)).verify();
});

it("refuses candidate publication after another connection releases protection during validation", async () => {
  const f = await fixture(),
    staged = await stage(f.core, identity, f.catalog),
    other = await open(f.path);
  const source = JSON.parse(
    String((await f.db.values(sql`SELECT source FROM action_workspace_transition`))[0][0]),
  );
  const owner = { kind: "baseline" as const, id: source.provisional.ownerId };
  await expect(
    prepare(
      f.core,
      staged.request,
      async () => {
        await releaseAssetManifest(other.db, owner, "Reviewed cancellation");
        return factory();
      },
      f.catalog,
      f.read,
    ),
  ).rejects.toThrow();
  expect((await inspectAssetManifest(other.db, owner)).record.state).toBe("released");
  expect(
    (await f.db.values(sql`SELECT candidate FROM action_workspace_transition`))[0][0],
  ).toBeNull();
  await expect(f.db.run(sql`INSERT INTO scope VALUES('raw','unstamped')`)).rejects.toThrow();
});
