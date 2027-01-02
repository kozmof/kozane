/** Reuse of verified state between captured writes on one kept connection. */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createClient } from "@libsql/client";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { countedTableNames } from "../../../../core/src/actions/verified-state.js";
import { openDb, type OpenedDb } from "../../db/client.js";
import { createServiceContext, withTx } from "../../db/database.js";
import * as schema from "../../db/schema.js";
import { serviceWorkspaceFile } from "../../db/service-action-host.js";
import { brandDb, closeNodeDatabase, migrateNodeDatabase } from "../../db/tx.js";
import * as cards from "../../services/cards.js";
import * as layers from "../../services/layers.js";
import * as namespaces from "../../services/namespaces.js";
import * as partitions from "../../services/partitions.js";
import { fileDbUrl } from "../db-url.js";
import { bindEnrolledServiceActions } from "./enrolled-service-actions.js";
import { inBackground } from "../../db/internal/background-work.js";
import { nodeCommitRevision } from "../../db/tx.js";
import { prepareHistory } from "./history-warmup.js";
import { storeImage } from "./image-assets.js";
import { openServiceDb } from "./service-database.js";
import { ensureManagedWorkspaceEnrollment } from "./workspace-startup.js";

vi.setConfig({ testTimeout: 30_000 });

interface Executor {
  execute(statement: unknown): Promise<{ rows: object[] }>;
  executeMultiple(statements: string): Promise<void>;
}
const probe = createClient({ url: "file::memory:" });
const driver = Object.getPrototypeOf(probe) as Executor;
// Connections without a source run each transaction through this separate class.
const transactions = Object.getPrototypeOf(await probe.transaction("deferred")) as Executor;
const executeTransaction = transactions.execute;
probe.close();
const { execute, executeMultiple } = driver;
const text = (statement: unknown) =>
  typeof statement === "string" ? statement : (statement as { sql: string }).sql;
const context = createServiceContext();
const roots: string[] = [];
const opened: OpenedDb[] = [];
afterEach(async () => {
  Object.assign(driver, { execute, executeMultiple });
  transactions.execute = executeTransaction;
  vi.useRealTimers();
  for (const connection of opened.splice(0)) connection.close();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

let template: Promise<string> | undefined;
afterAll(async () => {
  if (template) await fs.rm(await template, { recursive: true, force: true });
});
/** An enrolled workspace with one namespace, prepared once and copied for each test. */
async function prepareTemplate() {
  const root = await fs.mkdtemp(join(tmpdir(), "kozane-reuse-template-"));
  await fs.mkdir(join(root, ".kozane"));
  const url = fileDbUrl(join(root, ".kozane", "kozane.db"));
  const raw = await openDb(url);
  await migrateNodeDatabase(raw.db, { migrationsFolder: resolve("drizzle") });
  raw.close();
  const service = await openServiceDb(url, root);
  await ensureManagedWorkspaceEnrollment(service.db);
  await namespaces.create(service.db, context, { name: "first" });
  service.close();
  return root;
}
async function fixture() {
  const root = await fs.mkdtemp(join(tmpdir(), "kozane-reuse-"));
  roots.push(root);
  await fs.cp(await (template ??= prepareTemplate()), root, { recursive: true });
  const path = join(root, ".kozane", "kozane.db");
  const other = await openDb(fileDbUrl(path));
  opened.push(other);
  const service = await openServiceDb(fileDbUrl(path), root);
  opened.push(service);
  const add = (name: string) => namespaces.create(service.db, context, { name });
  /** Commit through another connection without changing any row or the final schema. */
  const disturb = async () => {
    await other.db.run(sql`CREATE TABLE disturbance(a)`);
    await other.db.run(sql`DROP TABLE disturbance`);
  };
  /** Another handle that opens a connection for every transaction, so it verifies every step. */
  const unkept = () => {
    const db = brandDb(drizzle(createClient({ url: fileDbUrl(path) }), { schema }));
    opened.push({ db, close: () => closeNodeDatabase(db) });
    bindEnrolledServiceActions(db, serviceWorkspaceFile(service.db)!);
    return db;
  };
  return { root, db: service.db, other: other.db, path, add, disturb, unkept };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Count the reads of the complete schema or retained history during an operation. */
async function completeReads(
  operation: () => Promise<unknown>,
  match = /FROM main\.sqlite_schema ORDER BY|FROM "action_effect" UNION ALL/,
): Promise<number> {
  let complete = 0;
  const observe = (original: Executor["execute"]): Executor["execute"] =>
    function (this: Executor, statement) {
      if (match.test(text(statement))) complete++;
      return original.call(this, statement);
    };
  driver.execute = observe(execute);
  transactions.execute = observe(executeTransaction);
  try {
    await operation();
  } finally {
    driver.execute = execute;
    transactions.execute = executeTransaction;
  }
  return complete;
}
const reuses = async (operation: () => Promise<unknown>) => (await completeReads(operation)) === 0;
/** Run a hidden statement on the writer connection right after the first matching statement. */
function inject(match: RegExp, hidden: string, target = driver) {
  const outcome = { fired: 0, applied: false };
  const observed = target.execute;
  const direct = target === driver ? execute : executeTransaction;
  target.execute = async function (this: Executor, statement) {
    const result = await observed.call(this, statement);
    if (!outcome.fired && match.test(text(statement))) {
      outcome.fired++;
      const observe = async () =>
        Object.values(
          (
            await direct.call(
              this,
              "SELECT total_changes()||':'||(SELECT schema_version FROM pragma_schema_version)||':'||(SELECT count(*) FROM sqlite_temp_schema)",
            )
          ).rows[0],
        )[0];
      const before = await observe();
      // SQLite refuses some changes itself. The operation then continues unchanged.
      await direct.call(this, hidden).catch(() => {});
      outcome.applied = (await observe()) !== before;
    }
    return result;
  };
  return outcome;
}
const count = async (db: Fixture["db"], table: string) =>
  Number((await db.values(sql.raw(`SELECT count(*) FROM ${table}`)))[0][0]);
const upload = (n: number) =>
  `INSERT INTO local_image_upload(filename,byte_length,sha256,state,created_at,abandoned_at,abandon_reason) VALUES('01900000-0000-7000-8000-00000000000${n}.png',1,'${"a".repeat(64)}','abandoned',1,2,'r')`;

it("reads complete history only for the first of consecutive writes", async () => {
  const f = await fixture();
  expect(await reuses(() => f.add("a"))).toBe(false);
  for (const name of ["b", "c", "d"]) expect(await reuses(() => f.add(name))).toBe(true);
  expect(await count(f.db, "action")).toBe(5);
  // A write that changes nothing leaves the verified state usable.
  await withTx(f.db, (tx) => tx.run(sql`UPDATE local_image_upload SET state=state WHERE 0`));
  expect(await reuses(() => f.add("e"))).toBe(true);
});

it("reads retained history once in a first write", async () => {
  const f = await fixture();
  const reads = (db: Fixture["db"], name: string) =>
    completeReads(() => namespaces.create(db, context, { name }), /FROM "action_effect" UNION ALL/);
  expect(await reads(f.unkept(), "a")).toBeGreaterThan(2);
  expect(await reads(f.db, "b")).toBe(1);
  expect(await reads(f.db, "c")).toBe(0);
  await f.disturb();
  expect(await reads(f.db, "d")).toBe(1);
});

it("refuses history that was altered before the first write", async () => {
  const f = await fixture();
  const definition = (
    await f.other.values(sql`SELECT sql FROM sqlite_schema WHERE name='action_effect_update'`)
  )[0][0];
  await f.other.run(sql`DROP TRIGGER action_effect_update`);
  await f.other.run(sql`UPDATE action_effect SET after_image=replace(after_image,'first','x')`);
  await f.other.run(sql.raw(String(definition)));
  await expect(f.add("a")).rejects.toThrow();
  expect(await count(f.db, "action")).toBe(1);
});

const interruptions: [string, (f: Fixture) => Promise<unknown>][] = [
  ["another connection changes the schema", (f) => f.disturb()],
  ["another connection writes a local row", (f) => f.other.run(sql.raw(upload(1)))],
  ["the writer runs an uncaptured write", (f) => withTx(f.db, (tx) => tx.run(sql.raw(upload(2))))],
  [
    "a transaction rolls back",
    (f) =>
      withTx(f.db, async (tx) => {
        await tx.run(sql.raw(upload(3)));
        throw new Error("stop");
      }).catch(() => {}),
  ],
  [
    "another service handle adds a namespace",
    async (f) => {
      const second = await openServiceDb(fileDbUrl(f.path), roots.at(-1)!);
      await namespaces.create(second.db, context, { name: "second" });
      second.close();
    },
  ],
  [
    "another process writes a local row",
    async (f) => {
      const load = createRequire(import.meta.url).resolve("@libsql/client");
      execFileSync(
        process.execPath,
        [
          "-e",
          `const {createClient}=require(process.argv[1]);const c=createClient({url:process.argv[2]});c.execute(process.argv[3]).then(()=>c.close())`,
          load,
          fileDbUrl(f.path),
          upload(4),
        ],
        { timeout: 30_000, killSignal: "SIGKILL" },
      );
    },
  ],
];
it.each(interruptions)("verifies completely after %s", async (_name, interrupt) => {
  const f = await fixture();
  await f.add("a");
  expect(await reuses(() => f.add("b"))).toBe(true);
  await interrupt(f);
  expect(await reuses(() => f.add("c"))).toBe(false);
  expect(await reuses(() => f.add("d"))).toBe(true);
});

it("keeps verified state across an image upload", async () => {
  const f = await fixture();
  await f.add("a");
  for (const name of ["b", "c"]) {
    await storeImage(f.root, f.db, "drawing.svg", Buffer.from("<svg/>"));
    expect(await reuses(() => f.add(name))).toBe(true);
  }
  expect(await count(f.db, "local_image_upload")).toBe(2);
});

it.each([
  ["reserves its name", /insert into "local_image_upload"/i],
  ["records its file", /update "local_image_upload" set "state"/i],
])("verifies completely when another row changes while an upload %s", async (_step, statement) => {
  const f = await fixture();
  await f.add("a");
  // The row keeps its value, so only the change count can show this write.
  const hidden = inject(statement, "UPDATE sqlite_sequence SET seq=seq WHERE name='action'");
  await storeImage(f.root, f.db, "drawing.svg", Buffer.from("<svg/>"));
  expect(hidden).toEqual({ fired: 1, applied: true });
  driver.execute = execute;
  expect(await reuses(() => f.add("b"))).toBe(false);
  expect(await reuses(() => f.add("c"))).toBe(true);
});

it("compares every image manifest once in each later write", async () => {
  const f = await fixture();
  await f.add("a");
  const reads: string[] = [];
  driver.execute = function (this: Executor, statement) {
    // These two reads cover the whole table. All others name their owner.
    if (/FROM local_asset_manifest (?:NOT INDEXED|WHERE 1)/.test(text(statement)))
      reads.push(text(statement));
    return execute.call(this, statement);
  };
  await f.add("b");
  expect(reads).toHaveLength(1);
  await f.disturb();
  await f.add("c");
  // Three comparisons and one read for the next write, which has nothing to compare with yet.
  expect(reads.length).toBeGreaterThan(3);
});

it("prepares a handle so that its first write reuses verified state", async () => {
  const f = await fixture();
  const rows = await count(f.db, "action");
  const revision = nodeCommitRevision(f.db);
  expect(await reuses(() => inBackground(() => prepareHistory(f.db)))).toBe(false);
  // Open boards load their data again only after a real change.
  expect(nodeCommitRevision(f.db)).toEqual(revision);
  expect(await count(f.db, "action")).toBe(rows);
  expect(await reuses(() => prepareHistory(f.db))).toBe(true);
  expect(await reuses(() => f.add("a"))).toBe(true);
  expect(await reuses(() => f.add("b"))).toBe(true);
});

it("does not trust a preparation after another change or with altered history", async () => {
  const f = await fixture();
  await prepareHistory(f.db);
  await f.disturb();
  expect(await reuses(() => f.add("a"))).toBe(false);

  const definition = (
    await f.other.values(sql`SELECT sql FROM sqlite_schema WHERE name='action_effect_update'`)
  )[0][0];
  await f.other.run(sql`DROP TRIGGER action_effect_update`);
  await f.other.run(sql`UPDATE action_effect SET after_image=replace(after_image,'"a"','"x"')`);
  await f.other.run(sql.raw(String(definition)));
  await expect(prepareHistory(f.db)).rejects.toThrow();
  await expect(f.add("b")).rejects.toThrow();
  expect(await count(f.db, "action")).toBe(2);
});

it("refuses history that another connection altered between writes", async () => {
  const f = await fixture();
  await f.add("a");
  await f.add("b");
  const definition = (
    await f.other.values(sql`SELECT sql FROM sqlite_schema WHERE name='action_effect_update'`)
  )[0][0];
  await f.other.run(sql`DROP TRIGGER action_effect_update`);
  await f.other.run(sql`UPDATE action_effect SET after_image=replace(after_image,'"b"','"x"')`);
  await f.other.run(sql.raw(String(definition)));
  await expect(f.add("c")).rejects.toThrow();
  expect(await count(f.db, "action")).toBe(3);
});

it("discards verified state after a failed operation and a failed commit", async () => {
  const f = await fixture();
  await f.add("a");
  await f.add("b");
  driver.execute = function (this: Executor, statement) {
    if (/INSERT INTO action_effect_set/.test(text(statement)))
      throw new Error("publication failed");
    return execute.call(this, statement);
  };
  await expect(f.add("failed")).rejects.toThrow();
  driver.execute = execute;
  expect(await reuses(() => f.add("c"))).toBe(false);
  expect(await reuses(() => f.add("d"))).toBe(true);

  driver.executeMultiple = async function (this: Executor, statements) {
    if (statements !== "COMMIT") return executeMultiple.call(this, statements);
    driver.executeMultiple = executeMultiple;
    await execute.call(this, "ROLLBACK");
    throw new Error("commit failed");
  };
  await expect(f.add("lost")).rejects.toThrow();
  expect(await reuses(() => f.add("e"))).toBe(false);
  expect(await reuses(() => f.add("f"))).toBe(true);
  const names = (await f.db.values(sql`SELECT name FROM namespace ORDER BY rowid`)).map(
    (r) => r[0],
  );
  expect(names).toEqual(expect.arrayContaining(["a", "b", "c", "d", "e", "f"]));
  expect(names).not.toEqual(expect.arrayContaining(["failed"]));
  expect(names).not.toEqual(expect.arrayContaining(["lost"]));
});

it("verifies every write through an adapter without a persistent writer", async () => {
  const f = await fixture();
  const db = f.unkept();
  for (const name of ["a", "b", "c"])
    expect(await reuses(() => namespaces.create(db, context, { name }))).toBe(false);
  expect(await count(f.db, "action")).toBe(4);
});

const hidden: [string, string][] = [
  [
    "migration row",
    "UPDATE __drizzle_migrations SET id=99 WHERE created_at=(SELECT max(created_at) FROM __drizzle_migrations)",
  ],
  [
    "migration hash",
    "UPDATE __drizzle_migrations SET hash='x' WHERE created_at=(SELECT max(created_at) FROM __drizzle_migrations)",
  ],
  ["schema", "CREATE TABLE hidden(a)"],
  ["dropped trigger", "DROP TRIGGER action_effect_update"],
  ["temporary object", "CREATE TEMP TABLE hidden(a)"],
  ["sequence", "UPDATE sqlite_sequence SET seq=seq+5 WHERE name='action'"],
  ["second sequence row", "INSERT INTO sqlite_sequence VALUES('action',9007199254740993)"],
  ["enrollment", "UPDATE action_workspace_enrollment SET descriptor='{}'"],
  ["history row", "UPDATE action SET input='{}' WHERE seq=1"],
  ["history deletion", "DELETE FROM action_effect"],
  ["effect image", "UPDATE action_effect SET after_image='{}'"],
  ["selection", "UPDATE action_workspace_selection SET position=position+9"],
  ["run context", "UPDATE action_workspace_run_context SET descriptor='{}'"],
  [
    "baseline manifest",
    "UPDATE local_asset_manifest SET verified_at=verified_at+1 WHERE owner_kind='baseline'",
  ],
  [
    "effect-set manifest",
    "UPDATE local_asset_manifest SET verified_at=verified_at+1 WHERE owner_kind='effect-set'",
  ],
  ["upload row", upload(5)],
  [
    "transition",
    "INSERT INTO action_workspace_transition(id,request,source,state) VALUES('t','{}','{}','pending')",
  ],
  [
    "boundary",
    "INSERT INTO action_workspace_boundary(singleton,transition_id,mode) SELECT 1,id,'migrate' FROM action_workspace_transition LIMIT 1",
  ],
  ["recovery installation", "INSERT INTO recovery_materialization DEFAULT VALUES"],
  ["shared row", "UPDATE namespace SET name='hidden'"],
];
const points: [string, RegExp][] = [
  ["inside the handler", /insert into "namespace"/i],
  ["during local publication", /insert into "local_asset_manifest"/i],
  ["after publication", /INSERT INTO action_workspace_selection/i],
];
it.each(
  points.flatMap(([where, match]) =>
    hidden.map(([what, statement]) => [what, where, match, statement] as const),
  ),
)(
  "treats a hidden %s change %s as complete verification does",
  async (what, where, match, statement) => {
    const outcome = async (mode: "complete" | "first" | "reused") => {
      const f = await fixture();
      await f.add("a");
      if (mode === "first") await f.disturb();
      const db = mode === "complete" ? f.unkept() : f.db;
      const before = await count(f.db, "action");
      let refused = false;
      let injected!: ReturnType<typeof inject>;
      const reused = await reuses(async () => {
        injected = inject(match, statement, mode === "complete" ? transactions : driver);
        await namespaces.create(db, context, { name: "target" }).catch(() => (refused = true));
      });
      expect(injected.fired).toBe(1);
      expect(reused).toBe(mode === "reused");
      expect(await count(f.db, "action")).toBe(refused ? before : before + 1);
      return { refused, applied: injected.applied };
    };
    const complete = await outcome("complete");
    // Complete verification does not read these again after publication. The others do.
    const stricter =
      where === "after publication" &&
      ["migration row", "sequence", "second sequence row"].includes(what);
    const expected = { ...complete, refused: complete.refused || stricter };
    expect(await outcome("first")).toEqual(expected);
    expect(await outcome("reused")).toEqual(expected);
  },
);

it("refuses an ignored insert that hides another write in the change count", async () => {
  const f = await fixture();
  await f.add("a");
  const { id } = await f.add("b");
  // An ignored insert records an effect without writing its row, one change short.
  const sameKey = `INSERT OR IGNORE INTO namespace VALUES('${id}','Skipped',0)`;
  const sameName =
    "INSERT OR IGNORE INTO layer(id,namespace_id,name,is_default) SELECT 'skipped',namespace_id,name,0 FROM layer LIMIT 1";
  for (const [ignored, extra, message] of [
    [sameKey, "", "Invalid insert effect"],
    [sameName, "", "Captured rows differ from their effects"],
    [sameName, upload(6), "Captured rows differ from their effects"],
  ]) {
    await f.add("verified again");
    const actions = await count(f.db, "action");
    let fired = 0;
    driver.execute = async function (this: Executor, statement) {
      const result = await execute.call(this, statement);
      if (!fired && /insert into "namespace"/i.test(text(statement))) {
        fired++;
        await execute.call(this, ignored);
        if (extra) await execute.call(this, extra);
      }
      return result;
    };
    await expect(f.add("target")).rejects.toThrow(message);
    driver.execute = execute;
    expect(fired).toBe(1);
    expect(await count(f.db, "action")).toBe(actions);
    expect(await count(f.db, "local_image_upload")).toBe(0);
  }
});

it("stores the same history with and without reuse", async () => {
  const record = async (mode: "complete" | "first" | "reused") => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1_800_000_000_000 });
    const kept = await fixture();
    const db = mode === "complete" ? kept.unkept() : kept.db;
    const f = {
      ...kept,
      db,
      add: (name: string) => namespaces.create(db, context, { name }),
    };
    const step = async <T>(operation: () => Promise<T>) => {
      if (mode === "first") await f.disturb();
      let result!: T;
      const reused = await reuses(async () => (result = await operation()));
      return { result, reused };
    };
    const seen: boolean[] = [];
    const run = async <T>(operation: () => Promise<T>) => {
      const { result, reused } = await step(operation);
      seen.push(reused);
      return result;
    };
    await run(() => f.add("first"));
    const namespace = await run(() => f.add("board"));
    const partition = await run(() =>
      partitions.create(f.db, context, namespace.id, { name: "partition" }),
    );
    const layer = await run(() => layers.create(f.db, context, namespace.id, { name: "layer" }));
    const made: { readonly id: string }[] = [];
    for (const content of ["one", "two", "日本語"])
      made.push(
        await run(() =>
          cards.create(f.db, context, namespace.id, {
            content,
            partitionId: partition.id,
            layerId: layer.id,
            posX: 1.5,
            posY: -2,
          }),
        ),
      );
    await run(() =>
      cards.update(f.db, context, namespace.id, made[0].id, {
        content: "First thought. Second thought",
      }),
    );
    await run(() => cards.squash(f.db, context, namespace.id, { cardId: made[0].id }));
    await run(() => cards.removeOne(f.db, context, namespace.id, made[2].id));
    // Storing the image writes only its own confirmed rows, so the next action reuses the state.
    const image = await storeImage(f.root, f.db, "drawing.svg", Buffer.from("<svg/>"));
    await run(() => f.add("after upload"));
    const drawing = await run(() =>
      cards.create(f.db, context, namespace.id, {
        content: `kozane-image:${image}`,
        partitionId: partition.id,
      }),
    );
    await run(() => cards.update(f.db, context, namespace.id, drawing.id, { content: "text" }));
    await run(() => partitions.remove(f.db, context, namespace.id, partition.id));
    const tables = [
      "action",
      "action_effect_set",
      "action_execution",
      "action_effect",
      "action_workspace_selection",
      "action_workspace_run_context",
      "local_asset_manifest",
      // SQLite stamps completed_at itself, so leave it out.
      "(SELECT rowid,filename,byte_length,sha256,state FROM local_image_upload)",
      "namespace",
      "partition",
      "layer",
      "card",
    ];
    const stored = JSON.stringify(
      await Promise.all(
        tables.map(async (name) =>
          (await f.db.values(sql.raw(`SELECT * FROM ${name} ORDER BY rowid`))).map((row) =>
            Array.from(row),
          ),
        ),
      ),
    );
    vi.useRealTimers();
    // Identities are random and digests cover them, so compare the order of first appearance.
    const known = new Map<string, string>();
    return {
      seen,
      stored: stored.replace(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{64}/g,
        (value) => {
          if (!known.has(value)) known.set(value, `#${known.size}`);
          return known.get(value)!;
        },
      ),
    };
  };
  const complete = await record("complete");
  const first = await record("first");
  const reused = await record("reused");
  for (const { seen } of [complete, first]) expect(seen.every((value) => !value)).toBe(true);
  expect(reused.seen).toHaveLength(14);
  expect(reused.seen.flatMap((value, n) => (value ? [] : [n]))).toEqual([0]);
  expect(first.stored).toBe(complete.stored);
  expect(reused.stored).toBe(complete.stored);
});

it("only counts tables whose triggers refuse changes to retained rows", async () => {
  const f = await fixture();
  for (const table of countedTableNames) {
    const triggers = (
      await f.other.values(
        sql`SELECT sql FROM sqlite_schema WHERE type='trigger' AND tbl_name=${table}`,
      )
    ).map((row) => String(row[0]).replaceAll(/\s+/g, " "));
    for (const event of ["UPDATE", "DELETE"])
      expect(
        triggers.some(
          (body) => body.includes(`BEFORE ${event} ON`) && body.includes("RAISE(ABORT"),
        ),
        `${table} ${event}`,
      ).toBe(true);
  }
});

it("lets another connection write while a preparation verifies history", async () => {
  const f = await fixture();
  let commits = 0;
  // Hold the verification at its full read of retained history. It retries after each commit.
  driver.execute = async function (this: Executor, statement) {
    const result = await execute.call(this, statement);
    if (/FROM "action_effect" UNION ALL/.test(text(statement)) && commits < 1) {
      commits++;
      await f.disturb();
    }
    return result;
  };
  await prepareHistory(f.db);
  driver.execute = execute;
  expect(commits).toBe(1);
  expect(await reuses(() => f.add("a"))).toBe(true);
});
