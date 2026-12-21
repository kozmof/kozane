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
import { completeImageUploadsInTx } from "../../db/api/image-upload.js";
import { deleteCardsWithActions } from "./card-delete-action.js";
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
  const root = await mkdtemp(join(tmpdir(), "kozane-action-delete-image-"));
  roots.push(root);
  const db = await createTestDB(join(root, "db.sqlite")),
    source = db as unknown as SourceDB;
  const namespaceId = "11111111-1111-4111-8111-111111111111",
    context = createServiceContext();
  await db.run(sql`INSERT INTO namespace(id,name,is_default) VALUES(${namespaceId},'Images',1)`);
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p',${namespaceId},'General',1)`,
  );
  await db.run(
    sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l',${namespaceId},'Base',1)`,
  );
  const url = await storeImage(root, db, "image.svg", bytes),
    name = url.split("/").pop()!;
  const first = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
    second = { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" };
  await withTx(db, async (tx) => {
    await tx.run(
      sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES(${first.id},'p','l',${"kozane-image:" + url},1600000000,1600000000),(${second.id},'p','l',${"kozane-image:" + url},1600000000,1600000000)`,
    );
    await completeImageUploadsInTx(tx);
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
  const history = bindCapturedServiceFixture(db, {
    assets: catalog,
    readAsset: (name) => readImage(root, name.split("/").pop()!),
  });
  await history.initialize();
  const persistence = (id: string) => history.persistence(id);
  const run = async (cards = [first.id, second.id], stage?: "sql" | "publication" | "commit") => {
    let connection = db;
    if (stage === "sql")
      history.after.enter = async (tx, entry) => {
        if (entry.parentId !== null)
          await tx.run(
            sql`CREATE TRIGGER refuse_delete BEFORE DELETE ON card BEGIN SELECT RAISE(ABORT,'refused delete'); END`,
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
      const result = await deleteCardsWithActions({
        db: connection,
        context,
        cards,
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
it("keeps shared references and retains archived bytes protected by production history", async () => {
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
    if (stage === "sql") await expectSqlRefusal(f.run(undefined, stage), "refused delete");
    else
      await expect(f.run(undefined, stage)).rejects.toThrow(
        stage === "publication" ? "Publication refused" : "Commit refused",
      );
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
  expect(await f.pending()).toEqual([f.name]);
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
it("shared replay leaves destination upload rows, image queue and bytes unchanged", async () => {
  const origin = await fixture(),
    original = await origin.run(),
    destination = await fixture();
  const pending = await destination.pending(),
    uploads = await destination.db.values(
      sql`SELECT filename,state,created_at,installed_at,completed_at FROM local_image_upload ORDER BY filename`,
    );
  await withActionReplayTransaction(destination.db, (session) =>
    session.replay({
      registry: prepareCliReferenceAction(destination.context).registry,
      schemaVersion: migrations.at(-1)!.idx,
      invocation: original.group.invocation,
      bindings: createActionBindings({ mode: "replay", bindings: original.group.generated }),
      createContext: (actions, db) => ({ actions, db, value: destination.context }),
      ...destination.persistence("replay"),
    }),
  );
  expect(
    (await captureApplicationRows(destination.source)).filter((row) => row.table === "card"),
  ).toEqual([]);
  expect(Array.from(await readImage(destination.root, destination.name))).toEqual(
    Array.from(bytes),
  );
  expect(await destination.pending()).toEqual(pending);
  expect(
    await destination.db.values(
      sql`SELECT filename,state,created_at,installed_at,completed_at FROM local_image_upload ORDER BY filename`,
    ),
  ).toEqual(uploads);
  expect(
    (await readActionHistoryRoot(destination.db, original.group.invocation.id))!.root.input,
  ).toEqual(original.group.invocation.input);
  await destination.history.verify();
});
