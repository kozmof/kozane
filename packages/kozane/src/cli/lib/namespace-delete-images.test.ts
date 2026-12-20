import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  createActionBindings,
  withActionReplayTransaction,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { createServiceContext } from "@kozane/core/database";
import { createTestDB } from "../../test-utils/db.js";
import {
  installCapturePrototype,
  captureApplicationRows,
} from "../../test-utils/action-capture.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../core/src/database.js";
import { createNamespace } from "../../db/api/namespace.js";
import { getDefaultPartition } from "../../db/api/partition.js";
import { reserveAssetManifest } from "../../db/api/asset-manifest.js";
import { seedCard } from "../../test-utils/card-fixture.js";
import { deleteNamespaceWithActions } from "./namespace-action.js";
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
  const root = await mkdtemp(join(tmpdir(), "kozane-namespace-delete-image-"));
  roots.push(root);
  const db = await createTestDB(join(root, "db.sqlite")),
    source = db as unknown as SourceDB,
    context = createServiceContext();
  const namespaceId = await createNamespace({ db, name: "Images" }),
    otherId = await createNamespace({ db, name: "Other images" });
  const partition = await getDefaultPartition({ db, namespaceId }),
    otherPartition = await getDefaultPartition({ db, namespaceId: otherId });
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('extra-p',${namespaceId},'Extra',0)`,
  );
  const sharedUrl = await storeImage(root, db, "shared.svg", bytes),
    uniqueUrl = await storeImage(root, db, "unique.svg", bytes),
    sharedName = sharedUrl.split("/").pop()!,
    uniqueName = uniqueUrl.split("/").pop()!;
  await seedCard(db, context, namespaceId, {
    partitionId: partition!.id,
    content: "kozane-image:" + sharedUrl,
  });
  await seedCard(db, context, namespaceId, {
    partitionId: "extra-p",
    content: "kozane-image:" + uniqueUrl,
  });
  await seedCard(db, context, otherId, {
    partitionId: otherPartition!.id,
    content: "kozane-image:" + sharedUrl,
  });
  const entry = (name: string) => ({
    name: `.kozane/assets/images/${name}`,
    byteLength: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  const catalog = { version: 1 as const, entries: [entry(sharedName), entry(uniqueName)] };
  const history = await installCapturePrototype(source, catalog);
  let sequence = 0;
  const persistence = (id: string): Required<CompositionPersistence> => {
    const hooks = history.hooks(id);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const run = async (target = namespaceId, stage?: "sql" | "publication" | "commit") => {
    const attempt = ++sequence;
    if (stage === "sql")
      await db.run(
        sql`CREATE TRIGGER refuse_delete BEFORE DELETE ON namespace BEGIN SELECT RAISE(ABORT,'refused namespace deletion'); END`,
      );
    if (stage === "commit") {
      await db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
      await db.run(
        sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
    }
    const hooks = persistence(`delete-${attempt}`);
    if (stage && stage !== "sql") {
      const complete = hooks.complete;
      Object.assign(hooks, {
        complete: async (...args: Parameters<typeof complete>) => {
          await complete(...args);
          if (stage === "publication") throw Error("Publication refused");
          await args[0].run(sql`INSERT INTO deferred_child VALUES('missing')`);
        },
      });
    }
    const images = prepareImageDeletion(root, db),
      result = await deleteNamespaceWithActions({
        db,
        context,
        target,
        local: { before: images.capture, complete: images.complete },
        recording: {
          id: `namespace-delete-root-${attempt}`,
          bindings: createActionBindings({
            mode: "record",
            allocateId: () => `namespace-delete-child-${attempt}`,
            now: () => {
              throw Error("Unexpected clock");
            },
          }),
          persistence: hooks,
        },
      });
    await images.committed();
    return result;
  };
  const pending = async () => {
    try {
      return (await readdir(join(imageDirectory(root), ".pending-delete"))).sort();
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
        return [];
      throw error;
    }
  };
  const state = async () => ({
    rows: await captureApplicationRows(source),
    runs: await history.runs(),
    marker: await history.marker(),
  });
  const retainUnique = () =>
    reserveAssetManifest(
      db,
      { kind: "effect-set", id: "retained-history" },
      { version: 1, entries: [entry(uniqueName)] },
    );
  return {
    root,
    db,
    source,
    context,
    namespaceId,
    otherId,
    sharedName,
    uniqueName,
    history,
    persistence,
    run,
    pending,
    state,
    retainUnique,
    uniqueFile: join(imageDirectory(root), uniqueName),
  };
}
it("captures all namespace partitions, preserves foreign references and removes unique bytes after commit", async () => {
  const f = await fixture(),
    original = await f.run();
  expect(original.group.invocation).toMatchObject({
    kind: "system.compose",
    contractVersion: 3,
    input: {
      body: {
        children: [{ kind: "namespaces.remove", input: { args: { namespaceId: f.namespaceId } } }],
      },
    },
  });
  expect(JSON.stringify(original.group.invocation)).not.toContain(f.root);
  await expect(readImage(f.root, f.uniqueName)).rejects.toThrow();
  expect(Array.from(await readImage(f.root, f.sharedName))).toEqual(Array.from(bytes));
  expect(await f.pending()).toEqual([f.sharedName]);
  await f.run(f.otherId);
  await expect(readImage(f.root, f.sharedName)).rejects.toThrow();
  expect(await f.pending()).toEqual([]);
  await f.history.verify();
});
it("cleans archived images removed by a namespace cascade", async () => {
  const f = await fixture(),
    retained = join(imageDirectory(f.root), ".retained");
  await mkdir(retained);
  await rename(f.uniqueFile, join(retained, f.uniqueName));
  await f.run();
  await expect(readImage(f.root, f.uniqueName)).rejects.toThrow();
  expect(Array.from(await readImage(f.root, f.sharedName))).toEqual(Array.from(bytes));
  await f.history.verify();
});
it.each(["sql", "publication", "commit"] as const)(
  "retains both images and all cascaded rows after %s failure",
  async (stage) => {
    const f = await fixture(),
      before = await f.state();
    await expect(f.run(undefined, stage)).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    expect(await f.pending()).toEqual(stage === "sql" ? [] : [f.sharedName, f.uniqueName].sort());
    await retryImageDeletions(f.root, f.db);
    for (const name of [f.sharedName, f.uniqueName])
      expect(Array.from(await readImage(f.root, name))).toEqual(Array.from(bytes));
    if (stage === "sql") await f.db.run(sql`DROP TRIGGER refuse_delete`);
    await f.run();
    await expect(readImage(f.root, f.uniqueName)).rejects.toThrow();
    await f.history.verify();
  },
);
it("rolls back the cascade when deletion queue publication fails and retries after repair", async () => {
  const f = await fixture(),
    queue = join(imageDirectory(f.root), ".pending-delete");
  await writeFile(queue, "blocked");
  const before = await f.state();
  await expect(f.run()).rejects.toThrow();
  expect(await f.state()).toEqual(before);
  expect(await readFile(queue, "utf8")).toBe("blocked");
  for (const name of [f.sharedName, f.uniqueName])
    expect(Array.from(await readImage(f.root, name))).toEqual(Array.from(bytes));
  await rm(queue);
  await f.run();
  await expect(readImage(f.root, f.uniqueName)).rejects.toThrow();
  await f.history.verify();
});
it("honors retained history protection for cascaded image references", async () => {
  const f = await fixture();
  await f.retainUnique();
  await f.run();
  await retryImageDeletions(f.root, f.db);
  expect(Array.from(await readImage(f.root, f.uniqueName))).toEqual(Array.from(bytes));
  expect(await f.pending()).toEqual([f.sharedName, f.uniqueName].sort());
  await f.history.verify();
});
it.each(["environment", "server"] as const)(
  "skips image queueing and deletion in %s memory mode",
  async (mode) => {
    const f = await fixture();
    if (mode === "environment") vi.stubEnv("KOZANE_MEMORY_MODE", "1");
    else writeServerState(f.root, process.pid, { memory: true, databaseUrl: "file:memory" });
    try {
      await f.run();
      expect(await f.pending()).toEqual([]);
      for (const name of [f.sharedName, f.uniqueName])
        expect(Array.from(await readImage(f.root, name))).toEqual(Array.from(bytes));
      await f.history.verify();
    } finally {
      if (mode === "server") removeServerState(f.root);
    }
  },
);
it("replays namespace cascades without queuing or removing destination-local images", async () => {
  const f = await fixture();
  await f.retainUnique();
  const original = await f.run();
  await f.history.restore(
    async () => (await createTestDB()) as unknown as SourceDB,
    [],
    (name) => readImage(f.root, name.split("/").pop()!),
  );
  for (const name of await f.pending())
    await rm(join(imageDirectory(f.root), ".pending-delete", name));
  await withActionReplayTransaction(f.db, (session) =>
    session.replay({
      schemaVersion: 39,
      registry: prepareCliReferenceAction(f.context).registry,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value: f.context }),
      ...f.persistence("replay"),
    }),
  );
  expect(
    (await f.db.values(sql`SELECT id FROM namespace ORDER BY id`)).map((row) => row[0]),
  ).toEqual([f.otherId]);
  expect(await f.pending()).toEqual([]);
  for (const name of [f.sharedName, f.uniqueName])
    expect(Array.from(await readImage(f.root, name))).toEqual(Array.from(bytes));
  await f.history.verify();
});
