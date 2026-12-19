import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync, type BigIntStats } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createClient } from "@libsql/client";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import { rememberActionHistoryCheckpoint } from "@kozane/core/recovery";
import { loadRegisteredSharedRecoveryActionPayload } from "./shared-recovery-action-payload.js";
import { createTestDB } from "../../test-utils/db.js";
import { actionHistoryCheckpointFixture } from "../../test-utils/action-history-checkpoint.js";
import {
  saveRegisteredActionHistoryCheckpointPayloads as save,
  loadRegisteredActionHistoryCheckpointPayloads as load,
  saveUnregisteredActionHistoryCheckpointPayloads as prepare,
  loadUnregisteredActionHistoryCheckpointPayloads as loadPrepared,
  registerPreparedActionHistoryCheckpointPayloads as registerPrepared,
} from "./action-history-checkpoint-payloads.js";

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
}));
let root: string;
const moved: string[] = [];
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  root = await fs.mkdtemp(join(tmpdir(), "kozane-canonical-checkpoint-files-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await fs.rm(root, { recursive: true, force: true });
  for (const path of moved.splice(0)) await fs.rm(path, { recursive: true, force: true });
});
const roles = ["local", "shared", "executions", "actions"] as const;
const evidenceIdentity = (stat: BigIntStats) => [
  stat.dev,
  stat.ino,
  stat.size,
  stat.mtimeNs,
  stat.ctimeNs,
];
async function unregistered() {
  const f = await fixture();
  for (const table of [
    "local_recovery_actions",
    "local_recovery_executions",
    "local_recovery_shared_history",
    "local_recovery_checkpoint",
  ])
    await f.db.run(sql`DELETE FROM ${sql.identifier(table)}`);
  return f;
}
async function checkpointSqlState() {
  const client = createClient({ url: `file:${join(root, "catalog.sqlite")}`, intMode: "bigint" });
  try {
    const definitions = (
      await client.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name")
    ).rows.map((row) => ({ ...row }));
    const tables: Record<string, unknown[]> = {};
    for (const definition of definitions.filter((row) => row.type === "table")) {
      const name = String(definition.name).replaceAll('"', '""');
      tables[String(definition.name)] = (
        await client.execute(`SELECT * FROM "${name}" ORDER BY 1`)
      ).rows.map((row) => ({ ...row }));
    }
    expect((await client.execute("PRAGMA integrity_check")).rows[0].integrity_check).toBe("ok");
    expect((await client.execute("PRAGMA foreign_key_check")).rows).toEqual([]);
    return { definitions, tables };
  } finally {
    client.close();
  }
}
async function killPreparation(request: string, stop: string, observe: () => Promise<void>) {
  const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
  await new Promise<void>((done, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--expose-gc",
        "--import",
        loader,
        resolve("packages/kozane/src/test-utils/prepared-checkpoint-crash-worker.ts"),
        request,
        stop,
      ],
      { stdio: ["ignore", "pipe", "pipe", "ipc"] },
    );
    let output = "",
      reached = false,
      failure: unknown;
    const timer = setTimeout(() => {
      failure = Error(`Timed out at ${stop}\n${output}`);
      child.kill("SIGKILL");
    }, 20000);
    child.stdout!.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr!.on("data", (chunk) => {
      output += chunk;
    });
    child.on("message", (message: { boundary?: string }) => {
      if (message.boundary === stop && !reached) {
        reached = true;
        observe()
          .catch((error) => {
            failure = error;
          })
          .finally(() => child.kill("SIGKILL"));
      }
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (failure) reject(failure);
      else if (reached && signal === "SIGKILL") done();
      else reject(Error(`Preparation exited ${code}/${signal} before ${stop}\n${output}`));
    });
  });
}
it.each([
  "temporary-created",
  "temporary-written",
  "temporary-synced",
  "linked",
  "local-published",
  "before-commit",
  "committed",
])(
  "preserves prepared checkpoint evidence after process death at %s",
  async (stop) => {
    const f = await unregistered();
    const request = join(root, "publication-request.json");
    await fs.writeFile(
      request,
      JSON.stringify({
        url: `file:${join(root, "catalog.sqlite")}`,
        root,
        expected: f.options.expected,
        limits: f.options.limits,
        checkpoints: f.checkpoints,
        input: f.input,
      }),
    );
    const before = await checkpointSqlState();
    await killPreparation(request, stop, async () => {
      expect(await checkpointSqlState()).toEqual(before);
    });
    expect(await checkpointSqlState()).toEqual(before);
    const temporary = [
      "temporary-created",
      "temporary-written",
      "temporary-synced",
      "linked",
    ].includes(stop);
    const localPublished = ["linked", "local-published", "before-commit", "committed"].includes(
      stop,
    );
    expect(existsSync(f.file("local", true))).toBe(temporary);
    expect(existsSync(f.file("local"))).toBe(localPublished);
    if (temporary) {
      const bytes = await fs.readFile(f.file("local", true));
      expect(bytes.toString()).toBe(
        stop === "temporary-created" ? "" : JSON.stringify(f.input.local),
      );
      const identity = await fs.stat(f.file("local", true), { bigint: true });
      if (stop === "linked") {
        const published = await fs.stat(f.file("local"), { bigint: true });
        expect([published.dev, published.ino]).toEqual([identity.dev, identity.ino]);
      }
      await expect(loadPrepared({ ...f.options, checkpoints: f.checkpoints })).rejects.toThrow(
        "needs review",
      );
      await expect(
        prepare({ ...f.options, input: f.input, checkpoints: f.checkpoints }),
      ).rejects.toThrow("needs review");
      expect(await fs.readFile(f.file("local", true))).toEqual(bytes);
      expect(evidenceIdentity(await fs.stat(f.file("local", true), { bigint: true }))).toEqual(
        evidenceIdentity(identity),
      );
      expect(await checkpointSqlState()).toEqual(before);
      return;
    }
    const firstIdentity = await fs.stat(f.file("local"), { bigint: true });
    if (stop === "local-published") {
      for (const kind of roles.slice(1)) expect(existsSync(f.file(kind))).toBe(false);
      await expect(loadPrepared({ ...f.options, checkpoints: f.checkpoints })).rejects.toThrow(
        "needs review",
      );
    }
    const prepared = await prepare({ ...f.options, input: f.input, checkpoints: f.checkpoints });
    expect(prepared.changed).toBe(stop === "local-published");
    expect(evidenceIdentity(await fs.stat(f.file("local"), { bigint: true }))).toEqual(
      evidenceIdentity(firstIdentity),
    );
    expect(await checkpointSqlState()).toEqual(before);
    const trusted = join(root, "trusted-resume.json");
    await fs.writeFile(
      trusted,
      JSON.stringify({
        url: `file:${join(root, "catalog.sqlite")}`,
        root,
        expected: f.options.expected,
        limits: f.options.limits,
        checkpoints: f.checkpoints,
      }),
    );
    const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
    expect(
      execFileSync(
        process.execPath,
        [
          "--import",
          loader,
          resolve("packages/kozane/src/test-utils/prepared-checkpoint-resume.ts"),
          trusted,
        ],
        { encoding: "utf8", timeout: 15000 },
      ),
    ).toContain("resumed without captured arrays");
    expect((await load(f.options)).payloads).toEqual(f.input);
  },
  30000,
);
it.each(["registration-before-commit", "registration-committed"])(
  "resumes prepared checkpoint registration after process death at %s",
  async (stop) => {
    const f = await unregistered();
    await prepare({ ...f.options, input: f.input, checkpoints: f.checkpoints });
    const committed = stop === "registration-committed";
    const request = join(root, "registration-request.json");
    const trusted = {
      url: `file:${join(root, "catalog.sqlite")}`,
      root,
      expected: f.options.expected,
      limits: f.options.limits,
      checkpoints: f.checkpoints,
      operation: "register",
      expectChanged: !committed,
    };
    await fs.writeFile(request, JSON.stringify(trusted));
    const identities = await Promise.all(
      roles.map(async (kind) => evidenceIdentity(await fs.stat(f.file(kind), { bigint: true }))),
    );
    const before = await checkpointSqlState();
    let visible: Awaited<ReturnType<typeof checkpointSqlState>> | undefined;
    await killPreparation(request, stop, async () => {
      visible = await checkpointSqlState();
      if (!committed) expect(visible).toEqual(before);
    });
    const durable = await checkpointSqlState();
    expect(durable).toEqual(visible);
    expect(durable.definitions).toEqual(before.definitions);
    const catalogs = [
      "local_recovery_checkpoint",
      "local_recovery_shared_history",
      "local_recovery_executions",
      "local_recovery_actions",
    ];
    for (const [table, rows] of Object.entries(before.tables)) {
      if (catalogs.includes(table)) expect(durable.tables[table]).toHaveLength(committed ? 1 : 0);
      else expect(durable.tables[table]).toEqual(rows);
    }
    const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
    const resume = () =>
      execFileSync(
        process.execPath,
        [
          "--import",
          loader,
          resolve("packages/kozane/src/test-utils/prepared-checkpoint-resume.ts"),
          request,
        ],
        { encoding: "utf8", timeout: 15000 },
      );
    expect(resume()).toContain("resumed without captured arrays");
    const finished = await checkpointSqlState();
    await fs.writeFile(request, JSON.stringify({ ...trusted, expectChanged: false }));
    expect(resume()).toContain("resumed without captured arrays");
    expect(await checkpointSqlState()).toEqual(finished);
    expect((await load(f.options)).payloads).toEqual(f.input);
    for (const [index, kind] of roles.entries()) {
      expect(evidenceIdentity(await fs.stat(f.file(kind), { bigint: true }))).toEqual(
        identities[index],
      );
      expect(await fs.readFile(f.file(kind), "utf8")).toBe(JSON.stringify(f.input[kind]));
      expect(existsSync(f.file(kind, true))).toBe(false);
    }
  },
  30000,
);
it("registers and reopens prepared files in a fresh process without captured arrays", async () => {
  const f = await unregistered();
  const before = await f.catalog();
  const interrupted = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.db, async (tx) => {
        await work(tx);
        throw Error("Interrupted preparation before commit");
      }),
  });
  await expect(
    prepare({ ...f.options, db: interrupted, input: f.input, checkpoints: f.checkpoints }),
  ).rejects.toThrow("Interrupted preparation before commit");
  expect(await f.catalog()).toEqual(before);
  for (const kind of roles) expect(existsSync(f.file(kind))).toBe(true);
  const saved = await prepare({ ...f.options, input: f.input, checkpoints: f.checkpoints });
  expect(saved.changed).toBe(false);
  const request = join(root, "trusted-checkpoints.json");
  await fs.writeFile(
    request,
    JSON.stringify({
      url: `file:${join(root, "catalog.sqlite")}`,
      root,
      expected: f.options.expected,
      limits: f.options.limits,
      checkpoints: saved.checkpoints,
    }),
  );
  const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
  const output = execFileSync(
    process.execPath,
    [
      "--import",
      loader,
      resolve("packages/kozane/src/test-utils/prepared-checkpoint-resume.ts"),
      request,
    ],
    { encoding: "utf8", timeout: 15000 },
  );
  expect(output).toContain("resumed without captured arrays");
  expect((await load(f.options)).payloads).toEqual(f.input);
});
it("prepares original payloads without catalog writes and resumes registration on a fresh connection", async () => {
  const f = await unregistered(),
    before = await f.catalog();
  const options = { ...f.options, input: f.input, checkpoints: f.checkpoints };
  const saved = await prepare(options);
  expect(saved.changed).toBe(true);
  expect(await f.catalog()).toEqual(before);
  expect((await prepare(options)).changed).toBe(false);
  // A separate Node connection registers only the independently retained descriptors.
  const { openDb } = await import("../../db/client.js");
  const handle = await openDb(`file:${join(root, "catalog.sqlite")}`);
  try {
    await rememberActionHistoryCheckpoint(handle.db, saved.checkpoints);
    const reopened = await load({ ...f.options, db: handle.db });
    expect(reopened.payloads).toEqual(f.input);
    expect((await save({ ...f.options, db: handle.db, input: reopened.payloads })).changed).toBe(
      false,
    );
  } finally {
    handle.close();
  }
  await expect(prepare(options)).rejects.toThrow("unregistered");
});
it("refuses preparation when validation concurrently registers the identity", async () => {
  const f = await unregistered();
  let once = true;
  await expect(
    prepare({
      ...f.options,
      input: f.input,
      checkpoints: f.checkpoints,
      createValidationDatabase: async () => {
        if (once) {
          once = false;
          await rememberActionHistoryCheckpoint(f.db, f.checkpoints);
        }
        return createTestDB();
      },
    }),
  ).rejects.toThrow("unregistered");
  expect(existsSync(f.file("local"))).toBe(false);
  expect((await rememberActionHistoryCheckpoint(f.db, f.checkpoints)).changed).toBe(false);
});
it.each(roles)("refuses invalid prepared %s payloads before file work", async (kind) => {
  const f = await unregistered(),
    input = structuredClone(f.input) as any;
  if (kind === "local") input.local.identity.checkpointId = "changed";
  if (kind === "shared") input.shared.history.baseline.id = "changed";
  if (kind === "executions") input.executions.effectSets[0].executions[0].kind = "changed";
  if (kind === "actions") input.actions.actions[0].kind = "changed";
  await expect(prepare({ ...f.options, input, checkpoints: f.checkpoints })).rejects.toThrow();
  expect(f.factory).not.toHaveBeenCalled();
  expect(existsSync(f.file("local"))).toBe(false);
});
const areas = {
  local: "checkpoints",
  shared: "shared-history",
  executions: "executions",
  actions: "actions",
};
it("registers verified prepared files atomically and revalidates matching retries", async () => {
  const f = await unregistered();
  await prepare({ ...f.options, input: f.input, checkpoints: f.checkpoints });
  const options = { ...f.options, checkpoints: f.checkpoints };
  const result = await registerPrepared(options);
  expect(result.changed).toBe(true);
  expect(result.payloads).toEqual(f.input);
  const before = await f.catalog();
  expect((await registerPrepared(options)).changed).toBe(false);
  expect(await f.catalog()).toEqual(before);
  await fs.rm(f.file("actions"));
  await expect(registerPrepared(options)).rejects.toThrow("needs review");
  expect(await f.catalog()).toEqual(before);
});
it.each(roles)("does not register a prepared checkpoint missing %s", async (kind) => {
  const f = await unregistered();
  await prepare({ ...f.options, input: f.input, checkpoints: f.checkpoints });
  await fs.rm(f.file(kind));
  f.factory.mockClear();
  const before = await checkpointSqlState();
  await expect(registerPrepared({ ...f.options, checkpoints: f.checkpoints })).rejects.toThrow(
    "needs review",
  );
  expect(f.factory).not.toHaveBeenCalled();
  expect(await checkpointSqlState()).toEqual(before);
});
it("acknowledges matching registration committed during prepared validation", async () => {
  const f = await unregistered();
  await prepare({ ...f.options, input: f.input, checkpoints: f.checkpoints });
  let once = true;
  const result = await registerPrepared({
    ...f.options,
    checkpoints: f.checkpoints,
    createValidationDatabase: async () => {
      if (once) {
        once = false;
        await rememberActionHistoryCheckpoint(f.db, f.checkpoints);
      }
      return createTestDB();
    },
  });
  expect(result.changed).toBe(false);
  expect(result.payloads).toEqual(f.input);
});
it("completes matching partial registration while preserving exact earlier observations", async () => {
  const f = await unregistered();
  await prepare({ ...f.options, input: f.input, checkpoints: f.checkpoints });
  await rememberActionHistoryCheckpoint(f.db, f.checkpoints);
  for (const table of [
    "local_recovery_actions",
    "local_recovery_executions",
    "local_recovery_shared_history",
  ])
    await f.db.run(sql`DELETE FROM ${sql.identifier(table)}`);
  await f.db.run(sql`UPDATE local_recovery_checkpoint SET created_at=9223372036854775807`);
  const before = await f.catalog();
  const options = { ...f.options, checkpoints: f.checkpoints };
  expect((await registerPrepared(options)).changed).toBe(true);
  expect((await f.catalog())[0]).toEqual(before[0]);
  expect((await registerPrepared(options)).changed).toBe(false);
});
it("preserves conflicting registration committed during prepared validation", async () => {
  const f = await unregistered();
  await prepare({ ...f.options, input: f.input, checkpoints: f.checkpoints });
  let once = true,
    concurrent: unknown;
  await expect(
    registerPrepared({
      ...f.options,
      checkpoints: f.checkpoints,
      createValidationDatabase: async () => {
        if (once) {
          once = false;
          await rememberActionHistoryCheckpoint(f.db, f.checkpoints);
          await f.db.run(
            sql`UPDATE local_recovery_checkpoint SET descriptor=json_set(descriptor,'$.sha256',${"f".repeat(64)})`,
          );
          concurrent = await f.catalog();
        }
        return createTestDB();
      },
    }),
  ).rejects.toThrow("conflicts");
  expect(await f.catalog()).toEqual(concurrent);
});
it("rolls prepared registration back on failed commit and keeps complete files retryable", async () => {
  const f = await unregistered();
  await prepare({ ...f.options, input: f.input, checkpoints: f.checkpoints });
  const before = await checkpointSqlState();
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.db, async (tx) => {
        const result = await work(tx);
        if ((await tx.values(sql`SELECT 1 FROM local_recovery_checkpoint`)).length) {
          await tx.run(sql`CREATE TABLE prepared_commit_parent(id TEXT PRIMARY KEY)`);
          await tx.run(
            sql`CREATE TABLE prepared_commit_child(id TEXT REFERENCES prepared_commit_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
          );
          await tx.run(sql`INSERT INTO prepared_commit_child VALUES('missing')`);
        }
        return result;
      }),
  });
  await expect(
    registerPrepared({ ...f.options, db, checkpoints: f.checkpoints }),
  ).rejects.toThrow();
  expect(await checkpointSqlState()).toEqual(before);
  for (const kind of roles)
    expect(await fs.readFile(f.file(kind), "utf8")).toBe(JSON.stringify(f.input[kind]));
  expect((await registerPrepared({ ...f.options, checkpoints: f.checkpoints })).changed).toBe(true);
});
it("rolls registration back when a matching-byte file is replaced after catalog insertion", async () => {
  const f = await unregistered();
  await prepare({ ...f.options, input: f.input, checkpoints: f.checkpoints });
  const before = await f.catalog();
  let owner: DatabaseHandle | undefined,
    replaced = false;
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.db, async (tx) => {
        owner = tx;
        try {
          return await work(tx);
        } finally {
          owner = undefined;
        }
      }),
  });
  const lstat = fs.lstat;
  vi.spyOn(fs, "lstat").mockImplementation(async (...args) => {
    if (
      String(args[0]) === f.file("actions") &&
      owner &&
      !replaced &&
      (await owner.values(sql`SELECT 1 FROM local_recovery_actions`)).length
    ) {
      replaced = true;
      const bytes = await fs.readFile(f.file("actions"));
      await fs.rename(f.file("actions"), `${f.file("actions")}.prior`);
      await fs.writeFile(f.file("actions"), bytes);
    }
    return lstat(...args);
  });
  await expect(registerPrepared({ ...f.options, db, checkpoints: f.checkpoints })).rejects.toThrow(
    "changed during registration",
  );
  expect(replaced).toBe(true);
  expect(await f.catalog()).toEqual(before);
  expect(existsSync(`${f.file("actions")}.prior`)).toBe(true);
  vi.mocked(fs.lstat).mockRestore();
  expect((await registerPrepared({ ...f.options, checkpoints: f.checkpoints })).changed).toBe(true);
});
it.each(roles)(
  "refuses an incomplete prepared prefix missing %s without registration",
  async (kind) => {
    const f = await unregistered();
    await prepare({ ...f.options, input: f.input, checkpoints: f.checkpoints });
    await fs.rm(f.file(kind));
    f.factory.mockClear();
    const before = await f.catalog();
    await expect(loadPrepared({ ...f.options, checkpoints: f.checkpoints })).rejects.toThrow(
      "needs review",
    );
    expect(f.factory).not.toHaveBeenCalled();
    expect(await f.catalog()).toEqual(before);
    expect(existsSync(f.file(kind))).toBe(false);
  },
);
it.each(roles)("keeps temporary prepared %s evidence for review", async (kind) => {
  const f = await unregistered();
  await prepare({ ...f.options, input: f.input, checkpoints: f.checkpoints });
  const bytes = JSON.stringify(f.input[kind]);
  await fs.writeFile(f.file(kind, true), bytes);
  f.factory.mockClear();
  await expect(loadPrepared({ ...f.options, checkpoints: f.checkpoints })).rejects.toThrow(
    "needs review",
  );
  expect(f.factory).not.toHaveBeenCalled();
  expect(await fs.readFile(f.file(kind, true), "utf8")).toBe(bytes);
  expect((await f.catalog()).every((rows) => (rows as unknown[]).length === 0)).toBe(true);
});
it("owns prepared descriptors and returns immutable payloads without catalog changes", async () => {
  const f = await unregistered();
  await prepare({ ...f.options, input: f.input, checkpoints: f.checkpoints });
  const before = await f.catalog();
  const options = { ...f.options, checkpoints: f.checkpoints };
  const pending = loadPrepared(options);
  options.checkpoints = {
    ...f.checkpoints,
    shared: { ...f.checkpoints.shared, sha256: "f".repeat(64) },
  };
  const loaded = await pending;
  expect(loaded.payloads).toEqual(f.input);
  expect(loaded.checkpoints).toEqual(f.checkpoints);
  expect(Object.isFrozen(loaded.payloads.actions.actions)).toBe(true);
  expect(await f.catalog()).toEqual(before);
  await rememberActionHistoryCheckpoint(f.db, loaded.checkpoints);
  await expect(loadPrepared({ ...f.options, checkpoints: f.checkpoints })).rejects.toThrow(
    "unregistered",
  );
});
it("refuses prepared loading if registration commits during SQL validation", async () => {
  const f = await unregistered();
  await prepare({ ...f.options, input: f.input, checkpoints: f.checkpoints });
  let registered = false;
  await expect(
    loadPrepared({
      ...f.options,
      checkpoints: f.checkpoints,
      createValidationDatabase: async () => {
        if (!registered) {
          registered = true;
          await rememberActionHistoryCheckpoint(f.db, f.checkpoints);
        }
        return createTestDB();
      },
    }),
  ).rejects.toThrow("unregistered");
  expect((await rememberActionHistoryCheckpoint(f.db, f.checkpoints)).changed).toBe(false);
  expect((await load(f.options)).payloads).toEqual(f.input);
});
async function fixture() {
  const f = await actionHistoryCheckpointFixture(),
    db = await createTestDB(join(root, "catalog.sqlite"));
  await rememberActionHistoryCheckpoint(db, f.checkpoints);
  const input = {
    local: f.captured.local.snapshot,
    shared: f.captured.shared.payload,
    executions: f.captured.executions.payload,
    actions: f.captured.actions.payload,
  };
  const limits = {
    local: f.checkpoints.local.byteLength,
    shared: f.checkpoints.shared.byteLength,
    executions: f.checkpoints.executions.byteLength,
    actions: f.checkpoints.actions.byteLength,
  };
  const factory = vi.fn(() => createTestDB());
  const options = {
    root,
    db,
    expected: f.checkpoints.local.identity,
    limits,
    createValidationDatabase: factory,
  };
  const file = (kind: (typeof roles)[number], temporary = false) =>
    join(
      root,
      ".kozane",
      "recovery",
      areas[kind],
      `${temporary ? ".pending-" : ""}${f.checkpoints[kind].sha256}.json`,
    );
  const catalog = async () => {
    const result: unknown[] = [];
    for (const table of [
      "local_recovery_checkpoint",
      "local_recovery_shared_history",
      "local_recovery_executions",
      "local_recovery_actions",
    ])
      result.push(
        (
          await db.values(
            sql`SELECT descriptor,CAST(created_at AS TEXT) FROM ${sql.identifier(table)}`,
          )
        ).map((row) => [row[0], row[1]]),
      );
    return result;
  };
  return { ...f, db, input, options, factory, file, catalog };
}
it("saves and reopens all four canonical payloads with exact data and matching retries", async () => {
  const f = await fixture(),
    before = await f.catalog();
  const saved = await save({ ...f.options, input: f.input });
  expect(saved.changed).toBe(true);
  expect(saved.checkpoints).toEqual(f.checkpoints);
  const identities = [];
  for (const kind of roles) {
    expect(saved.files[kind]).toEqual({ path: f.file(kind), changed: true });
    expect(await fs.readFile(f.file(kind), "utf8")).toBe(JSON.stringify(f.input[kind]));
    expect(existsSync(f.file(kind, true))).toBe(false);
    identities.push(await fs.stat(f.file(kind), { bigint: true }));
  }
  expect((await save({ ...f.options, input: f.input })).changed).toBe(false);
  for (const [n, kind] of roles.entries())
    expect(await fs.stat(f.file(kind), { bigint: true })).toEqual(identities[n]);
  const loaded = await load(f.options);
  expect(loaded).toEqual({ payloads: f.input, checkpoints: f.checkpoints });
  expect(Object.isFrozen(loaded.payloads.actions.actions)).toBe(true);
  expect(loaded.payloads.actions.actions[0].seq).toBe("9007199254740993");
  expect(
    loaded.payloads.local.tables.find((table) => table.name === "taskspace_local")!.rows[0]
      .last_seen_at,
  ).toEqual(["integer", "9007199254740993"]);
  expect(await f.catalog()).toEqual(before);
});
it.each(roles)(
  "rejects changed %s input before validation allocation or file publication",
  async (kind) => {
    const f = await fixture(),
      input = structuredClone(f.input) as any;
    if (kind === "local")
      input.local.tables.find((table: any) => table.name === "taskspace_local").rows[0].path = [
        "text",
        "Changed",
      ];
    if (kind === "shared")
      input.shared.history.baseline.projection.tables.find(
        (table: any) => table.name === "namespace",
      ).rows[0].name = ["text", "Changed"];
    if (kind === "executions") input.executions.effectSets[0].executions[2].input.name = "Changed";
    if (kind === "actions") input.actions.actions[2].input.name = "Changed";
    await expect(save({ ...f.options, input })).rejects.toThrow();
    expect(f.factory).not.toHaveBeenCalled();
    expect(existsSync(join(root, ".kozane"))).toBe(false);
  },
);
it.each(roles)("requires the registered %s catalog before writing a prefix", async (kind) => {
  const f = await fixture();
  const table = {
    local: "local_recovery_checkpoint",
    shared: "local_recovery_shared_history",
    executions: "local_recovery_executions",
    actions: "local_recovery_actions",
  }[kind];
  await f.db.run(sql`DELETE FROM ${sql.identifier(table)}`);
  const before = await f.catalog();
  await expect(save({ ...f.options, input: f.input })).rejects.toThrow("source chain");
  expect(f.factory).not.toHaveBeenCalled();
  expect(existsSync(join(root, ".kozane"))).toBe(false);
  expect(await f.catalog()).toEqual(before);
});
it.each(roles)(
  "enforces the independent %s limit before allocating validation databases",
  async (kind) => {
    const f = await fixture(),
      limits = { ...f.options.limits, [kind]: f.options.limits[kind] - 1 };
    await expect(save({ ...f.options, limits, input: f.input })).rejects.toThrow("exceeds");
    await expect(load({ ...f.options, limits })).rejects.toThrow("exceeds");
    expect(f.factory).not.toHaveBeenCalled();
    expect(existsSync(join(root, ".kozane"))).toBe(false);
  },
);
it("keeps a published prefix and pending evidence after a later file fails", async () => {
  const f = await fixture(),
    before = await f.catalog(),
    link = fs.link;
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    if (String(to) === f.file("shared")) throw Error("Injected shared publication failure");
    return link(from, to);
  });
  await expect(save({ ...f.options, input: f.input })).rejects.toThrow("publication failed");
  expect(await fs.readFile(f.file("local"), "utf8")).toBe(JSON.stringify(f.input.local));
  expect(await fs.readFile(f.file("shared", true), "utf8")).toBe(JSON.stringify(f.input.shared));
  expect(existsSync(f.file("executions"))).toBe(false);
  expect(existsSync(f.file("actions"))).toBe(false);
  await expect(save({ ...f.options, input: f.input })).rejects.toThrow("needs review");
  expect(await f.catalog()).toEqual(before);
  // Explicit review confirms these pending bytes before the test clears its own injected failure.
  await fs.rm(f.file("shared", true));
  vi.mocked(fs.link).mockRestore();
  const retried = await save({ ...f.options, input: f.input });
  expect(retried.files.local.changed).toBe(false);
  expect(retried.files.shared.changed).toBe(true);
  expect((await load(f.options)).payloads).toEqual(f.input);
});
it("keeps complete immutable files after a failed commit and reuses them on an explicit retry", async () => {
  const f = await fixture(),
    before = await f.catalog();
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
  await expect(save({ ...f.options, db, input: f.input })).rejects.toThrow();
  for (const kind of roles) {
    expect(existsSync(f.file(kind))).toBe(true);
    expect(existsSync(f.file(kind, true))).toBe(false);
  }
  expect(await f.catalog()).toEqual(before);
  expect((await save({ ...f.options, input: f.input })).changed).toBe(false);
});
it.each(["temporary", "changed", "symlink"])(
  "refuses existing %s action evidence before publishing any prefix",
  async (fault) => {
    const f = await fixture();
    await fs.mkdir(join(root, ".kozane", "recovery", "actions"), { recursive: true });
    if (fault === "temporary")
      await fs.writeFile(f.file("actions", true), JSON.stringify(f.input.actions));
    if (fault === "changed") await fs.writeFile(f.file("actions"), "Wrong bytes");
    if (fault === "symlink") {
      const outside = join(root, "outside.json");
      await fs.writeFile(outside, JSON.stringify(f.input.actions));
      await fs.symlink(outside, f.file("actions"));
    }
    await expect(save({ ...f.options, input: f.input })).rejects.toThrow("needs review");
    expect(existsSync(f.file("local"))).toBe(false);
    expect(existsSync(f.file("shared"))).toBe(false);
    if (fault === "symlink")
      expect((await fs.lstat(f.file("actions"))).isSymbolicLink()).toBe(true);
  },
);
it("owns payloads, limits, identity and root before validation callbacks yield", async () => {
  const f = await fixture(),
    input = structuredClone(f.input) as any,
    expected = { ...f.options.expected },
    limits = { ...f.options.limits };
  const options = {
    ...f.options,
    input,
    expected,
    limits,
    createValidationDatabase: (): Promise<typeof f.db> => f.factory(),
  };
  let first = true;
  options.createValidationDatabase = async () => {
    if (first) {
      first = false;
      input.actions.actions[2].input.name = "Changed";
      expected.checkpointId = "Changed";
      limits.actions = 1;
      options.root = join(root, "redirected");
    }
    return createTestDB();
  };
  const result = await save(options);
  expect(result.checkpoints).toEqual(f.checkpoints);
  expect(existsSync(join(root, "redirected"))).toBe(false);
  expect(JSON.parse(await fs.readFile(f.file("actions"), "utf8"))).toEqual(f.input.actions);
});
it("refuses a changed registered chain after validation and preserves the newer catalog state", async () => {
  const f = await fixture();
  let first = true;
  await expect(
    save({
      ...f.options,
      input: f.input,
      createValidationDatabase: async () => {
        if (first) {
          first = false;
          await f.db.run(
            sql`UPDATE local_recovery_actions SET descriptor=json_set(descriptor,'$.sha256',${"f".repeat(64)})`,
          );
        }
        return createTestDB();
      },
    }),
  ).rejects.toThrow("bindings changed");
  expect(existsSync(join(root, ".kozane"))).toBe(false);
  expect(
    String((await f.db.values(sql`SELECT descriptor FROM local_recovery_actions`))[0][0]),
  ).toContain("f".repeat(64));
});
it("refuses a replaced file during load validation and preserves it for a fresh read", async () => {
  const f = await fixture();
  await save({ ...f.options, input: f.input });
  let first = true;
  await expect(
    load({
      ...f.options,
      createValidationDatabase: async () => {
        if (first) {
          first = false;
          await fs.rename(f.file("executions"), f.file("executions") + ".old");
          await fs.copyFile(f.file("executions") + ".old", f.file("executions"));
        }
        return createTestDB();
      },
    }),
  ).rejects.toThrow("changed during validation");
  expect(existsSync(f.file("executions") + ".old")).toBe(true);
  expect((await load(f.options)).payloads).toEqual(f.input);
});
it("refuses workspace replacement during validation before creating recovery files", async () => {
  const f = await fixture();
  let first = true;
  await expect(
    save({
      ...f.options,
      input: f.input,
      createValidationDatabase: async () => {
        if (first) {
          first = false;
          const old = root + ".old";
          moved.push(old);
          await fs.rename(root, old);
          await fs.mkdir(root);
        }
        return createTestDB();
      },
    }),
  ).rejects.toThrow("directory changed");
  expect(existsSync(join(root, ".kozane"))).toBe(false);
  expect(existsSync(join(moved[0], ".kozane"))).toBe(false);
});
it("rejects accessor payloads and invalid limits without invoking getters or validation", async () => {
  const f = await fixture(),
    getter = vi.fn(() => f.input.local);
  const input = Object.defineProperty(
    { shared: f.input.shared, executions: f.input.executions, actions: f.input.actions },
    "local",
    { enumerable: true, get: getter },
  );
  await expect(save({ ...f.options, input })).rejects.toThrow("plain data");
  await expect(
    save({ ...f.options, limits: { ...f.options.limits, actions: 0 }, input: f.input }),
  ).rejects.toThrow("positive safe");
  expect(getter).not.toHaveBeenCalled();
  expect(f.factory).not.toHaveBeenCalled();
});
it("rejects the source database as an isolated validation destination", async () => {
  const f = await fixture(),
    before = await f.catalog();
  await expect(
    save({ ...f.options, input: f.input, createValidationDatabase: async () => f.db }),
  ).rejects.toThrow("separate database");
  expect(await f.catalog()).toEqual(before);
  expect(existsSync(join(root, ".kozane"))).toBe(false);
});

it.each(roles)(
  "refuses loading a checkpoint with missing %s bytes before SQL validation",
  async (kind) => {
    const f = await fixture();
    await save({ ...f.options, input: f.input });
    await fs.rm(f.file(kind));
    f.factory.mockClear();
    const before = await f.catalog();
    await expect(load(f.options)).rejects.toThrow("needs review");
    expect(f.factory).not.toHaveBeenCalled();
    expect(await f.catalog()).toEqual(before);
  },
);

it("rolls back source changes observed after the final file publication and keeps files for retry", async () => {
  const f = await fixture(),
    before = await f.catalog(),
    link = fs.link;
  let current: DatabaseHandle | undefined;
  const db = createDatabaseAdapter(new Proxy(f.db, {}), {
    read: (work) => withReadTx(f.db, (tx) => work(tx as unknown as DatabaseHandle)),
    write: (work) =>
      withTx(f.db, async (tx) => {
        current = tx;
        try {
          return await work(tx);
        } finally {
          current = undefined;
        }
      }),
  });
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    await link(from, to);
    if (String(to) === f.file("actions"))
      await current!.run(
        sql`UPDATE local_recovery_actions SET descriptor=json_set(descriptor,'$.sha256',${"f".repeat(64)})`,
      );
  });
  await expect(save({ ...f.options, db, input: f.input })).rejects.toThrow("publication failed");
  expect(await f.catalog()).toEqual(before);
  for (const kind of roles) expect(existsSync(f.file(kind))).toBe(true);
  vi.mocked(fs.link).mockRestore();
  expect((await save({ ...f.options, input: f.input })).changed).toBe(false);
});

it("refuses new temporary evidence during load validation without consuming it", async () => {
  const f = await fixture();
  await save({ ...f.options, input: f.input });
  let first = true;
  await expect(
    load({
      ...f.options,
      createValidationDatabase: async () => {
        if (first) {
          first = false;
          await fs.writeFile(f.file("actions", true), JSON.stringify(f.input.actions));
        }
        return createTestDB();
      },
    }),
  ).rejects.toThrow("needs review");
  expect(await fs.readFile(f.file("actions", true), "utf8")).toBe(JSON.stringify(f.input.actions));
});

it("saves and loads with isolated WASM validation databases", async () => {
  const f = await unregistered();
  const { createTestDB: createWasm } =
    await import("../../../../../scripts/database-parity/node-db.js");
  const options = {
    ...f.options,
    createValidationDatabase: async () => (await createWasm()) as unknown as typeof f.db,
  };
  await prepare({ ...options, input: f.input, checkpoints: f.checkpoints });
  expect((await loadPrepared({ ...options, checkpoints: f.checkpoints })).payloads).toEqual(
    f.input,
  );
  expect((await registerPrepared({ ...options, checkpoints: f.checkpoints })).changed).toBe(true);
  const loaded = await load(options);
  expect(loaded.payloads).toEqual(f.input);
  expect(loaded.payloads.actions.actions[0].seq).toBe("9007199254740993");
});

it("publishes bytes consumable by the existing registered action payload loader", async () => {
  const f = await fixture();
  await save({ ...f.options, input: f.input });
  const loaded = await loadRegisteredSharedRecoveryActionPayload({
    root,
    db: f.db,
    expected: f.options.expected,
    createValidationDatabase: f.factory,
    localMaxBytes: f.options.limits.local,
    sharedMaxBytes: f.options.limits.shared,
    executionMaxBytes: f.options.limits.executions,
    maxBytes: f.options.limits.actions,
  });
  expect(loaded.payload).toEqual(f.input.actions);
  expect(loaded.binding.checkpoint).toEqual(f.checkpoints.actions);
});
