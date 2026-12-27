import { migrations } from "../../../core/src/generated/migrations.js";
import { nativeValidationDatabase } from "./native-validation-database.js";
/** Run staged JSON import boundaries in a native process killed by its parent. */
import { strict as assert } from "node:assert";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import {
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DB,
  type Tx,
  type DatabaseHandle,
} from "../db/database.js";
import { createActionBindings, type CompositionPersistence } from "@kozane/core/actions";
import {
  TABLES,
  stageDbJsonSharedActionImport,
  runStagedDbJsonSharedActionImport,
} from "../cli/lib/db-json.js";
import { EXPORT_KIND, EXPORT_VERSION } from "../cli/lib/db-json/format.js";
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

const filenames = [
  "00000000-0000-4000-8000-000000000001.svg",
  "00000000-0000-4000-8000-000000000002.svg",
];
const names = filenames.map((filename) => ".kozane/assets/images/" + filename);
const baselineOwner = { kind: "baseline" as const, id: "import-crash-baseline" };
const effectOwner = { kind: "effect-set" as const, id: "import-crash-effect" };

export async function runImageImportCrash(
  db: DB,
  root: string,
  operation: string,
  boundary: (name: string) => Promise<void>,
) {
  // Bridge source-only capture to the packaged host's actual native transactions.
  const core = sourceAdapter(new Proxy(db, {}) as unknown as SourceHandle, {
    write: (work) => withTx(db, (tx) => work(tx as unknown as SourceHandle)),
    read: (work) => withReadTx(db, (tx) => work(tx as unknown as SourceHandle)),
  });
  let writes = 0;
  const observed = createDatabaseAdapter(new Proxy(db, {}), {
    write: async (work) => {
      const ordinal = ++writes;
      const result = await withTx(db, async (tx) => {
        const result = await work(tx);
        await boundary(`${operation}-${ordinal}-before-commit`);
        return result;
      });
      await boundary(`${operation}-${ordinal}-committed`);
      return result;
    },
    read: (work) => withReadTx(db, (tx) => work(tx as unknown as DatabaseHandle)),
  });
  if (operation === "import-setup") {
    await fs.mkdir(join(root, ".kozane/assets/images"), { recursive: true });
    for (const [index, name] of names.entries())
      await fs.writeFile(join(root, name), `<svg><text>import ${index}</text></svg>`);
    await db.run(sql`UPDATE namespace SET name=${"kozane-image:/api/images/" + filenames[0]}`);
    await db.run(
      sql`INSERT INTO taskspace_local VALUES('absent','local/retained','workspace_relative',9007199254740993)`,
    );
    const tables = Object.fromEntries(TABLES.map(({ name }) => [name, []])) as Record<
      string,
      Record<string, unknown>[]
    >;
    const row = (table: string, values: Record<string, unknown>) => ({
      ...Object.fromEntries(
        TABLES.find(({ name }) => name === table)!.columns.map((name) => [name, null]),
      ),
      ...values,
    });
    tables.namespace.push(row("namespace", { id: "import-n", name: "Imported", is_default: 1 }));
    tables.partition.push(
      row("partition", { id: "import-p", namespace_id: "import-n", name: "Inbox", is_default: 1 }),
    );
    tables.layer.push(
      row("layer", {
        id: "import-l",
        namespace_id: "import-n",
        name: "Base",
        is_default: 1,
        position: 0,
      }),
    );
    tables.inventory.push(
      row("inventory", {
        id: "import-i",
        namespace_id: "import-n",
        name: "Box",
        pos_x: 0,
        pos_y: 0,
      }),
    );
    for (const [id, slot, content] of [
      ["import-c", 0, `${"Wide ".repeat(200)}\nkozane-image:/api/images/${filenames[1]}`],
      ["import-c2", 6, `kozane-image:/api/images/${filenames[1]}`],
    ] as const)
      tables.card.push(
        row("card", {
          id,
          partition_id: "import-p",
          layer_id: "import-l",
          inventory_id: "import-i",
          inventory_slot: slot,
          content,
          pos_x: 0,
          pos_y: 0,
          z_index: 0,
          created_at: 0,
          updated_at: 0,
        }),
      );
    // Source-local payload must never replace the receiver's retained metadata.
    tables.taskspace_local.push(
      row("taskspace_local", {
        taskspace_id: "absent",
        path: "source/private",
        path_kind: "workspace_relative",
        last_seen_at: 5,
      }),
    );
    await fs.writeFile(
      join(root, "import.json"),
      JSON.stringify({
        kind: EXPORT_KIND,
        version: EXPORT_VERSION,
        exportedAt: "2026-01-01T00:00:00.000Z",
        migrations: { applied: null, latest: null },
        tables,
      }),
    );
    const catalog = await buildAssetManifest(names, (name) => fs.readFile(join(root, name)));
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
  const catalog = await buildAssetManifest(names, (name) => fs.readFile(join(root, name)));
  if (operation === "import-verify") {
    const history = await openCapturedWorkspace(core, catalog);
    await history.verify();
    const committed = (await history.runs()).length > 0;
    await withTx(db, async (tx) => {
      await verifyRetainedImageManifestInTx(tx, root, baselineOwner);
      if (committed) await verifyRetainedImageManifestInTx(tx, root, effectOwner);
    });
    await assert.rejects(() => db.run(sql`INSERT INTO scope VALUES('unstamped','refused')`));
    return;
  }
  const stage = async () =>
    stageDbJsonSharedActionImport({
      db: operation === "import-stage" ? observed : db,
      root,
      id: "crash-json-import",
      input: JSON.parse(await fs.readFile(join(root, "import.json"), "utf8")),
    });
  if (operation === "import-retry-committed") {
    await assert.rejects(stage, /released/i);
    return;
  }
  const staged = await stage();
  if (operation === "import-stage") return;
  if (operation !== "import-execute") throw Error(`Unknown import crash operation ${operation}`);
  const recover = async () => {
    throw Error("File recovery is unavailable in this fixture");
  };
  let child = 0;
  await runStagedDbJsonSharedActionImport({
    db: observed,
    staged,
    schemaVersion: migrations.at(-1)!.idx,
    effectSetId: effectOwner.id,
    repair: "inventories",
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => `import-child-${++child}`,
      now: () => 123,
    }),
    recoveryHandlers: {
      "taskspaces.createFile": { recover },
      "taskspaces.saveFile": { recover },
      "taskspaces.createDirectory": { recover },
      "taskspaces.renameEntry": { recover },
      "taskspaces.removeEntry": { recover },
    },
    capture: async (publish) => {
      const opened = await openCapturedWorkspace(core, catalog, async (tx, publication) => {
        if (publication.kind !== "effect-set") throw Error("Unexpected baseline publication");
        await publish(tx as unknown as Tx, publication);
        await boundary("import-image-handoff");
      });
      const hooks = opened.hooks(effectOwner.id);
      const persistence: Required<CompositionPersistence> = {
        enter: async (tx, entry) => {
          await hooks.enter(tx as unknown as SourceTx, entry);
          if (entry.parentId === null) await boundary("import-root-entered");
        },
        leave: async (tx, id, parentId) => {
          await hooks.leave(tx as unknown as SourceTx, id, parentId);
          if (id === "import-child-1") await boundary("import-child-complete");
          if (id === "import-child-2") await boundary("import-repair-complete");
        },
        complete: async (tx, group) => {
          await hooks.complete(tx as unknown as SourceTx, group);
          await boundary("import-capture-complete");
        },
      };
      return persistence;
    },
  });
}
