/** Exercise durable initial capture boundaries in a native process killed by its parent. */
import { strict as assert } from "node:assert";
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { sql } from "drizzle-orm";
import { withTx, withReadTx, type DB } from "../db/database.js";
import { openDb } from "../db/client.js";
import { migrateNodeDatabase } from "../db/tx.js";
import { imageDirectory, readImage } from "../lib/server/image-assets.js";
import { createDatabaseAdapter, type DatabaseHandle } from "../../../core/src/database.js";
import { migrations } from "../../../core/src/generated/migrations.js";
import { buildAssetManifest } from "../../../core/src/actions/asset-manifest.js";
import {
  stageActionWorkspaceInitialization as stage,
  repairActionWorkspaceInitialization as repair,
  prepareActionWorkspaceBaseline as prepare,
  activateActionWorkspaceBaseline as activate,
  inspectActionWorkspaceTransition as inspect,
} from "../../../core/src/actions/workspace-maintenance.js";
import { openCapturedWorkspace } from "./captured-workspace.js";

const initialCrashFilename = "00000000-0000-4000-8000-000000000001.svg";
const initialization = {
  id: "crash-initialization",
  identity: { workspaceId: "workspace", deviceId: "device", epochId: "crash-first-active" },
  repair: "inventories" as const,
};

export async function runImageInitializationCrash(
  db: DB,
  root: string,
  operation: string,
  boundary: (name: string) => Promise<void>,
) {
  const request = {
    id: initialization.id,
    kind: "initialize" as const,
    identity: initialization.identity,
    schemaId: migrations.at(-1)!.id,
    sourceEpochId: null,
    batches: ["initial-inventory-repair:v1"],
  };
  let writes = 0;
  // The subprocess loads packaged and source core instances. Both
  // adapters must delegate to the same native transaction and writer lock.
  const bridge = (database: DB, observed = false) =>
    createDatabaseAdapter(new Proxy(database, {}) as unknown as DatabaseHandle, {
      write: async (work) => {
        const ordinal = observed ? ++writes : 0;
        const result = await withTx(database, async (tx) => {
          const value = await work(tx as unknown as DatabaseHandle);
          if (observed) await boundary(`${operation}-${ordinal}-before-commit`);
          return value;
        });
        if (observed) await boundary(`${operation}-${ordinal}-committed`);
        return result;
      },
      read: (work) => withReadTx(database, (tx) => work(tx as unknown as DatabaseHandle)),
    });
  const core = bridge(db, true);
  const name = ".kozane/assets/images/" + initialCrashFilename;
  const read = async (asset: string) => {
    await boundary("initial-validation-read");
    return readImage(root, asset.split("/").pop()!);
  };
  if (operation === "initial-setup") {
    await fs.mkdir(imageDirectory(root), { recursive: true });
    await fs.writeFile(join(root, name), "<svg><text>initial crash</text></svg>");
    await db.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) SELECT 'initial-card',p.id,l.id,${"kozane-image:/api/images/" + initialCrashFilename},123,9007199254740993 FROM partition p JOIN layer l ON l.namespace_id=p.namespace_id LIMIT 1`,
    );
    await db.run(
      sql`INSERT INTO inventory(id,namespace_id,name) SELECT 'initial-inventory',id,'Repair box' FROM namespace LIMIT 1`,
    );
    const definition = (
      await db.values(sql`SELECT sql FROM sqlite_schema WHERE name='card_inventory_pair_update'`)
    )[0][0];
    await db.run(sql`DROP TRIGGER card_inventory_pair_update`);
    await db.run(sql`UPDATE card SET inventory_id='initial-inventory' WHERE id='initial-card'`);
    await db.run(sql.raw(String(definition)));
    await db.run(
      sql`INSERT INTO taskspace_local VALUES('absent','local/retained','workspace_relative',9007199254740993)`,
    );
    return;
  }
  if (operation === "initial-stage") {
    const catalog = await buildAssetManifest([name], read);
    await stage(core, initialization, catalog);
  } else if (operation === "initial-repair") {
    await repair(core, request);
  } else if (operation === "initial-prepare") {
    const handles: Awaited<ReturnType<typeof openDb>>[] = [];
    try {
      const catalog = JSON.parse(
        String(
          (
            await db.values(
              sql`SELECT source FROM action_workspace_transition WHERE id=${initialization.id}`,
            )
          )[0][0],
        ),
      ).provisional.assets;
      await prepare(
        core,
        request,
        async () => {
          // Keep validation files inside the fixture so SIGKILL cannot leak a
          // temporary database that relied on the worker's finally block.
          const directory = await fs.mkdtemp(join(root, "validation-"));
          const handle = await openDb(`file:${join(directory, "db.sqlite")}`);
          handles.push(handle);
          await migrateNodeDatabase(handle.db, { migrationsFolder: resolve("drizzle") });
          return bridge(handle.db);
        },
        catalog,
        read,
      );
    } finally {
      for (const handle of handles) handle.close();
    }
  } else if (operation === "initial-activate") {
    await activate(core, request, read);
  } else if (operation === "initial-verify") {
    const status = await inspect(core, request);
    if (status.phase === "active") await (await openCapturedWorkspace(core)).verify();
    // A new native connection must still enforce capture guards after SIGKILL.
    await assert.rejects(() => db.run(sql`INSERT INTO scope VALUES('unstamped','refused')`));
  } else throw Error(`Unknown initialization crash operation ${operation}`);
}
