import { afterEach, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import processes from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { sql } from "drizzle-orm";
import { readActionWorkspaceEnrollment, readActionHistoryRoot } from "@kozane/core/actions";
import { readActionWorkspaceMaterialization } from "@kozane/core/recovery";
import * as seeds from "../lib/namespace-seed-action.js";
import * as workspace from "../lib/workspace.js";
import { readConfig } from "../lib/config.js";
import { init } from "./init.js";
import { open } from "./open.js";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function root() {
  const value = mkdtempSync(join(tmpdir(), "kozane-seed-host-"));
  roots.push(value);
  vi.spyOn(process, "cwd").mockReturnValue(value);
  vi.spyOn(console, "log").mockImplementation(() => {});
  return value;
}
function shared(path: string) {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    return {
      namespaces: database.prepare("SELECT id,name,is_default FROM namespace").all(),
      partitions: database.prepare("SELECT namespace_id,is_default FROM partition").all(),
      layers: database.prepare("SELECT namespace_id,is_default FROM layer").all(),
    };
  } finally {
    database.close();
  }
}

function checkpointedBytes(path: string) {
  const database = new DatabaseSync(path);
  try {
    database.exec("PRAGMA busy_timeout=5000");
    expect(database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()!.busy).toBe(0);
  } finally {
    database.close();
  }
  // Include committed WAL frames before comparing durable database contents.
  return readFileSync(path);
}

it("initializes through a captured composition with one default namespace and its structure", async () => {
  const target = root(),
    seed = seeds.seedNamespaceWithActions;
  let result: Awaited<ReturnType<typeof seed>> | undefined;
  const spy = vi.spyOn(seeds, "seedNamespaceWithActions").mockImplementation(async (options) => {
    result = await seed(options);
    const enrollment = await readActionWorkspaceEnrollment(options.db);
    expect(enrollment).not.toBeNull();
    const selected = await readActionWorkspaceMaterialization(options.db, {
      workspaceId: enrollment!.workspaceId,
      deviceId: enrollment!.deviceId,
      epochId: enrollment!.epochId,
    });
    expect(selected.effectSets.map((entry) => entry.id)).toEqual([result.group.invocation.id]);
    expect(
      (await readActionHistoryRoot(options.db, result.group.invocation.id))!.root.input,
    ).toEqual(result.group.invocation.input);
    return result;
  });
  await init();
  expect(spy).toHaveBeenCalledTimes(1);
  expect(result!.group.executions.map((entry) => entry.kind)).toEqual([
    "system.compose",
    "namespaces.create",
    "namespaces.setDefault",
  ]);
  const generated = Object.values(result!.group.generated);
  expect(generated.filter((binding) => binding.type === "child-id")).toHaveLength(2);
  expect(generated.filter((binding) => binding.type === "entity-id")).toHaveLength(3);
  expect(generated).toHaveLength(5);
  expect(shared(join(target, ".kozane", "kozane.db"))).toEqual({
    namespaces: [{ id: result!.namespace.id, name: "main", is_default: 1 }],
    partitions: [{ namespace_id: result!.namespace.id, is_default: 1 }],
    layers: [{ namespace_id: result!.namespace.id, is_default: 1 }],
  });
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining("Default namespace: main"));
  expect(existsSync(join(target, ".kozane", "config.json"))).toBe(true);
});

it("seeds memory startup separately and cleans it before launch without changing the workspace database", async () => {
  const target = root();
  await init();
  const persistent = join(target, ".kozane", "kozane.db"),
    before = checkpointedBytes(persistent);
  vi.spyOn(workspace, "requireWorkspace").mockReturnValue({
    root: target,
    config: readConfig(target),
  });
  const seed = seeds.seedNamespaceWithActions,
    ready = Error("Verified memory seed before launch");
  let temporary: string | undefined;
  const spy = vi.spyOn(seeds, "seedNamespaceWithActions").mockImplementation(async (options) => {
    const result = await seed(options);
    expect(options.name).toBe(":memory:");
    temporary = String((await options.db.values(sql`PRAGMA database_list`))[0][2]);
    expect(temporary).not.toBe(persistent);
    expect(shared(temporary)).toEqual({
      namespaces: [{ id: result.namespace.id, name: ":memory:", is_default: 1 }],
      partitions: [{ namespace_id: result.namespace.id, is_default: 1 }],
      layers: [{ namespace_id: result.namespace.id, is_default: 1 }],
    });
    const enrollment = await readActionWorkspaceEnrollment(options.db);
    expect(enrollment).not.toBeNull();
    const selected = await readActionWorkspaceMaterialization(options.db, {
      workspaceId: enrollment!.workspaceId,
      deviceId: enrollment!.deviceId,
      epochId: enrollment!.epochId,
    });
    expect(selected.effectSets.map((entry) => entry.id)).toEqual([result.group.invocation.id]);
    expect(
      (await readActionHistoryRoot(options.db, result.group.invocation.id))!.root.input,
    ).toEqual(result.group.invocation.input);
    expect(checkpointedBytes(persistent).equals(before), "Workspace database bytes changed").toBe(
      true,
    );
    // Stop before server launch so this host test requires no running server or browser.
    throw ready;
  });
  const spawn = vi.spyOn(processes, "spawn");
  await expect(open({ memory: true, open: false, host: "127.0.0.1", port: "43123" })).rejects.toBe(
    ready,
  );
  expect(spy).toHaveBeenCalledTimes(1);
  expect(spawn).not.toHaveBeenCalled();
  expect(existsSync(temporary!)).toBe(false);
  expect(existsSync(join(target, ".kozane", "server.json"))).toBe(false);
  expect(checkpointedBytes(persistent).equals(before), "Workspace database bytes changed").toBe(
    true,
  );
});

it("cleans the temporary database and starts no server after seed failure", async () => {
  const target = root();
  await init();
  const persistent = join(target, ".kozane", "kozane.db"),
    before = checkpointedBytes(persistent);
  vi.spyOn(workspace, "requireWorkspace").mockReturnValue({
    root: target,
    config: readConfig(target),
  });
  const spawn = vi.spyOn(processes, "spawn");
  let temporary: string | undefined;
  vi.spyOn(seeds, "seedNamespaceWithActions").mockImplementation(async ({ db }) => {
    temporary = String((await db.values(sql`PRAGMA database_list`))[0][2]);
    throw Error("Seed refused");
  });
  await expect(
    open({ memory: true, open: false, host: "127.0.0.1", port: "43123" }),
  ).rejects.toThrow("Seed refused");
  expect(temporary).toBeTruthy();
  expect(existsSync(temporary!)).toBe(false);
  expect(spawn).not.toHaveBeenCalled();
  expect(existsSync(join(target, ".kozane", "server.json"))).toBe(false);
  expect(checkpointedBytes(persistent).equals(before), "Workspace database bytes changed").toBe(
    true,
  );
});
