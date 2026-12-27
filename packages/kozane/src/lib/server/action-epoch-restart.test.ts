import { afterStatement } from "../../test-utils/workspace-maintenance-fixture.js";
import { afterEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import { openDb } from "../../db/client.js";
import { migrateNodeDatabase } from "../../db/tx.js";
import {
  createCapturedWorkspace,
  openCapturedWorkspace,
} from "../../test-utils/captured-workspace.js";
import {
  beginActionWorkspaceEpochTransition,
  runActionWorkspaceMigrationBatch,
  prepareActionWorkspaceBaseline,
  activateActionWorkspaceBaseline,
} from "../../../../core/src/actions/workspace-maintenance.js";
import {
  withTx,
  withReadTx,
  createDatabaseAdapter,
  type DatabaseHandle,
  type DB,
} from "../../../../core/src/database.js";

let root: string | undefined;
const handles: Awaited<ReturnType<typeof openDb>>[] = [];
async function open() {
  const handle = await openDb(`file:${join(root!, "epoch.sqlite")}`);
  handles.push(handle);
  // The source fixtures and packed application database expose distinct TypeScript brands.
  return { db: handle.db as unknown as DB, close: handle.close };
}
async function factory() {
  const handle = await openDb(":memory:");
  handles.push(handle);
  return handle.db as unknown as DB;
}
async function fixture() {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  root = await fs.mkdtemp(join(tmpdir(), "kozane-epoch-"));
  const handle = await open();
  await migrateNodeDatabase(handle.db as unknown as Parameters<typeof migrateNodeDatabase>[0], {
    migrationsFolder: resolve("drizzle"),
  });
  await handle.db.run(sql`INSERT INTO scope VALUES('s','Before')`);
  await createCapturedWorkspace(handle.db, undefined, undefined, { createDatabase: factory });
  const { request } = await beginActionWorkspaceEpochTransition(handle.db, {
    id: "migration",
    source: { workspaceId: "workspace", deviceId: "device", epochId: "initial" },
    epochId: "target",
    batches: ["repair"],
  });
  return { handle, request };
}
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const handle of handles.splice(0)) handle.close();
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = undefined;
});
it("keeps application writes blocked across restarts before repair, after its commit and after baseline preparation", async () => {
  const { handle, request } = await fixture();
  handle.close();
  const resumed = await open();
  await expect(resumed.db.run(sql`UPDATE scope SET name='Unstamped'`)).rejects.toThrow();
  const repair = vi.fn(
    async (tx: Parameters<Parameters<typeof runActionWorkspaceMigrationBatch>[3]>[0]) => {
      await tx.run(sql`UPDATE scope SET name='Repaired' WHERE id='s'`);
    },
  );
  await runActionWorkspaceMigrationBatch(resumed.db, request, 0, repair);
  resumed.close();
  const afterRepair = await open();
  expect((await runActionWorkspaceMigrationBatch(afterRepair.db, request, 0, repair)).changed).toBe(
    false,
  );
  expect(repair).toHaveBeenCalledTimes(1);
  await expect(
    prepareActionWorkspaceBaseline(afterRepair.db, request, async () => {
      throw Error("Interrupted capture");
    }),
  ).rejects.toThrow("Interrupted capture");
  afterRepair.close();
  const afterFailure = await open();
  await expect(afterFailure.db.run(sql`UPDATE scope SET name='Unstamped'`)).rejects.toThrow();
  await prepareActionWorkspaceBaseline(afterFailure.db, request, factory);
  afterFailure.close();
  const afterCandidate = await open();
  await expect(afterCandidate.db.run(sql`UPDATE scope SET name='Unstamped'`)).rejects.toThrow();
  expect((await activateActionWorkspaceBaseline(afterCandidate.db, request)).changed).toBe(true);
  afterCandidate.close();
  const active = await open();
  await (await openCapturedWorkspace(active.db)).verify();
  expect((await active.db.values(sql`SELECT name FROM scope`))[0][0]).toBe("Repaired");
  expect((await activateActionWorkspaceBaseline(active.db, request)).changed).toBe(false);
  expect(repair).toHaveBeenCalledTimes(1);
});
it("resumes a failed activation read-back without repeating committed migration work", async () => {
  const { handle, request } = await fixture();
  const repair = vi.fn(
    async (tx: Parameters<Parameters<typeof runActionWorkspaceMigrationBatch>[3]>[0]) => {
      await tx.run(sql`UPDATE scope SET name='Repaired' WHERE id='s'`);
    },
  );
  await runActionWorkspaceMigrationBatch(handle.db, request, 0, repair);
  await prepareActionWorkspaceBaseline(handle.db, request, factory);
  const corrupted = afterStatement(handle.db, async (statement, tx) => {
    if (statement.startsWith("UPDATE action_workspace_transition SET state='completed'"))
      await tx.run(
        sql`UPDATE action_workspace_enrollment SET descriptor=json_set(descriptor,'$.epochId','wrong')`,
      );
  });
  await expect(activateActionWorkspaceBaseline(corrupted, request)).rejects.toThrow();
  handle.close();
  const resumed = await open();
  expect(
    (
      await resumed.db.values(
        sql`SELECT json_extract(descriptor,'$.epochId') FROM action_workspace_enrollment`,
      )
    )[0][0],
  ).toBe(request.sourceEpochId);
  expect((await resumed.db.values(sql`SELECT count(*) FROM action_workspace_baseline`))[0][0]).toBe(
    1,
  );
  expect(
    await resumed.db.values(sql`SELECT state FROM local_asset_manifest WHERE state='retained'`),
  ).toHaveLength(2);
  await expect(resumed.db.run(sql`UPDATE scope SET name='Unstamped'`)).rejects.toThrow();
  expect(await runActionWorkspaceMigrationBatch(resumed.db, request, 0, repair)).toEqual({
    changed: false,
  });
  expect(repair).toHaveBeenCalledOnce();
  expect((await activateActionWorkspaceBaseline(resumed.db, request)).changed).toBe(true);
  await (await openCapturedWorkspace(resumed.db)).verify();
});

it("serializes competing batch callbacks and preserves committed progress after waiting writers retry", async () => {
  const { handle, request } = await fixture();
  const second = await open();
  await second.db.values(sql`PRAGMA busy_timeout=1`);
  const entered = Promise.withResolvers<void>(),
    proceed = Promise.withResolvers<void>();
  const wrapped = createDatabaseAdapter(new Proxy(handle.db, {}), {
    read: (work) => withReadTx(handle.db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(handle.db, async (tx) => {
        const result = await work(tx);
        entered.resolve();
        await proceed.promise;
        return result;
      }),
  });
  const callback = vi.fn(
    async (tx: Parameters<Parameters<typeof runActionWorkspaceMigrationBatch>[3]>[0]) => {
      await tx.run(sql`UPDATE scope SET name='Once' WHERE id='s'`);
    },
  );
  const pending = runActionWorkspaceMigrationBatch(wrapped, request, 0, callback),
    settled = pending.then(
      (result) => ({ result, error: null }),
      (error) => ({ result: null, error }),
    );
  try {
    await Promise.race([
      entered.promise,
      settled.then((value) => {
        throw value.error ?? Error("Batch ended early");
      }),
    ]);
    const duplicate = vi.fn(async () => {});
    await expect(
      runActionWorkspaceMigrationBatch(second.db, request, 0, duplicate),
    ).rejects.toThrow();
    expect(duplicate).not.toHaveBeenCalled();
    expect(
      (
        await second.db.values(
          sql`SELECT next_batch FROM action_workspace_transition WHERE id='migration'`,
        )
      )[0][0],
    ).toBe(0);
    proceed.resolve();
    expect((await settled).error).toBeNull();
    expect((await runActionWorkspaceMigrationBatch(second.db, request, 0, duplicate)).changed).toBe(
      false,
    );
    expect(callback).toHaveBeenCalledTimes(1);
    expect(duplicate).not.toHaveBeenCalled();
    await expect(second.db.run(sql`UPDATE scope SET name='Unstamped'`)).rejects.toThrow();
  } finally {
    proceed.resolve();
    await settled;
  }
});
