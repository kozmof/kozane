import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createTestDB } from "../../test-utils/db.js";
import { createNamespace } from "../../db/api/namespace.js";
import { addTaskspace, getTaskspace, updateTaskspaceLocation } from "../../db/api/taskspace.js";
import { localFileOperationTable } from "../../db/schema.js";
import { taskspaceMarkerText, TASKSPACE_MARKER_FILE } from "../../lib/taskspace-marker.js";
import * as disk from "../../lib/server/taskspace-directory.js";
import { inspectTaskspaceDirectoryOperation } from "../../lib/server/taskspace-directory-operations.js";
import { abandonLocalOperation } from "../../lib/server/taskspace-service/abandon-operation.js";
import { recoverTaskspaceOperation } from "../../lib/server/taskspace-service/recover-operation.js";
import { journalTaskspaceDirectoryChange } from "../../lib/server/taskspace-service/directory-operation.js";
import { captureApplicationRows } from "../../test-utils/action-tables.js";
import type { DB as CoreDB } from "../../../../core/src/database.js";
import { applyTaskspaceLayout, planTaskspaceLayout } from "./taskspace-layout.js";
import { applyLayoutMove } from "./taskspace-layout-operation.js";
import { readConfig } from "./config.js";

let db: Awaited<ReturnType<typeof createTestDB>>;
let root: string;
let namespaceId: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "kozane-layout-journal-"));
  mkdirSync(join(root, ".kozane"));
  writeFileSync(
    join(root, ".kozane", "config.json"),
    JSON.stringify({ name: "Test", taskspace: { defaultDir: ".", searchRoots: ["."] } }),
  );
  db = await createTestDB(join(root, "database.sqlite"));
  namespaceId = await createNamespace({ db, name: "main", isDefault: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});
async function owned(path: string) {
  const id = await addTaskspace({
    db,
    namespaceId,
    name: path,
    path,
    lastSeenAt: new Date(123000),
  });
  mkdirSync(join(root, path), { recursive: true });
  writeFileSync(
    join(root, path, TASKSPACE_MARKER_FILE),
    taskspaceMarkerText(id, namespaceId, true),
  );
  writeFileSync(join(root, path, "notes.txt"), "Original content");
  return id;
}
const plan = () => planTaskspaceLayout(db, root, readConfig(root));
const rows = () => db.select().from(localFileOperationTable);
// Source aliases share this adapter with the host package during filesystem integration tests.
const shared = () => captureApplicationRows(db as unknown as CoreDB);

it.each([
  "9007199254740993",
  "-9007199254740995",
  "1.0000000000000002",
  "CAST(x'610062' AS TEXT)",
  "x'80ff00'",
  "NULL",
])(
  "preserves opaque observation %s through layout and interrupted confirmation recovery",
  async (value) => {
    const id = await owned("notes");
    const other = await addTaskspace({ db, namespaceId, name: "other", path: "elsewhere" });
    await db.run(sql.raw(`UPDATE taskspace_local SET last_seen_at=${value}`));
    await db.run(
      sql`UPDATE taskspace SET created_at=9007199254740993,updated_at=-9007199254740995 WHERE id=${other}`,
    );
    const observations = async () =>
      (
        await db.values(
          sql`SELECT taskspace_id,typeof(last_seen_at),hex(last_seen_at) FROM taskspace_local ORDER BY taskspace_id`,
        )
      ).map((row) => Array.from(row));
    const before = await observations();
    const sharedBefore = await shared();
    const planned = await plan();
    expect(planned.moves).toHaveLength(1);
    await db.run(
      sql`CREATE TRIGGER interrupt_layout BEFORE UPDATE ON local_file_operation BEGIN SELECT RAISE(ABORT,'interrupted'); END`,
    );
    const callback = vi.spyOn(disk, "moveTaskspaceDirectory");
    expect(await applyTaskspaceLayout(db, root, planned)).toMatchObject({
      moved: [],
      failed: [expect.anything()],
    });
    const [pending] = await rows();
    expect(pending).toMatchObject({ taskspaceId: id, state: "pending", error: null });
    expect(await observations()).toEqual(before);
    expect(await shared()).toEqual(sharedBefore);
    expect(readFileSync(join(root, planned.moves[0].to, "notes.txt"), "utf8")).toBe(
      "Original content",
    );
    await db.run(sql`DROP TRIGGER interrupt_layout`);
    expect((await recoverTaskspaceOperation(db, root, pending.id, true)).status).toBe("confirmed");
    expect(await applyTaskspaceLayout(db, root, await plan())).toMatchObject({
      config: "updated",
      failed: [],
    });
    expect(callback).toHaveBeenCalledOnce();
    expect(await observations()).toEqual(before);
    expect(await shared()).toEqual(sharedBefore);
    expect(
      (await db.values(sql`SELECT path FROM taskspace_local WHERE taskspace_id=${id}`))[0][0],
    ).toBe(planned.moves[0].to);
  },
);

it.each(["notes", "taskspaces"])(
  "keeps completed %s layout pending when confirmation changes the attachment",
  async (source) => {
    const id = await owned(source);
    const original = await getTaskspace({ db, taskspaceId: id });
    const before = await shared();
    const config = readFileSync(join(root, ".kozane", "config.json"));
    const planned = await plan();
    await db.run(sql`CREATE TRIGGER change_publication AFTER UPDATE ON local_file_operation
    WHEN NEW.state='confirmed' AND OLD.state='pending' BEGIN UPDATE taskspace_local SET path='different'; END`);
    const callback = vi.spyOn(disk, "moveTaskspaceDirectory");
    expect(await applyTaskspaceLayout(db, root, planned)).toMatchObject({
      moved: [],
      config: "kept",
      failed: [expect.anything()],
    });
    expect(await shared()).toEqual(before);
    expect(await getTaskspace({ db, taskspaceId: id })).toEqual(original);
    const [pending] = await rows();
    expect(pending).toMatchObject({ state: "pending", error: null });
    expect(inspectTaskspaceDirectoryOperation(pending, root)).toBe("target-only");
    const steps = JSON.parse(pending.intent).paths.length - 1;
    expect(callback).toHaveBeenCalledTimes(steps);
    expect(readFileSync(join(root, planned.moves[0].to, "notes.txt"), "utf8")).toBe(
      "Original content",
    );
    expect(readFileSync(join(root, ".kozane", "config.json"))).toEqual(config);
    await db.run(sql`DROP TRIGGER change_publication`);
    expect((await recoverTaskspaceOperation(db, root, pending.id, true)).status).toBe("confirmed");
    expect(callback).toHaveBeenCalledTimes(steps);
    expect(await getTaskspace({ db, taskspaceId: id })).toEqual({
      ...original,
      path: planned.moves[0].to,
    });
  },
);

it("copies allowed pending batch IDs before asynchronous checks", async () => {
  const id = await owned("notes");
  const original = (await getTaskspace({ db, taskspaceId: id }))!;
  const planned = await plan();
  await db.insert(localFileOperationTable).values({
    id: "foreign",
    kind: "taskspace.file",
    version: 1,
    taskspaceId: id,
    namespaceId,
    path: "notes/file.txt",
    pathKind: "workspace_relative",
    state: "pending",
    intent: "{}",
    createdAt: new Date(),
  });
  const allowed = new Set<string>();
  const callback = vi.fn(() =>
    disk.moveTaskspaceDirectory({
      workspaceRoot: root,
      storedPath: "notes",
      taskspaceId: id,
      nextStored: planned.moves[0].to,
    }),
  );
  const changing = journalTaskspaceDirectoryChange(
    {
      db,
      namespaceId,
      root,
      original,
      request: { operation: "layout", targetPath: planned.moves[0].to },
      pendingOwnedByBatch: allowed,
      recheck: async () => {},
    },
    callback,
    (tx, path) => updateTaskspaceLocation({ db: tx, taskspaceId: id, path }),
  );
  allowed.add("foreign");
  await expect(changing).rejects.toThrow("pending");
  expect(callback).not.toHaveBeenCalled();
  expect(await rows()).toMatchObject([{ id: "foreign", state: "pending" }]);
  expect(await getTaskspace({ db, taskspaceId: id })).toEqual(original);
  expect(readFileSync(join(root, "notes", "notes.txt"), "utf8")).toBe("Original content");
});

it.each(["notes", "taskspaces"])(
  "recovers completed %s layout without repeating direct or temporary moves",
  async (path) => {
    const id = await owned(path);
    const before = await shared();
    const original = (await getTaskspace({ db, taskspaceId: id }))!;
    const config = readFileSync(join(root, ".kozane", "config.json"));
    const planned = await plan();
    await db.run(
      sql`CREATE TRIGGER reject_confirmation BEFORE UPDATE ON local_file_operation BEGIN SELECT RAISE(ABORT,'interrupted'); END`,
    );
    expect((await applyTaskspaceLayout(db, root, planned)).failed).toHaveLength(1);
    await db.run(sql`DROP TRIGGER reject_confirmation`);
    const [pending] = await rows();
    const marker = readFileSync(join(root, planned.moves[0].to, TASKSPACE_MARKER_FILE));
    const callback = vi.spyOn(disk, "moveTaskspaceDirectory");
    expect((await recoverTaskspaceOperation(db, root, pending.id)).status).toBe("confirmable");
    expect(await getTaskspace({ db, taskspaceId: id })).toEqual(original);
    expect(await rows()).toEqual([pending]);
    await db.run(
      sql`CREATE TRIGGER reject_recovery BEFORE UPDATE ON local_file_operation BEGIN SELECT RAISE(ABORT,'recovery interrupted'); END`,
    );
    await expect(recoverTaskspaceOperation(db, root, pending.id, true)).rejects.toThrow();
    expect(await getTaskspace({ db, taskspaceId: id })).toEqual(original);
    expect(await rows()).toEqual([pending]);
    expect(await shared()).toEqual(before);
    await db.run(sql`DROP TRIGGER reject_recovery`);
    expect((await recoverTaskspaceOperation(db, root, pending.id, true)).status).toBe("confirmed");
    expect(await getTaskspace({ db, taskspaceId: id })).toEqual({
      ...original,
      path: planned.moves[0].to,
    });
    expect(await shared()).toEqual(before);
    expect(readFileSync(join(root, planned.moves[0].to, TASKSPACE_MARKER_FILE))).toEqual(marker);
    expect(readFileSync(join(root, planned.moves[0].to, "notes.txt"), "utf8")).toBe(
      "Original content",
    );
    expect(readFileSync(join(root, ".kozane", "config.json"))).toEqual(config);
    expect((await applyTaskspaceLayout(db, root, await plan())).config).toBe("updated");
    expect(callback).not.toHaveBeenCalled();
  },
);

it.each(["notes", "taskspaces"])(
  "journals every planned path for %s and changes only local attachment",
  async (path) => {
    const id = await owned(path);
    const before = await shared();
    const original = (await getTaskspace({ db, taskspaceId: id }))!;
    const planned = await plan();
    const callback = vi.spyOn(disk, "moveTaskspaceDirectory");
    expect(await applyTaskspaceLayout(db, root, planned)).toMatchObject({
      config: "updated",
      failed: [],
    });
    const [row] = await rows();
    const intent = JSON.parse(row.intent);
    expect(intent).toMatchObject({ operation: "layout", targetPath: planned.moves[0].to });
    expect(intent.paths).toHaveLength(path === "taskspaces" ? 3 : 2);
    expect(callback).toHaveBeenCalledTimes(intent.paths.length - 1);
    expect(row.state).toBe("confirmed");
    expect(inspectTaskspaceDirectoryOperation(row, root)).toBe("target-only");
    expect(await shared()).toEqual(before);
    expect(await getTaskspace({ db, taskspaceId: id })).toEqual({
      ...original,
      path: planned.moves[0].to,
    });
  },
);

it("persists the full path plan before the first directory move", async () => {
  await owned("taskspaces");
  const original = disk.moveTaskspaceDirectory;
  vi.spyOn(disk, "moveTaskspaceDirectory").mockImplementation((request) => {
    const reader = new DatabaseSync(join(root, "database.sqlite"), { readOnly: true });
    try {
      const record = reader.prepare("SELECT state,intent FROM local_file_operation").get();
      expect(record?.state).toBe("pending");
      expect(JSON.parse(String(record?.intent)).paths).toHaveLength(3);
      expect(reader.prepare("SELECT path FROM taskspace_local").get()).toMatchObject({
        path: "taskspaces",
      });
    } finally {
      reader.close();
    }
    return original(request);
  });
  expect((await applyTaskspaceLayout(db, root, await plan())).failed).toEqual([]);
});

it("keeps an interrupted intermediate directory and refuses to repeat its callbacks", async () => {
  await owned("taskspaces");
  const original = disk.moveTaskspaceDirectory;
  const callback = vi.spyOn(disk, "moveTaskspaceDirectory").mockImplementation((request) => {
    if (callback.mock.calls.length === 2) throw new Error("Interrupted before second move");
    return original(request);
  });
  const config = readFileSync(join(root, ".kozane", "config.json"));
  const result = await applyTaskspaceLayout(db, root, await plan());
  expect(result).toMatchObject({ config: "kept", failed: [expect.anything()] });
  const pending = await rows();
  const intent = JSON.parse(pending[0].intent);
  expect(pending[0]).toMatchObject({
    state: "pending",
    error: expect.stringContaining("Interrupted"),
  });
  expect(readFileSync(join(root, intent.paths[1], "notes.txt"), "utf8")).toBe("Original content");
  expect(inspectTaskspaceDirectoryOperation(pending[0], root)).toBe("intermediate-only");
  expect(await applyTaskspaceLayout(db, root, await plan())).toMatchObject({
    blocked: expect.stringContaining("pending"),
    config: "kept",
  });
  expect(callback).toHaveBeenCalledTimes(2);
  expect(await rows()).toEqual(pending);
  expect(readFileSync(join(root, ".kozane", "config.json"))).toEqual(config);
});

it("detects replacement of the intermediate directory before the second step", async () => {
  await owned("taskspaces");
  const original = disk.moveTaskspaceDirectory;
  const callback = vi.spyOn(disk, "moveTaskspaceDirectory").mockImplementation((request) => {
    const result = original(request);
    if (callback.mock.calls.length === 1) {
      const intermediate = join(root, request.nextStored);
      const marker = readFileSync(join(intermediate, TASKSPACE_MARKER_FILE));
      renameSync(intermediate, join(root, "retained-original"));
      mkdirSync(intermediate);
      writeFileSync(join(intermediate, TASKSPACE_MARKER_FILE), marker);
    }
    return result;
  });
  expect((await applyTaskspaceLayout(db, root, await plan())).failed).toHaveLength(1);
  expect(callback).toHaveBeenCalledOnce();
  expect(readFileSync(join(root, "retained-original", "notes.txt"), "utf8")).toBe(
    "Original content",
  );
  expect((await rows())[0].state).toBe("pending");
});

it.each([false, true])(
  "rolls back attachment after confirmation failure (commit=%s) and supports reviewed abandonment",
  async (commit) => {
    const id = await owned("notes");
    if (commit) {
      await db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
      await db.run(
        sql`CREATE TABLE deferred_child(parent_id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
      await db.run(
        sql`CREATE TRIGGER reject_confirmation AFTER UPDATE ON local_file_operation BEGIN INSERT INTO deferred_child VALUES('missing'); END`,
      );
    } else
      await db.run(
        sql`CREATE TRIGGER reject_confirmation BEFORE UPDATE ON local_file_operation BEGIN SELECT RAISE(ABORT,'confirmation refused'); END`,
      );
    const before = await shared();
    const planned = await plan();
    const callback = vi.spyOn(disk, "moveTaskspaceDirectory");
    expect((await applyTaskspaceLayout(db, root, planned)).failed).toHaveLength(1);
    expect(await shared()).toEqual(before);
    expect(await getTaskspace({ db, taskspaceId: id })).toMatchObject({ path: "notes" });
    const [operation] = await rows();
    expect(inspectTaskspaceDirectoryOperation(operation, root)).toBe("target-only");
    expect(await applyTaskspaceLayout(db, root, planned)).toMatchObject({
      blocked: expect.any(String),
    });
    expect(callback).toHaveBeenCalledOnce();
    await db.run(sql`DROP TRIGGER reject_confirmation`);
    await updateTaskspaceLocation({ db, taskspaceId: id, path: planned.moves[0].to });
    await abandonLocalOperation(db, operation.id, "Reviewed disk and repaired attachment", true);
    expect((await applyTaskspaceLayout(db, root, await plan())).config).toBe("updated");
    expect(callback).toHaveBeenCalledOnce();
    expect((await rows())[0]).toMatchObject({
      state: "abandoned",
      abandonReason: "Reviewed disk and repaired attachment",
    });
  },
);

it("refuses a new pending operation even when an earlier global pending check was clear", async () => {
  const id = await owned("notes");
  const planned = await plan();
  await db.insert(localFileOperationTable).values({
    id: "pending",
    kind: "taskspace.file",
    version: 1,
    taskspaceId: id,
    namespaceId,
    path: "notes/file.txt",
    pathKind: "workspace_relative",
    state: "pending",
    intent: "{}",
    createdAt: new Date(),
  });
  const callback = vi.spyOn(disk, "moveTaskspaceDirectory");
  await expect(applyLayoutMove(db, root, planned.moves[0], new Set())).rejects.toThrow("pending");
  expect(callback).not.toHaveBeenCalled();
  expect(existsSync(join(root, "notes", TASKSPACE_MARKER_FILE))).toBe(true);
  expect(await rows()).toHaveLength(1);
});

it("does not place dependent taskspaces in a source whose move finished on disk but failed to commit", async () => {
  await owned("taskspaces");
  await owned("notes");
  await db.run(
    sql`CREATE TRIGGER reject_first_confirmation BEFORE UPDATE ON local_file_operation WHEN NEW.path='taskspaces' BEGIN SELECT RAISE(ABORT,'first confirmation refused'); END`,
  );
  const callback = vi.spyOn(disk, "moveTaskspaceDirectory");
  const result = await applyTaskspaceLayout(db, root, await plan());
  expect(result.moved).toEqual([]);
  expect(result.failed.map(({ move }) => move.from)).toEqual(["taskspaces", "notes"]);
  expect(result.failed[1].reason).toContain("whose move did not finish");
  expect(callback).toHaveBeenCalledTimes(2);
  expect(readFileSync(join(root, "notes", "notes.txt"), "utf8")).toBe("Original content");
  expect(existsSync(join(root, "taskspaces", "main", "notes"))).toBe(false);
  expect(await rows()).toHaveLength(1);
});
