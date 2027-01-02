import { migrations } from "../../../core/src/generated/migrations.js";
import { nativeValidationDatabase } from "./native-validation-database.js";
/** Exercise public requested repair in a native process killed by its parent. */
import { strict as assert } from "node:assert";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import {
  createActionBindings,
  createServiceActionRegistry,
  type CompositionPersistence,
} from "@kozane/core/actions";
import {
  createDatabaseAdapter,
  createServiceContext,
  withTx,
  withReadTx,
  type DB,
  type Tx,
  type DatabaseHandle,
} from "../db/database.js";
import { recordImageActionFixture } from "./record-image-action.js";
import { reserveAssetManifestInTx } from "../db/api/asset-manifest.js";
import {
  retainImageManifestInTx,
  verifyRetainedImageManifestInTx,
} from "../lib/server/image-manifest-retention.js";
import {
  createDatabaseAdapter as sourceAdapter,
  type DatabaseHandle as SourceHandle,
  type Tx as SourceTx,
} from "../../../core/src/database.js";
import { buildAssetManifest } from "../../../core/src/actions/asset-manifest.js";
import { createCapturedWorkspace, openCapturedWorkspace } from "./captured-workspace.js";

const filename = "00000000-0000-4000-8000-000000000001.svg";
const name = ".kozane/assets/images/" + filename;
const baselineOwner = { kind: "baseline" as const, id: "repair-crash-baseline" };
const effectOwner = { kind: "effect-set" as const, id: "repair-crash-effect" };

export async function runImageRepairCrash(
  db: DB,
  root: string,
  operation: string,
  boundary: (name: string) => Promise<void>,
) {
  // Source-only capture and packaged host actions share the native transaction owner.
  const core = sourceAdapter(new Proxy(db, {}) as unknown as SourceHandle, {
    write: (work) => withTx(db, (tx) => work(tx as unknown as SourceHandle)),
    read: (work) => withReadTx(db, (tx) => work(tx as unknown as SourceHandle)),
  });
  const observed = createDatabaseAdapter(new Proxy(db, {}), {
    write: async (work) => {
      const result = await withTx(db, async (tx) => {
        const value = await work(tx);
        await boundary("repair-before-commit");
        return value;
      });
      await boundary("repair-committed");
      return result;
    },
    read: (work) => withReadTx(db, (tx) => work(tx as unknown as DatabaseHandle)),
  });
  if (operation === "repair-setup") {
    await fs.mkdir(join(root, ".kozane/assets/images"), { recursive: true });
    await fs.writeFile(join(root, name), "<svg/>");
    await db.run(
      sql`INSERT INTO inventory(id,namespace_id,name) SELECT 'repair-i',id,'Box' FROM namespace LIMIT 1`,
    );
    for (const [id, content, slot] of [
      ["repair-a", "word ".repeat(40), 0],
      ["repair-b", "kozane-image:/api/images/" + filename, 6],
    ] as const)
      await db.run(
        sql`INSERT INTO card(id,partition_id,layer_id,content,inventory_id,inventory_slot,created_at,updated_at) SELECT ${id},p.id,l.id,${content},'repair-i',${slot},9007199254740993,9223372036854775807 FROM partition p JOIN layer l ON l.namespace_id=p.namespace_id LIMIT 1`,
      );
    await db.run(
      sql`INSERT INTO taskspace_local VALUES('absent','local/retained','workspace_relative',9007199254740993)`,
    );
    await withTx(db, async (tx) => {
      await reserveAssetManifestInTx(
        tx,
        { kind: "recovery", id: "repair-opaque" },
        { version: 1, entries: [] },
      );
      await tx.run(
        sql`UPDATE local_asset_manifest SET created_at=9007199254740993 WHERE owner_id='repair-opaque'`,
      );
    });
    const catalog = await buildAssetManifest([name], (asset) => fs.readFile(join(root, asset)));
    const validation = await nativeValidationDatabase(root);
    try {
      await createCapturedWorkspace(
        core,
        catalog,
        async (tx, publication) => {
          await reserveAssetManifestInTx(tx as unknown as Tx, baselineOwner, publication.manifest);
          await retainImageManifestInTx(tx as unknown as Tx, root, baselineOwner);
        },
        {
          createDatabase: async () => validation.db,
          readAsset: (name) => fs.readFile(join(root, name)),
        },
      );
    } finally {
      validation.close();
    }
    return;
  }
  const catalog = await buildAssetManifest([name], (asset) => fs.readFile(join(root, asset)));
  const history = await openCapturedWorkspace(core, catalog);
  if (operation === "repair-verify") {
    await history.verify();
    const committed = (await history.runs()).length > 0;
    await withTx(db, async (tx) => {
      await verifyRetainedImageManifestInTx(tx, root, baselineOwner);
      if (committed) await verifyRetainedImageManifestInTx(tx, root, effectOwner);
    });
    await assert.rejects(() => db.run(sql`INSERT INTO scope VALUES('unstamped','refused')`));
    return;
  }
  const recover = async () => {
    throw Error("File recovery is unavailable in this fixture");
  };
  const repair = () =>
    recordImageActionFixture({
      db: observed,
      root,
      effectSetId: effectOwner.id,
      action: {
        schemaVersion: migrations.at(-1)!.idx,
        bindings: createActionBindings({
          mode: "record",
          allocateId: () => {
            throw Error("Repair must not allocate IDs");
          },
          now: () => {
            throw Error("Repair must not allocate clocks");
          },
        }),
        registry: createServiceActionRegistry({
          "taskspaces.createFile": { recover },
          "taskspaces.saveFile": { recover },
          "taskspaces.createDirectory": { recover },
          "taskspaces.renameEntry": { recover },
          "taskspaces.removeEntry": { recover },
        }),
        invocation: {
          id: "repair-crash-root",
          kind: "system.repair",
          contractVersion: 1,
          input: { args: {}, body: { target: "inventories" } },
        },
        createContext: (actions, db) => ({ actions, db, value: createServiceContext() }),
      },
      capture: async (publish) => {
        const opened = await openCapturedWorkspace(core, catalog, async (tx, publication) => {
          if (publication.kind !== "effect-set") throw Error("Unexpected baseline publication");
          await publish(tx as unknown as Tx, publication);
          await boundary("repair-image-owned");
        });
        const hooks = opened.hooks(effectOwner.id);
        const persistence: Required<CompositionPersistence> = {
          enter: async (tx, entry) => {
            await hooks.enter(tx as unknown as SourceTx, entry);
            await boundary("repair-entered");
          },
          leave: async (tx, id, parent) => {
            await hooks.leave(tx as unknown as SourceTx, id, parent);
            await boundary("repair-body-complete");
          },
          complete: async (tx, group) => {
            await hooks.complete(tx as unknown as SourceTx, group);
            await boundary("repair-capture-complete");
          },
        };
        return persistence;
      },
    });
  if (operation === "repair-retry-committed") {
    await assert.rejects(repair);
    await history.verify();
  } else if (operation === "repair-run") await repair();
  else throw Error(`Unknown repair crash operation ${operation}`);
}
