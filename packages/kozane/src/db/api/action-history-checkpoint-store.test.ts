import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  withTx,
  withReadTx,
  createDatabaseAdapter,
  type Tx,
  type DatabaseHandle,
} from "../../../../core/src/database.js";
import {
  rememberActionHistoryCheckpoint,
  rememberActionHistoryCheckpointInTx,
} from "../../../../core/src/actions/action-history-checkpoint-store.js";
import {
  rememberLocalRecoveryCheckpoint,
  readLocalRecoveryCheckpoint,
} from "../../../../core/src/actions/local-recovery-store.js";
import {
  rememberSharedRecoveryCheckpoint,
  readSharedRecoveryCheckpoint,
} from "../../../../core/src/actions/shared-recovery-store.js";
import {
  rememberSharedRecoveryExecutionCheckpoint,
  readSharedRecoveryExecutionCheckpoint,
} from "../../../../core/src/actions/shared-recovery-execution-store.js";
import {
  rememberSharedRecoveryActionCheckpoint,
  requireStoredSharedRecoveryActionCheckpoint,
  readSharedRecoveryActionCheckpoint,
} from "../../../../core/src/actions/shared-recovery-action-store.js";
import { migrations } from "../../../../core/src/generated/migrations.js";
import { captureRowSql } from "../../../../core/src/actions/sql-codec.js";
import { canonicalSchemaManifest } from "../../../../core/src/generated/schema-manifest.js";
import { actionHistoryCheckpointFixture as fixture } from "../../test-utils/action-history-checkpoint.js";
import { captureHistoryWriterState as state } from "../../test-utils/action-history-writer.js";

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const catalogs = [
  "local_recovery_checkpoint",
  "local_recovery_shared_history",
  "local_recovery_executions",
  "local_recovery_actions",
];
function another<T>(input: T, checkpointId: string): T {
  const value = structuredClone(input);
  function visit(node: any) {
    if (node === null || typeof node !== "object") return;
    if (Object.hasOwn(node, "checkpointId")) node.checkpointId = checkpointId;
    for (const value of Object.values(node)) visit(value);
  }
  visit(value);
  return value;
}
async function selectedRows(tx: Tx, checkpointId: string) {
  const result: Record<string, string[]> = {};
  for (const table of catalogs) {
    const columns = canonicalSchemaManifest
      .find((entry) => entry.type === "table" && entry.name === table)!
      .columns!.map((column) => String(column[1]));
    result[table] = (
      await tx.values(
        sql`SELECT ${sql.raw(captureRowSql(columns))} FROM ${sql.identifier(table)} WHERE checkpoint_id=${checkpointId}`,
      )
    ).map((row) => String(row[0]));
  }
  return result;
}
const readers = [
  readLocalRecoveryCheckpoint,
  readSharedRecoveryCheckpoint,
  readSharedRecoveryExecutionCheckpoint,
  readSharedRecoveryActionCheckpoint,
];

it("registers all four exact captured descriptors and verifies stored payloads from their catalogs", async () => {
  const f = await fixture(),
    before = await state(f.db);
  const result = await rememberActionHistoryCheckpoint(f.db, f.checkpoints);
  expect(result).toEqual({ checkpoints: f.checkpoints, changed: true });
  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(result.checkpoints.actions)).toBe(true);
  const { schemaId: _, ...key } = f.checkpoints.local.identity;
  const values = await withReadTx(f.db, async (tx) =>
    Promise.all(readers.map((read) => read(tx, key))),
  );
  expect(values[0]).toEqual(f.checkpoints.local);
  for (const [n, kind] of (["shared", "executions", "actions"] as const).entries())
    expect(values[n + 1]).toEqual({
      checkpoint: f.checkpoints[kind],
      localCheckpoint: f.checkpoints.local,
    });
  await requireStoredSharedRecoveryActionCheckpoint(
    f.db,
    f.captured.actions.payload,
    f.checkpoints.local.identity,
    f.captured.executions.payload,
    f.captured.shared.payload,
  );
  const after = await state(f.db);
  for (const table of Object.keys(before))
    if (!catalogs.includes(table)) expect(after[table]).toEqual(before[table]);
  const receipt = await withTx(f.db, (tx) => selectedRows(tx, "checkpoint"));
  vi.spyOn(Date, "now").mockImplementation(() => {
    throw Error("Retry must not allocate a timestamp");
  });
  expect((await rememberActionHistoryCheckpoint(f.db, f.checkpoints)).changed).toBe(false);
  expect(await withTx(f.db, (tx) => selectedRows(tx, "checkpoint"))).toEqual(receipt);
});

it.each([0, 1, 2, 3, 4])(
  "completes a matching %i-catalog prefix without replacing existing metadata",
  async (count) => {
    const f = await fixture(),
      { local, shared, executions, actions } = f.checkpoints;
    const register = [
      () => rememberLocalRecoveryCheckpoint(f.db, local),
      () => rememberSharedRecoveryCheckpoint(f.db, shared),
      () => rememberSharedRecoveryExecutionCheckpoint(f.db, executions),
      () => rememberSharedRecoveryActionCheckpoint(f.db, actions),
    ];
    for (const step of register.slice(0, count)) await step();
    for (const table of catalogs.slice(0, count))
      await f.db.run(sql`UPDATE ${sql.identifier(table)} SET created_at=9007199254740993`);
    const before = await withTx(f.db, (tx) => selectedRows(tx, "checkpoint"));
    expect((await rememberActionHistoryCheckpoint(f.db, f.checkpoints)).changed).toBe(count < 4);
    const after = await withTx(f.db, (tx) => selectedRows(tx, "checkpoint"));
    for (const table of catalogs.slice(0, count)) expect(after[table]).toEqual(before[table]);
    for (const table of catalogs) expect(after[table]).toHaveLength(1);
  },
);

it("reconnects a matching retained action descriptor after its source catalogs disappeared", async () => {
  const f = await fixture();
  await rememberActionHistoryCheckpoint(f.db, f.checkpoints);
  for (const table of catalogs.slice(0, 3))
    await f.db.run(sql`DELETE FROM ${sql.identifier(table)}`);
  await f.db.run(sql`UPDATE local_recovery_actions SET created_at=X'00ff'`);
  const before = (await withTx(f.db, (tx) => selectedRows(tx, "checkpoint")))
    .local_recovery_actions;
  expect((await rememberActionHistoryCheckpoint(f.db, f.checkpoints)).changed).toBe(true);
  expect(
    (await withTx(f.db, (tx) => selectedRows(tx, "checkpoint"))).local_recovery_actions,
  ).toEqual(before);
});

it.each(catalogs)(
  "refuses different existing contents in %s without changing any rows",
  async (table) => {
    const f = await fixture();
    await rememberActionHistoryCheckpoint(f.db, f.checkpoints);
    await f.db.run(
      sql`UPDATE ${sql.identifier(table)} SET descriptor=json_set(descriptor,'$.sha256',${"f".repeat(64)})`,
    );
    const before = await state(f.db);
    await expect(rememberActionHistoryCheckpoint(f.db, f.checkpoints)).rejects.toThrow("conflicts");
    expect(await state(f.db)).toEqual(before);
  },
);

it.each(
  catalogs.flatMap((table) => [
    [table, "suppressed", `BEFORE INSERT ON ${table} BEGIN SELECT RAISE(IGNORE); END`],
    [table, "deleted", `AFTER INSERT ON ${table} BEGIN DELETE FROM ${table}; END`],
    [
      table,
      "timestamp",
      `AFTER INSERT ON ${table} BEGIN UPDATE ${table} SET created_at=9007199254740993; END`,
    ],
    [
      table,
      "descriptor",
      `AFTER INSERT ON ${table} BEGIN UPDATE ${table} SET descriptor=json_set(descriptor,'$.sha256','${"f".repeat(64)}'); END`,
    ],
  ]),
)("rolls back the whole registration after a %s %s trigger", async (_table, _fault, trigger) => {
  const f = await fixture();
  await f.db.run(sql.raw(`CREATE TRIGGER interfere ${trigger}`));
  const before = await state(f.db);
  await expect(rememberActionHistoryCheckpoint(f.db, f.checkpoints)).rejects.toThrow(
    "catalog receipts",
  );
  expect(await state(f.db)).toEqual(before);
  await f.db.run(sql`DROP TRIGGER interfere`);
  expect((await rememberActionHistoryCheckpoint(f.db, f.checkpoints)).changed).toBe(true);
});

it.each([
  ["earlier receipt", "UPDATE local_recovery_checkpoint SET created_at=9007199254740993"],
  [
    "source binding",
    `UPDATE local_recovery_actions SET local_descriptor=json_set(local_descriptor,'$.sha256','${"f".repeat(64)}')`,
  ],
  ["shared rows", "UPDATE namespace SET name='Changed'"],
  ["local rows", "UPDATE taskspace_local SET path='Changed'"],
  ["migration history", "UPDATE __drizzle_migrations SET created_at=created_at+1"],
  ["sequence", "UPDATE sqlite_sequence SET seq=seq+1 WHERE name='action'"],
  ["context", "UPDATE action_context SET mode='restore'"],
])(
  "rolls back all catalogs and dependent writes after a trigger changes %s",
  async (_fault, statement) => {
    const f = await fixture();
    await f.db.run(
      sql.raw(
        `CREATE TRIGGER interfere AFTER INSERT ON local_recovery_actions BEGIN ${statement}; END`,
      ),
    );
    const before = await state(f.db);
    await expect(
      withTx(f.db, async (tx) => {
        await tx.run(sql`UPDATE namespace SET name='Outer work'`);
        await rememberActionHistoryCheckpointInTx(tx, f.checkpoints);
      }),
    ).rejects.toThrow();
    expect(await state(f.db)).toEqual(before);
  },
);

it.each([
  "9007199254740993",
  "1.0000000000000002",
  "X'00ff80'",
  "'opaque'||char(0)||'🪁'",
  "CAST('1e999' AS REAL)",
  "CAST(X'80ff00' AS TEXT)",
])("preserves unrelated opaque catalog timestamps %s", async (timestamp) => {
  const f = await fixture();
  await rememberActionHistoryCheckpoint(f.db, another(f.checkpoints, "earlier"));
  for (const table of catalogs)
    await f.db.run(sql.raw(`UPDATE ${table} SET created_at=${timestamp}`));
  const before = await withTx(f.db, (tx) => selectedRows(tx, "earlier"));
  await rememberActionHistoryCheckpoint(f.db, f.checkpoints);
  expect(await withTx(f.db, (tx) => selectedRows(tx, "earlier"))).toEqual(before);
});

it("refuses changes to another checkpoint's opaque evidence", async () => {
  const f = await fixture();
  await rememberActionHistoryCheckpoint(f.db, another(f.checkpoints, "earlier"));
  await f.db.run(sql`UPDATE local_recovery_checkpoint SET created_at=9007199254740993`);
  await f.db.run(
    sql`CREATE TRIGGER interfere AFTER INSERT ON local_recovery_actions BEGIN UPDATE local_recovery_checkpoint SET created_at=9007199254740995 WHERE checkpoint_id='earlier'; END`,
  );
  const before = await state(f.db);
  await expect(rememberActionHistoryCheckpoint(f.db, f.checkpoints)).rejects.toThrow(
    "catalog receipts",
  );
  expect(await state(f.db)).toEqual(before);
});

it("rolls back all descriptors after a failed owning commit and permits a clean retry", async () => {
  const f = await fixture(),
    before = await state(f.db);
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.db, async (tx) => {
        const result = await work(tx);
        await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
        await tx.run(
          sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
        );
        await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
        return result;
      }),
  });
  await expect(rememberActionHistoryCheckpoint(db, f.checkpoints)).rejects.toThrow();
  expect(await state(f.db)).toEqual(before);
  expect((await rememberActionHistoryCheckpoint(f.db, f.checkpoints)).changed).toBe(true);
});

it("reuses the caller's owning transaction and rolls back with its later work", async () => {
  const f = await fixture(),
    before = await state(f.db),
    failure = Error("Later failure");
  await expect(
    withTx(f.db, async (tx) => {
      expect((await rememberActionHistoryCheckpointInTx(tx, f.checkpoints)).changed).toBe(true);
      await tx.run(sql`UPDATE namespace SET name='Outer change'`);
      throw failure;
    }),
  ).rejects.toBe(failure);
  expect(await state(f.db)).toEqual(before);
  expect(() => rememberActionHistoryCheckpointInTx(f.db as unknown as Tx, f.checkpoints)).toThrow(
    "owning transaction",
  );
});

it("owns all descriptor inputs before opening the write boundary", async () => {
  const f = await fixture(),
    input = structuredClone(f.checkpoints);
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) => {
      (input.local as any).sha256 = "f".repeat(64);
      return withTx(f.db, work);
    },
  });
  expect((await rememberActionHistoryCheckpoint(db, input)).checkpoints).toEqual(f.checkpoints);
});

it("refuses getters and mismatched source bindings before opening a transaction", async () => {
  const f = await fixture(),
    read = vi.fn(),
    write = vi.fn(),
    db = createDatabaseAdapter(new Proxy(f.db, {}), { read, write });
  const getter = vi.fn(() => f.checkpoints.local);
  const accessor = Object.defineProperty(
    {
      shared: f.checkpoints.shared,
      executions: f.checkpoints.executions,
      actions: f.checkpoints.actions,
    },
    "local",
    { enumerable: true, get: getter },
  );
  expect(() => rememberActionHistoryCheckpoint(db, accessor as any)).toThrow("plain data");
  const input = structuredClone(f.checkpoints);
  (input.actions.checkpoint as any).sha256 = "f".repeat(64);
  expect(() => rememberActionHistoryCheckpoint(db, input)).toThrow("source bindings");
  expect(getter).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it("registers known historical descriptors as metadata without changing the current schema", async () => {
  const f = await fixture(),
    input: any = structuredClone(f.checkpoints),
    before = await state(f.db);
  function historical(value: any) {
    if (!value || typeof value !== "object") return;
    if (Object.hasOwn(value, "schemaId")) value.schemaId = migrations[30].id;
    for (const child of Object.values(value)) historical(child);
  }
  historical(input);
  expect((await rememberActionHistoryCheckpoint(f.db, input)).changed).toBe(true);
  expect((await state(f.db)).schema).toEqual(before.schema);
  expect((await state(f.db)).__drizzle_migrations).toEqual(before.__drizzle_migrations);
});

it.each(["storage", "migration history"])(
  "refuses altered %s without repairing existing evidence",
  async (fault) => {
    const f = await fixture();
    if (fault === "storage")
      await f.db.run(sql`ALTER TABLE local_recovery_actions ADD COLUMN unexpected TEXT`);
    else
      await f.db.run(
        sql`DELETE FROM __drizzle_migrations WHERE created_at=(SELECT max(created_at) FROM __drizzle_migrations)`,
      );
    const before = await state(f.db);
    await expect(rememberActionHistoryCheckpoint(f.db, f.checkpoints)).rejects.toThrow();
    expect(await state(f.db)).toEqual(before);
  },
);
