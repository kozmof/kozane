import { afterEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sql } from "drizzle-orm";
import { openDb, type OpenedDb } from "../../db/client.js";
import { migrateNodeDatabase } from "../../db/tx.js";
import { createServiceContext, withReadTx } from "../../db/database.js";
import { create as createNamespace } from "../../services/namespaces.js";
import { fileDbUrl } from "../db-url.js";
import { openServiceDb } from "./service-database.js";
import { admitWorkspaceEnrollment, admittedWorkspaceEnrollment } from "./enrollment-admission.js";
import { ensureManagedWorkspaceEnrollment } from "./workspace-startup.js";

const context = createServiceContext();
const roots: string[] = [];
const connections: OpenedDb[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const opened of connections.splice(0)) opened.close();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await fs.mkdtemp(join(tmpdir(), "kozane-enrollment-admission-"));
  roots.push(root);
  await fs.mkdir(join(root, ".kozane"));
  const url = fileDbUrl(join(root, ".kozane", "kozane.db"));
  const raw = await openDb(url);
  connections.push(raw);
  await migrateNodeDatabase(raw.db, { migrationsFolder: resolve("drizzle") });
  const opened = await openServiceDb(url, root);
  connections.push(opened);
  await ensureManagedWorkspaceEnrollment(opened.db);
  return { db: opened.db, other: raw.db };
}
const block = sql`INSERT INTO action_workspace_transition(id,request,source,state)
  VALUES('blocked','{}','{}','prepared')`;

it("answers repeated admission without another transaction and survives captured writes", async () => {
  const { db } = await fixture();
  const enrollment = await admittedWorkspaceEnrollment(db);
  expect(enrollment).toMatchObject({ version: 1 });
  const transaction = vi.spyOn(
    Reflect.get(db, "$client") as { transaction: () => unknown },
    "transaction",
  );
  for (let n = 0; n < 5; n++) await ensureManagedWorkspaceEnrollment(db);
  expect(transaction).not.toHaveBeenCalled();
  transaction.mockRestore();
  await createNamespace(db, context, { name: "Captured" });
  expect(await admittedWorkspaceEnrollment(db)).toEqual(enrollment);
});

it("does not admit a handle that never completed validation", async () => {
  const { other } = await fixture();
  expect(await admittedWorkspaceEnrollment(other)).toBeNull();
  expect(await withReadTx(other, (tx) => admitWorkspaceEnrollment(other, tx))).not.toBeNull();
  expect(await admittedWorkspaceEnrollment(other)).not.toBeNull();
});

it("observes a transition started by another connection and refuses the write", async () => {
  const { db, other } = await fixture();
  expect(await admittedWorkspaceEnrollment(db)).not.toBeNull();
  await other.run(block);
  expect(await admittedWorkspaceEnrollment(db)).toBeNull();
  await expect(createNamespace(db, context, { name: "Refused" })).rejects.toThrow(
    "blocked by a transition",
  );
  expect((await db.values(sql`SELECT count(*) FROM action`))[0][0]).toBe(0);
});
