import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { createActionBindings, withActionReplayTransaction } from "@kozane/core/actions";
import {
  createServiceContext,
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
import { cardTable } from "../../db/schema.js";
import { createTestDB } from "../../test-utils/db.js";
import { captureApplicationRows } from "../../test-utils/action-tables.js";
import { captureHistoryWriterState } from "../../test-utils/action-history-writer.js";
import { bindCapturedServiceFixture } from "../../test-utils/service-action-capture.js";
import type { DB as SourceDB } from "../../../../core/src/database.js";
import { createNamespace } from "../../db/api/namespace.js";
import { getDefaultPartition } from "../../db/api/partition.js";
import { reserveAssetManifest } from "../../db/api/asset-manifest.js";
import { seedCard } from "../../test-utils/card-fixture.js";
import { prepareCardDeletionAction } from "../../db/card-deletion-actions.js";
import { prepareCliReferenceAction } from "./reference-action.js";
import {
  prepareImageDeletion,
  imageDirectory,
  readImage,
  storeImage,
  retryImageDeletions,
} from "../../lib/server/image-assets.js";
import { writeServerState, removeServerState } from "../../lib/server/runtime-state.js";

const roots: string[] = [];
const bytes = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20"/></svg>',
);
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "kozane-action-delete-image-"));
  roots.push(root);
  const db = await createTestDB(join(root, "db.sqlite")),
    source = db as unknown as SourceDB;
  const namespaceId = await createNamespace({ db, name: "Images" }),
    partition = await getDefaultPartition({ db, namespaceId }),
    context = createServiceContext();
  const url = await storeImage(root, db, "image.svg", bytes),
    name = url.split("/").pop()!;
  const first = await seedCard(db, context, namespaceId, {
    partitionId: partition!.id,
    content: "kozane-image:" + url,
  });
  const second = await seedCard(db, context, namespaceId, {
    partitionId: partition!.id,
    content: "kozane-image:" + url,
  });
  const catalog = {
    version: 1 as const,
    entries: [
      {
        name: `.kozane/assets/images/${name}`,
        byteLength: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    ],
  };
  const fixtureOptions = {
    assets: catalog,
    readAsset: (asset: string) => readImage(root, asset.split("/").pop()!),
  };
  const history = bindCapturedServiceFixture(db, fixtureOptions);
  await history.initialize();
  const persistence = (id: string) => history.persistence(id);
  const run = async (cards = [first.id, second.id], stage?: "sql" | "publication" | "commit") => {
    history.after.enter =
      stage === "sql"
        ? async (tx) => {
            await tx.run(
              sql`CREATE TRIGGER refuse_delete BEFORE DELETE ON card BEGIN SELECT RAISE(ABORT,'refused delete'); END`,
            );
          }
        : undefined;
    history.publication.run =
      stage === "publication"
        ? async () => {
            throw Error("Refused publication");
          }
        : undefined;
    let connection = db;
    if (stage === "commit") {
      connection = createDatabaseAdapter(Object.create(db), {
        read: (operation) => withReadTx(db, (tx) => operation(tx as unknown as DatabaseHandle)),
        write: (operation) =>
          withTx(db, async (tx) => {
            await operation(tx);
            throw Error("Refused commit");
          }),
      });
      bindCapturedServiceFixture(connection, fixtureOptions);
    }
    const images = prepareImageDeletion(root, connection);
    const result = await prepareCardDeletionAction({
      db: connection,
      context,
      kind: "cards.remove",
      input: { args: { namespaceId }, body: { cardIds: cards } },
      local: { before: images.capture, complete: images.complete },
    })();
    await images.committed();
    return result;
  };
  const pending = async () => {
    try {
      return await readdir(join(imageDirectory(root), ".pending-delete"));
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
        return [];
      throw error;
    }
  };
  const state = async () => ({
    rows: await captureApplicationRows(source),
    writer: await captureHistoryWriterState(source),
    marker: await history.marker(),
  });
  return {
    root,
    db,
    source,
    context,
    namespaceId,
    name,
    first,
    second,
    history,
    persistence,
    run,
    pending,
    state,
    file: join(imageDirectory(root), name),
  };
}
it("keeps shared references and retained live and archived bytes after deletion commits", async () => {
  const f = await fixture();
  const first = await f.run([f.first.id]);
  expect(Array.from(await readImage(f.root, f.name))).toEqual(Array.from(bytes));
  expect(await f.pending()).toContain(f.name);
  expect(JSON.stringify(first.group.invocation)).not.toContain(f.root);
  const retained = join(imageDirectory(f.root), ".retained");
  await mkdir(retained);
  await rename(f.file, join(retained, f.name));
  await f.run([f.second.id]);
  expect(Array.from(await readImage(f.root, f.name))).toEqual(Array.from(bytes));
  expect(await f.pending()).toEqual([f.name]);
  await f.history!.verify();
});
it.each(["sql", "publication", "commit"] as const)(
  "retains image bytes and references after %s failure and retries safely",
  async (stage) => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(undefined, stage)).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    expect(Array.from(await readImage(f.root, f.name))).toEqual(Array.from(bytes));
    expect(await f.pending()).toEqual(stage === "sql" ? [] : [f.name]);
    await retryImageDeletions(f.root, f.db);
    expect(Array.from(await readImage(f.root, f.name))).toEqual(Array.from(bytes));
    await f.run();
    expect(Array.from(await readImage(f.root, f.name))).toEqual(Array.from(bytes));
    expect(await f.pending()).toEqual([f.name]);
    await f.history!.verify();
  },
);
it("rolls back deletion when queue publication fails and succeeds after the queue is repaired", async () => {
  const f = await fixture(),
    pending = join(imageDirectory(f.root), ".pending-delete");
  await writeFile(pending, "blocked");
  const before = await f.state();
  await expect(f.run()).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  expect(Array.from(await readImage(f.root, f.name))).toEqual(Array.from(bytes));
  expect(await readFile(pending, "utf8")).toBe("blocked");
  await rm(pending);
  await f.run();
  expect(Array.from(await readImage(f.root, f.name))).toEqual(Array.from(bytes));
  await f.history!.verify();
});
it("preserves unrelated image manifests after the final reference is removed", async () => {
  const f = await fixture();
  await reserveAssetManifest(
    f.db,
    { kind: "effect-set", id: "retained-history" },
    {
      version: 1,
      entries: [
        {
          name: `.kozane/assets/images/${f.name}`,
          byteLength: bytes.byteLength,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      ],
    },
  );
  const before = await f.db.values(
    sql`SELECT * FROM local_asset_manifest WHERE owner_id='retained-history'`,
  );
  await f.run();
  expect(
    await f.db.values(sql`SELECT * FROM local_asset_manifest WHERE owner_id='retained-history'`),
  ).toEqual(before);
  await retryImageDeletions(f.root, f.db);
  expect(Array.from(await readImage(f.root, f.name))).toEqual(Array.from(bytes));
  expect(await f.pending()).toContain(f.name);
  await f.history!.verify();
});
it.each(["environment", "server"] as const)(
  "does not queue or remove images in %s memory mode",
  async (mode) => {
    const f = await fixture();
    if (mode === "environment") vi.stubEnv("KOZANE_MEMORY_MODE", "1");
    else writeServerState(f.root, process.pid, { memory: true, databaseUrl: "file:memory" });
    try {
      await f.run();
      expect(Array.from(await readImage(f.root, f.name))).toEqual(Array.from(bytes));
      expect(await f.pending()).toEqual([]);
      await f.history!.verify();
    } finally {
      if (mode === "server") removeServerState(f.root);
    }
  },
);
it("shared replay leaves the destination image queue and bytes unchanged", async () => {
  const f = await fixture();
  await reserveAssetManifest(
    f.db,
    { kind: "effect-set", id: "retained-history" },
    {
      version: 1,
      entries: [
        {
          name: `.kozane/assets/images/${f.name}`,
          byteLength: bytes.byteLength,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      ],
    },
  );
  const cards = await f.db.select().from(cardTable);
  const original = await f.run();
  await f.history.record(async (tx) => {
    await tx.insert(cardTable).values(cards);
  });
  await rm(join(imageDirectory(f.root), ".pending-delete", f.name));
  await withActionReplayTransaction(f.db, (session) =>
    session.replay({
      registry: prepareCliReferenceAction(f.context).registry,
      schemaVersion: migrations.at(-1)!.idx,
      invocation: { ...original.group.invocation, id: "replayed-delete-root" },
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value: f.context }),
      ...f.persistence("replay"),
    }),
  );
  expect((await captureApplicationRows(f.source)).filter((row) => row.table === "card")).toEqual(
    [],
  );
  expect(Array.from(await readImage(f.root, f.name))).toEqual(Array.from(bytes));
  expect(await f.pending()).toEqual([]);
  await f.history!.verify();
});
