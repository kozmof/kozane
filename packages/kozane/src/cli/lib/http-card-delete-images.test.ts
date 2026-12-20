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
async function fixture(captured = true) {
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
  const history = captured ? await installCapturePrototype(source, catalog) : undefined;
  let sequence = 0;
  const persistence = (runId: string): Required<CompositionPersistence> => {
    const hooks = history!.hooks(runId);
    return {
      enter: (tx, entry) => hooks.enter(tx as unknown as SourceTx, entry),
      leave: (tx, id, parent) => hooks.leave(tx as unknown as SourceTx, id, parent),
      complete: (tx, group) => hooks.complete(tx as unknown as SourceTx, group),
    };
  };
  const run = async (cards = [first.id, second.id], stage?: "sql" | "publication" | "commit") => {
    const attempt = ++sequence;
    if (stage === "sql")
      await db.run(
        sql`CREATE TRIGGER refuse_delete BEFORE DELETE ON card BEGIN SELECT RAISE(ABORT,'refused delete'); END`,
      );
    if (stage === "commit") {
      await db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
      await db.run(
        sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
    }
    const hooks = captured ? persistence(`delete-${attempt}`) : undefined;
    if (hooks && stage && stage !== "sql") {
      const complete = hooks.complete;
      Object.assign(hooks, {
        complete: async (...args: Parameters<typeof complete>) => {
          await complete(...args);
          if (stage === "publication") throw Error("Refused publication");
          await args[0].run(sql`INSERT INTO deferred_child VALUES('missing')`);
        },
      });
    }
    const images = prepareImageDeletion(root, db);
    const result = await prepareCardDeletionAction({
      db,
      context,
      kind: "cards.remove",
      input: { args: { namespaceId }, body: { cardIds: cards } },
      local: { before: images.capture, complete: images.complete },
      recording: hooks
        ? {
            id: `delete-root-${attempt}`,
            bindings: createActionBindings({
              mode: "record",
              allocateId: () => `delete-child-${attempt}`,
              now: () => {
                throw Error("Unexpected clock");
              },
            }),
            persistence: hooks,
          }
        : undefined,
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
    runs: history ? await history.runs() : [],
    marker: history ? await history.marker() : [],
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
it("keeps shared references and removes live and archived bytes after the last deletion commits", async () => {
  const f = await fixture();
  const first = await f.run([f.first.id]);
  expect(Array.from(await readImage(f.root, f.name))).toEqual(Array.from(bytes));
  expect(await f.pending()).toContain(f.name);
  expect(JSON.stringify(first.group.invocation)).not.toContain(f.root);
  const retained = join(imageDirectory(f.root), ".retained");
  await mkdir(retained);
  await rename(f.file, join(retained, f.name));
  await f.run([f.second.id]);
  await expect(readImage(f.root, f.name)).rejects.toThrow();
  expect(await f.pending()).toEqual([]);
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
    if (stage === "sql") await f.db.run(sql`DROP TRIGGER refuse_delete`);
    await f.run();
    await expect(readImage(f.root, f.name)).rejects.toThrow();
    expect(await f.pending()).toEqual([]);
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
  await expect(readImage(f.root, f.name)).rejects.toThrow();
  await f.history!.verify();
});
it("honors retained manifests after the final reference is removed", async () => {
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
  await f.run();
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
  const original = await f.run();
  await f.history!.restore(
    async () => (await createTestDB()) as unknown as SourceDB,
    [],
    () => readImage(f.root, f.name),
  );
  await rm(join(imageDirectory(f.root), ".pending-delete", f.name));
  await withActionReplayTransaction(f.db, (session) =>
    session.replay({
      registry: prepareCliReferenceAction(f.context).registry,
      schemaVersion: 39,
      invocation: original.group.invocation,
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
