import { expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sql } from "drizzle-orm";
import * as schema from "../../db/schema.js";
import { openDb } from "../../db/client.js";
import { brandDb, migrateNodeDatabase } from "../../db/tx.js";
import { fileDbUrl } from "../../lib/db-url.js";
import {
  enrollEmptyActionWorkspace,
  readActionWorkspaceEnrollment,
  createActionHistoryCaptureHooks,
  runActionGroup,
  type ActionFrameAccess,
  createActionBindings,
} from "@kozane/core/actions";
import { defineActionRegistry } from "../../../../core/src/actions/registry.js";
import { migrations } from "@kozane/core/migrations";
import type { DB, Tx } from "@kozane/core/database";

const identity = { workspaceId: "workspace", deviceId: "device", epochId: "epoch" };
function record(db: DB, label: string) {
  const registry = defineActionRegistry<{ root: {} }, { db: Tx; actions: ActionFrameAccess }>({
    contractVersion: 1,
    schemaVersions: [migrations.at(-1)!.idx],
    definitions: {
      root: {
        eligibility: "syncable",
        prepare: () => ({}),
        replay: (_input, { context }) =>
          context.db.run(sql`INSERT INTO namespace VALUES(${label},${label},0)`),
      },
    },
  });
  return runActionGroup({
    db,
    registry,
    schemaVersion: migrations.at(-1)!.idx,
    invocation: { id: label, kind: "root", contractVersion: 1, input: {} },
    bindings: createActionBindings({
      mode: "record",
      allocateId: () => label + "-child",
      now: () => 1700000000,
    }),
    createContext: (actions, db) => ({ actions, db }),
    ...createActionHistoryCaptureHooks({
      ...identity,
      id: label + "-set",
      source: "origin",
      hlc: "1:0",
      schemaVersion: migrations.at(-1)!.idx,
    }),
  });
}
it("retains enrollment and raw-write guards across connections and a complete close and reopen", async () => {
  const root = mkdtempSync(join(tmpdir(), "kozane-workspace-enrollment-"));
  const url = fileDbUrl(join(root, "db.sqlite"));
  let opened = await openDb(url);
  let other: Awaited<ReturnType<typeof openDb>> | undefined;
  try {
    await migrateNodeDatabase(opened.db, { migrationsFolder: resolve("drizzle") });
    const authority = await enrollEmptyActionWorkspace(opened.db, identity);
    other = await openDb(url);
    expect(await readActionWorkspaceEnrollment(other.db)).toEqual(authority);
    await expect(other.db.run(sql`INSERT INTO namespace VALUES('raw','Raw',0)`)).rejects.toThrow();
    await record(opened.db, "first");
    other.close();
    other = undefined;
    opened.close();
    opened = await openDb(url);
    expect(await readActionWorkspaceEnrollment(opened.db)).toEqual(authority);
    await expect(
      opened.db.run(sql`UPDATE namespace SET name='Raw' WHERE id='first'`),
    ).rejects.toThrow();
    await record(opened.db, "second");
    expect(
      (await opened.db.values(sql`SELECT id FROM action ORDER BY seq`)).map((row) => row[0]),
    ).toEqual(["first", "second"]);
    expect(await opened.db.values(sql`SELECT 1 FROM action_capture_scope`)).toHaveLength(0);
  } finally {
    other?.close();
    opened.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it("rolls back enrolled capture after the native driver's commit rejects and permits a clean retry", async () => {
  const root = mkdtempSync(join(tmpdir(), "kozane-enrolled-commit-"));
  const client = createClient({ url: fileDbUrl(join(root, "db.sqlite")) });
  let fail = false;
  const failure = new Error("native commit rejected");
  const proxy = new Proxy(client, {
    get(target, key) {
      if (key === "transaction")
        return async (...args: Parameters<Client["transaction"]>) => {
          const tx = await target.transaction(...args);
          return new Proxy(tx, {
            get(target, key) {
              if (key === "commit" && fail)
                return async () => {
                  throw failure;
                };
              if (key === "executeMultiple")
                return async (statement: string) => {
                  if (fail && statement.trim().toUpperCase() === "COMMIT") throw failure;
                  return target.executeMultiple(statement);
                };
              const value = Reflect.get(target, key, target);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
        };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  try {
    await client.execute("PRAGMA foreign_keys=ON");
    await client.execute("PRAGMA recursive_triggers=ON");
    const db = brandDb(drizzle({ client: proxy, schema }));
    await migrateNodeDatabase(db, { migrationsFolder: resolve("drizzle") });
    await enrollEmptyActionWorkspace(db, identity);
    fail = true;
    await expect(record(db, "failed")).rejects.toMatchObject({ cause: failure });
    fail = false;
    expect(await db.values(sql`SELECT 1 FROM namespace`)).toHaveLength(0);
    expect(await db.values(sql`SELECT 1 FROM action`)).toHaveLength(0);
    expect(await db.values(sql`SELECT 1 FROM action_capture_scope`)).toHaveLength(0);
    expect(await db.values(sql`SELECT 1 FROM sqlite_temp_schema`)).toHaveLength(0);
    await record(db, "retry");
    expect((await db.values(sql`SELECT id FROM action`))[0][0]).toBe("retry");
  } finally {
    client.close();
    rmSync(root, { recursive: true, force: true });
  }
});
