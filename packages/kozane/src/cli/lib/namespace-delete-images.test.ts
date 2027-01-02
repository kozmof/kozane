import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  createActionBindings,
  withActionReplayTransaction,
  readActionHistoryRoot,
} from "@kozane/core/actions";
import {
  createServiceContext,
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import { migrations } from "@kozane/core/migrations";
import { createTestDB } from "../../test-utils/db.js";
import { captureApplicationRows } from "../../test-utils/action-tables.js";
import { captureHistoryWriterState } from "../../test-utils/action-history-writer.js";
import { bindCapturedServiceFixture } from "../../test-utils/service-action-capture.js";
import type { DB as SourceDB } from "../../../../core/src/database.js";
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
function commitRefusal(db: Awaited<ReturnType<typeof createTestDB>>) {
  return createDatabaseAdapter(Object.create(db), {
    read: (operation) => withReadTx(db, (tx) => operation(tx as unknown as DatabaseHandle)),
    write: (operation) =>
      withTx(db, async (tx) => {
        await operation(tx);
        throw Error("Commit refused");
      }),
  });
}
async function expectSqlRefusal(attempt: Promise<unknown>, message: string) {
  const failure = await attempt.then(
      () => undefined,
      (cause: unknown) => cause,
    ),
    messages: string[] = [],
    seen = new Set<unknown>();
  for (let cause = failure; cause instanceof Error && !seen.has(cause); ) {
    seen.add(cause);
    messages.push(cause.message);
    cause = "cause" in cause ? cause.cause : undefined;
  }
  expect(messages.join("\n")).toContain(message);
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "kozane-namespace-delete-image-"));
  roots.push(root);
  const db = await createTestDB(join(root, "db.sqlite")),
    source = db as unknown as SourceDB,
    context = createServiceContext();
  const namespaceId = "11111111-1111-4111-8111-111111111111",
    otherId = "22222222-2222-4222-8222-222222222222";
  await db.run(
    sql`INSERT INTO namespace(id,name,is_default) VALUES(${namespaceId},'Images',1),(${otherId},'Other images',0)`,
  );
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p',${namespaceId},'General',1),('op',${otherId},'General',1)`,
  );
  await db.run(
    sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l',${namespaceId},'Base',1),('ol',${otherId},'Base',1)`,
  );
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('extra-p',${namespaceId},'Extra',0)`,
  );
  const sharedUrl = await storeImage(root, db, "shared.svg", bytes),
    uniqueUrl = await storeImage(root, db, "unique.svg", bytes),
    sharedName = sharedUrl.split("/").pop()!,
    uniqueName = uniqueUrl.split("/").pop()!;
  await seedCard(db, context, namespaceId, {
    partitionId: "p",
    content: "kozane-image:" + sharedUrl,
  });
  await seedCard(db, context, namespaceId, {
    partitionId: "extra-p",
    content: "kozane-image:" + uniqueUrl,
  });
  await seedCard(db, context, otherId, {
    partitionId: "op",
    content: "kozane-image:" + sharedUrl,
  });
  const entry = (name: string) => ({
    name: `.kozane/assets/images/${name}`,
    byteLength: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  const catalog = { version: 1 as const, entries: [entry(sharedName), entry(uniqueName)] };
  const history = bindCapturedServiceFixture(db, {
    assets: catalog,
    readAsset: (name) => readImage(root, name.split("/").pop()!),
  });
  await history.initialize();
  const persistence = (id: string) => history.persistence(id);
  const run = async (target = namespaceId, stage?: "sql" | "publication" | "commit") => {
    let connection = db;
    if (stage === "sql")
      history.after.enter = async (tx, entry) => {
        if (entry.parentId !== null)
          await tx.run(
            sql`CREATE TRIGGER refuse_delete BEFORE DELETE ON namespace BEGIN SELECT RAISE(ABORT,'refused namespace deletion'); END`,
          );
      };
    if (stage === "publication")
      history.publication.run = async () => {
        throw Error("Publication refused");
      };
    if (stage === "commit") {
      connection = commitRefusal(db);
      bindCapturedServiceFixture(connection);
    }
    const images = prepareImageDeletion(root, connection);
    try {
      const result = await deleteNamespaceWithActions({
        db: connection,
        context,
        target,
        local: { before: images.capture, complete: images.complete },
      });
      await images.committed();
      return result;
    } finally {
      history.after.enter = undefined;
      history.publication.run = undefined;
    }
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
    writer: await captureHistoryWriterState(source),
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
it("captures all namespace partitions and retains image bytes for production history", async () => {
  const f = await fixture(),
    original = await f.run();
  expect(original.group.invocation).toMatchObject({
    kind: "system.compose",
    contractVersion: 1,
    input: {
      body: {
        children: [{ kind: "namespaces.remove", input: { args: { namespaceId: f.namespaceId } } }],
      },
    },
  });
  expect(JSON.stringify(original.group.invocation)).not.toContain(f.root);
  expect(Array.from(await readImage(f.root, f.uniqueName))).toEqual(Array.from(bytes));
  expect(Array.from(await readImage(f.root, f.sharedName))).toEqual(Array.from(bytes));
  expect(await f.pending()).toEqual([f.sharedName, f.uniqueName].sort());
  await f.run(f.otherId);
  expect(Array.from(await readImage(f.root, f.sharedName))).toEqual(Array.from(bytes));
  expect(await f.pending()).toEqual([f.sharedName, f.uniqueName].sort());
  await f.history.verify();
});
it("retains archived images protected by the production baseline after a namespace cascade", async () => {
  const f = await fixture(),
    retained = join(imageDirectory(f.root), ".retained");
  await mkdir(retained);
  await rename(f.uniqueFile, join(retained, f.uniqueName));
  await f.run();
  expect(Array.from(await readImage(f.root, f.uniqueName))).toEqual(Array.from(bytes));
  expect(Array.from(await readImage(f.root, f.sharedName))).toEqual(Array.from(bytes));
  await f.history.verify();
});
it.each(["sql", "publication", "commit"] as const)(
  "retains both images and all cascaded rows after %s failure",
  async (stage) => {
    const f = await fixture(),
      before = await f.state();
    if (stage === "sql")
      await expectSqlRefusal(f.run(undefined, stage), "refused namespace deletion");
    else
      await expect(f.run(undefined, stage)).rejects.toThrow(
        stage === "publication" ? "Publication refused" : "Commit refused",
      );
    expect(await f.state()).toEqual(before);
    expect(await f.pending()).toEqual(stage === "sql" ? [] : [f.sharedName, f.uniqueName].sort());
    await retryImageDeletions(f.root, f.db);
    for (const name of [f.sharedName, f.uniqueName])
      expect(Array.from(await readImage(f.root, name))).toEqual(Array.from(bytes));
    await f.run();
    expect(Array.from(await readImage(f.root, f.uniqueName))).toEqual(Array.from(bytes));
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
  expect(Array.from(await readImage(f.root, f.uniqueName))).toEqual(Array.from(bytes));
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
  const origin = await fixture(),
    original = await origin.run(),
    destination = await fixture();
  const pending = await destination.pending();
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      schemaVersion: migrations.at(-1)!.idx,
      registry: prepareCliReferenceAction(destination.context).registry,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value: destination.context }),
      ...destination.persistence("replay"),
    }),
  );
  expect(
    (await destination.db.values(sql`SELECT id FROM namespace ORDER BY id`)).map((row) => row[0]),
  ).toEqual([destination.otherId]);
  expect(await destination.pending()).toEqual(pending);
  for (const name of [destination.sharedName, destination.uniqueName])
    expect(Array.from(await readImage(destination.root, name))).toEqual(Array.from(bytes));
  expect(
    (await readActionHistoryRoot(destination.db, original.group.invocation.id))!.root.input,
  ).toEqual(original.group.invocation.input);
  await destination.history.verify();
});
