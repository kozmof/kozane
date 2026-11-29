import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { createTestDB } from "../../../test-utils/db.js";
import type { DB } from "../../../db/database.js";
import { addNamespace } from "../../../db/api/namespace.js";
import { addScope } from "../../../db/api/scope.js";
import {
  addTaskspace,
  getTaskspace,
  updateTaskspaceName,
  updateTaskspaceLocation,
} from "../../../db/api/taskspace.js";
import {
  cardTable,
  layerTable,
  partitionTable,
  localFileOperationTable,
  taskspaceTable,
  taskspaceLocalTable,
} from "../../../db/schema.js";
import { _resetWorkspaceRootForTest } from "../../../db/internal/config.js";
import { TASKSPACE_MARKER_FILE, taskspaceMarkerText } from "../../taskspace-marker.js";
import * as disk from "../taskspace-directory.js";
import * as evidence from "../taskspace-directory-operations.js";
import { journalTaskspaceDirectoryChange } from "./directory-operation.js";
import { removeTaskspace, renameTaskspace } from "./mutate.js";
import { recoverTaskspaceOperation } from "./recover-operation.js";
import { recoverDirectoryOperation } from "./recover-directory.js";
import { oneAtATime } from "./queue.js";

let db: DB;
let root: string;
let taskspaceId: string;
let namespaceId: string;
let previousRoot: string | undefined;
const path = join("tasks", "draft");
const target = join("tasks", "final");
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "kozane-directory-recovery-"));
  mkdirSync(join(root, ".kozane"));
  writeFileSync(
    join(root, ".kozane", "config.json"),
    JSON.stringify({ name: "Test", taskspace: { defaultDir: "tasks", namespaceDirs: false } }),
  );
  mkdirSync(join(root, path), { recursive: true });
  writeFileSync(join(root, path, "a.txt"), "Retained content");
  db = await createTestDB(join(root, "database.sqlite"));
  namespaceId = await addNamespace({ db, name: "Namespace" });
  taskspaceId = await addTaskspace({
    db,
    namespaceId,
    name: "draft",
    path,
    lastSeenAt: new Date(123000),
  });
  writeFileSync(
    join(root, path, TASKSPACE_MARKER_FILE),
    taskspaceMarkerText(taskspaceId, namespaceId, true),
  );
  await db.insert(partitionTable).values({ id: "p", namespaceId, name: "Inbox", isDefault: true });
  await db.insert(layerTable).values({ id: "l", namespaceId, name: "Base", isDefault: true });
  await db
    .insert(cardTable)
    .values({ id: "card", partitionId: "p", layerId: "l", taskspaceId, content: "Linked" });
  previousRoot = process.env.KOZANE_WORKSPACE_ROOT;
  process.env.KOZANE_WORKSPACE_ROOT = root;
  _resetWorkspaceRootForTest();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  if (previousRoot === undefined) delete process.env.KOZANE_WORKSPACE_ROOT;
  else process.env.KOZANE_WORKSPACE_ROOT = previousRoot;
  _resetWorkspaceRootForTest();
  rmSync(root, { recursive: true, force: true });
});
const record = () => getTaskspace({ db, taskspaceId });
const rows = () => db.select().from(localFileOperationTable);
const recover = (id: string, apply = false) => recoverTaskspaceOperation(db, root, id, apply);
it.each(
  (["preflight", "publication"] as const).flatMap((phase) =>
    (["unmarked", "different-directory", "foreign-marker"] as const).map(
      (kind) => [phase, kind] as const,
    ),
  ),
)(
  "refuses a conflicting layout source during %s (%s) and preserves newer disk state",
  async (phase, kind) => {
    const pending = await interrupted("layout");
    const before = await record(),
      attachment = await db.select().from(taskspaceLocalTable);
    const conflict = () => {
      mkdirSync(join(root, path));
      writeFileSync(join(root, path, "newer.txt"), "Newer independent work");
      if (kind !== "unmarked")
        writeFileSync(
          join(root, path, TASKSPACE_MARKER_FILE),
          taskspaceMarkerText(
            kind === "different-directory" ? taskspaceId : "other-task",
            namespaceId,
            true,
          ),
        );
    };
    if (phase === "preflight") conflict();
    else {
      const inspect = evidence.inspectTaskspaceDirectoryOperation;
      let observations = 0;
      vi.spyOn(evidence, "inspectTaskspaceDirectoryOperation").mockImplementation((...args) => {
        const result = inspect(...args);
        if (++observations === 1) conflict();
        return result;
      });
    }
    await expect(recover(pending.id, true)).rejects.toThrow(
      "Directory operation cannot be confirmed",
    );
    expect(await rows()).toEqual([pending]);
    expect(await record()).toEqual(before);
    expect(await db.select().from(taskspaceLocalTable)).toEqual(attachment);
    expect(readFileSync(join(root, path, "newer.txt"), "utf8")).toBe("Newer independent work");
    expect(readFileSync(join(root, target, "a.txt"), "utf8")).toBe("Retained content");
    rmSync(join(root, path), { recursive: true });
    expect((await recover(pending.id, true)).status).toBe("confirmed");
  },
);
async function interrupted(operation: "move" | "remove" | "layout" = "move") {
  await db.run(
    sql`CREATE TRIGGER reject_confirmation BEFORE UPDATE ON local_file_operation BEGIN SELECT RAISE(ABORT,'interrupted'); END`,
  );
  const params = { namespaceId, taskspaceId };
  await expect(
    operation === "layout"
      ? journalTaskspaceDirectoryChange(
          {
            db,
            namespaceId,
            root,
            original: (await record())!,
            request: { operation: "layout", targetPath: target },
            recheck: async () => {},
          },
          () =>
            disk.moveTaskspaceDirectory({
              workspaceRoot: root,
              storedPath: path,
              taskspaceId,
              nextStored: target,
            }),
          (tx) => updateTaskspaceLocation({ db: tx, taskspaceId, path: target }),
        )
      : operation === "move"
        ? renameTaskspace({ db }, params, { name: "final" })
        : removeTaskspace({ db }, params),
  ).rejects.toMatchObject(operation === "layout" ? { phase: "confirm" } : { status: 500 });
  await db.run(sql`DROP TRIGGER reject_confirmation`);
  const [row] = await rows();
  expect(row).toMatchObject({ state: "pending", error: null });
  return row;
}

it.each(["move", "remove", "layout"] as const)(
  "previews %s read-only and confirms all database changes together without disk callbacks",
  async (operation) => {
    const original = await record();
    const attachment = await db.select().from(taskspaceLocalTable);
    const pending = await interrupted(operation);
    const callbacks = [
      vi.spyOn(disk, "renameTaskspaceDirectory"),
      vi.spyOn(disk, "removeTaskspaceDirectory"),
      vi.spyOn(disk, "moveTaskspaceDirectory"),
      vi.spyOn(disk, "claimTaskspaceDirectory"),
    ];
    const marker =
      operation !== "remove" ? readFileSync(join(root, target, TASKSPACE_MARKER_FILE)) : null;
    expect((await recover(pending.id)).status).toBe("confirmable");
    expect(await record()).toEqual(original);
    expect(await rows()).toEqual([pending]);
    expect((await db.select().from(cardTable))[0].taskspaceId).toBe(taskspaceId);
    expect((await recover(pending.id, true)).status).toBe("confirmed");
    if (operation !== "remove") {
      expect(await record()).toMatchObject({
        name: operation === "move" ? "final" : "draft",
        path: target,
        createdAt: original!.createdAt,
        lastSeenAt: original!.lastSeenAt,
      });
      expect(readFileSync(join(root, target, TASKSPACE_MARKER_FILE))).toEqual(marker);
      expect(readFileSync(join(root, target, "a.txt"), "utf8")).toBe("Retained content");
    } else {
      expect(await record()).toBeUndefined();
      expect((await db.select().from(cardTable))[0].taskspaceId).toBeNull();
      expect(await db.select().from(taskspaceLocalTable)).toEqual(attachment);
      expect(existsSync(join(root, path))).toBe(false);
    }
    const confirmed = await rows();
    expect(confirmed[0]).toMatchObject({
      ...pending,
      state: "confirmed",
      confirmedAt: expect.any(Date),
    });
    expect((await recover(pending.id, true)).status).toBe("already-confirmed");
    expect(await rows()).toEqual(confirmed);
    callbacks.forEach((callback) => expect(callback).not.toHaveBeenCalled());
  },
);

it.each(["move", "remove", "layout"] as const)(
  "rolls back every %s change when recovery confirmation fails at commit",
  async (operation) => {
    const pending = await interrupted(operation);
    const original = await record();
    await db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
    await db.run(
      sql`CREATE TABLE deferred_child(parent_id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
    );
    await db.run(
      sql`CREATE TRIGGER reject_recovery AFTER UPDATE ON local_file_operation BEGIN INSERT INTO deferred_child VALUES('missing'); END`,
    );
    await expect(recover(pending.id, true)).rejects.toThrow();
    expect(await record()).toEqual(original);
    expect((await db.select().from(cardTable))[0].taskspaceId).toBe(taskspaceId);
    expect(await rows()).toEqual([pending]);
    await db.run(sql`DROP TRIGGER reject_recovery`);
    expect((await recover(pending.id, true)).status).toBe("confirmed");
  },
);

it.each(["delete", "intent"] as const)(
  "rolls back shared changes if a trigger alters journal %s during recovery",
  async (changed) => {
    const pending = await interrupted();
    const original = await record();
    await db.run(
      changed === "delete"
        ? sql`CREATE TRIGGER change_intent AFTER UPDATE ON taskspace BEGIN DELETE FROM local_file_operation; END`
        : sql`CREATE TRIGGER change_intent AFTER UPDATE ON taskspace BEGIN UPDATE local_file_operation SET intent='{}'; END`,
    );
    await expect(recover(pending.id, true)).rejects.toThrow("intent changed or is missing");
    expect(await record()).toEqual(original);
    expect(await rows()).toEqual([pending]);
  },
);

it.each([
  "label",
  "attachment",
  "missing-taskspace",
  "namespace",
  "scope",
  "timestamp",
  "invalid-snapshot",
  "invalid-destination",
  "recorded-error",
  "source-only",
  "missing-directory",
  "marker",
  "inode",
  "symlink",
] as const)("preserves evidence and refuses recovery after %s changes", async (changed) => {
  const pending = await interrupted();
  if (changed === "label") await updateTaskspaceName({ db, taskspaceId, name: "Later label" });
  if (changed === "attachment")
    await updateTaskspaceLocation({ db, taskspaceId, path: "elsewhere" });
  if (changed === "missing-taskspace")
    await db.delete(taskspaceTable).where(eq(taskspaceTable.id, taskspaceId));
  if (changed === "namespace")
    await db
      .update(taskspaceTable)
      .set({ namespaceId: null })
      .where(eq(taskspaceTable.id, taskspaceId));
  if (changed === "scope") {
    const scopeId = await addScope({ db, name: "Later scope" });
    await db.update(taskspaceTable).set({ scopeId }).where(eq(taskspaceTable.id, taskspaceId));
  }
  if (changed === "timestamp")
    await db
      .update(taskspaceTable)
      .set({ updatedAt: new Date(1000) })
      .where(eq(taskspaceTable.id, taskspaceId));
  if (changed === "invalid-snapshot" || changed === "invalid-destination") {
    const intent = JSON.parse(pending.intent);
    if (changed === "invalid-snapshot") delete intent.before.createdAt;
    else intent.targetPath = "../outside";
    await db.update(localFileOperationTable).set({ intent: JSON.stringify(intent) });
  }
  if (changed === "recorded-error")
    await db.update(localFileOperationTable).set({ error: "Partial filesystem failure" });
  if (changed === "source-only") renameSync(join(root, target), join(root, path));
  if (changed === "missing-directory") rmSync(join(root, target), { recursive: true });
  if (changed === "marker") writeFileSync(join(root, target, TASKSPACE_MARKER_FILE), "{}");
  if (changed === "inode" || changed === "symlink") {
    renameSync(join(root, target), join(root, "kept"));
    if (changed === "symlink") symlinkSync(join(root, "kept"), join(root, target));
    else {
      mkdirSync(join(root, target));
      writeFileSync(
        join(root, target, TASKSPACE_MARKER_FILE),
        taskspaceMarkerText(taskspaceId, namespaceId, true),
      );
    }
  }
  const original = await record();
  const evidence = await rows();
  expect((await recover(pending.id)).status).toBe("blocked");
  await expect(recover(pending.id, true)).rejects.toThrow("cannot be confirmed");
  expect(await record()).toEqual(original);
  expect(await rows()).toEqual(evidence);
});

it("compares snapshot fields independently of JSON key order", async () => {
  const pending = await interrupted();
  const intent = JSON.parse(pending.intent);
  intent.before = Object.fromEntries(Object.entries(intent.before).reverse());
  await db.update(localFileOperationTable).set({ intent: JSON.stringify(intent) });
  expect((await recover(pending.id, true)).status).toBe("confirmed");
});

it("serializes competing recovery attempts on the actual taskspace queue and rechecks after waiting", async () => {
  const pending = await interrupted();
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const earlier = oneAtATime(taskspaceId, async () => {
    entered();
    await gate;
    await updateTaskspaceName({ db, taskspaceId, name: "Later label" });
  });
  await started;
  const attempt = recover(pending.id, true);
  release();
  await earlier;
  await expect(attempt).rejects.toThrow("changed since");
  expect(await rows()).toEqual([pending]);
});

it("confirms once when two recovery attempts race", async () => {
  const pending = await interrupted();
  const results = await Promise.all([recover(pending.id, true), recover(pending.id, true)]);
  expect(results.map((result) => result.status).sort()).toEqual(["already-confirmed", "confirmed"]);
});

it("refuses abandoned operations and directory recovery of another kind without discarding evidence", async () => {
  const pending = await interrupted();
  await db
    .update(localFileOperationTable)
    .set({ state: "abandoned", abandonedAt: new Date(), abandonReason: "Reviewed" });
  await expect(recover(pending.id, true)).rejects.toThrow("abandoned");
  await db.update(localFileOperationTable).set({ kind: "taskspace.file" });
  const evidence = await rows();
  await expect(recoverDirectoryOperation(db, root, pending.id, true)).rejects.toThrow(
    "not a directory mutation",
  );
  expect(await rows()).toEqual(evidence);
  await expect(recover("missing")).rejects.toThrow("not found");
});

it.each(["move", "remove", "layout"] as const)(
  "preserves an unsafe local observation during %s recovery",
  async (operation) => {
    const pending = await interrupted(operation);
    await db.run(sql`UPDATE taskspace_local SET last_seen_at=9007199254740993`);
    expect((await recover(pending.id)).status).toBe("confirmable");
    expect((await recover(pending.id, true)).status).toBe("confirmed");
    expect(
      (await db.values(sql`SELECT CAST(last_seen_at AS TEXT) FROM taskspace_local`))[0][0],
    ).toBe("9007199254740993");
  },
);

it.each([
  "intent",
  "receipt",
  "state",
  "label",
  "scope",
  "timestamp",
  "attachment",
  "observation",
  "namespace",
] as const)(
  "rolls back move recovery after confirmation triggers change final %s state",
  async (field) => {
    const pending = await interrupted();
    const statements = {
      intent: "UPDATE local_file_operation SET intent='{}' WHERE id=NEW.id",
      receipt: "UPDATE local_file_operation SET confirmed_at=confirmed_at+1 WHERE id=NEW.id",
      state: "UPDATE local_file_operation SET state='pending',confirmed_at=NULL WHERE id=NEW.id",
      label: "UPDATE taskspace SET name='later'",
      scope: "UPDATE taskspace SET scope_id='other-scope'",
      timestamp: "UPDATE taskspace SET updated_at=updated_at+1",
      attachment: "UPDATE taskspace_local SET path='elsewhere'",
      observation: "UPDATE taskspace_local SET last_seen_at=NULL",
      namespace: "DELETE FROM namespace",
    };
    if (field === "scope")
      await db.run(sql`INSERT INTO scope(id,name) VALUES('other-scope','Other')`);
    await db.run(
      sql.raw(`CREATE TRIGGER change_confirmed AFTER UPDATE ON local_file_operation
      WHEN NEW.state='confirmed' AND OLD.state='pending' BEGIN ${statements[field]}; END`),
    );
    const original = await record();
    const attachment = await db.select().from(taskspaceLocalTable);
    await expect(recover(pending.id, true)).rejects.toThrow();
    expect(await record()).toEqual(original);
    expect(await db.select().from(taskspaceLocalTable)).toEqual(attachment);
    expect((await db.select().from(cardTable))[0].taskspaceId).toBe(taskspaceId);
    expect(await rows()).toEqual([pending]);
    expect(readFileSync(join(root, target, "a.txt"), "utf8")).toBe("Retained content");
  },
);

it("rolls back layout publication when a confirmation trigger changes shared fields", async () => {
  const pending = await interrupted("layout");
  await db.run(sql`CREATE TRIGGER change_confirmed AFTER UPDATE ON local_file_operation
    WHEN NEW.state='confirmed' BEGIN UPDATE taskspace SET updated_at=updated_at+1; END`);
  const original = await record();
  await expect(recover(pending.id, true)).rejects.toThrow();
  expect(await record()).toEqual(original);
  expect(await rows()).toEqual([pending]);
});

it("rolls back removal when a trigger relinks a card to the deleted identity", async () => {
  const pending = await interrupted("remove");
  await db.run(
    sql.raw(`CREATE TRIGGER change_confirmed AFTER UPDATE ON local_file_operation
    WHEN NEW.state='confirmed' BEGIN
      INSERT INTO taskspace(id,namespace_id,name,created_at,updated_at) VALUES('${taskspaceId}','${namespaceId}','resurrected',123,456);
      UPDATE card SET taskspace_id='${taskspaceId}';
    END`),
  );
  const original = await record();
  await expect(recover(pending.id, true)).rejects.toThrow();
  expect(await record()).toEqual(original);
  expect((await db.select().from(cardTable))[0].taskspaceId).toBe(taskspaceId);
  expect(await rows()).toEqual([pending]);
  expect(existsSync(join(root, path))).toBe(false);
});

it("leaves newer directory evidence intact when it changes during confirmation", async () => {
  const pending = await interrupted();
  const observe = evidence.inspectTaskspaceDirectoryOperation;
  let observations = 0;
  vi.spyOn(evidence, "inspectTaskspaceDirectoryOperation").mockImplementation((...args) => {
    const result = observe(...args);
    if (++observations === 1)
      writeFileSync(join(root, target, TASKSPACE_MARKER_FILE), "Newer marker");
    return result;
  });
  const original = await record();
  await expect(recover(pending.id, true)).rejects.toThrow();
  expect(await record()).toEqual(original);
  expect(await rows()).toEqual([pending]);
  expect(readFileSync(join(root, target, TASKSPACE_MARKER_FILE), "utf8")).toBe("Newer marker");
});

it.each(["1.0000000000000002", "x'80ff00'", "CAST(x'610062' AS TEXT)"])(
  "preserves the SQL observation value %s during layout recovery",
  async (value) => {
    const pending = await interrupted("layout");
    await db.run(sql.raw(`UPDATE taskspace_local SET last_seen_at=${value}`));
    const observation = async () =>
      Array.from(
        (
          await db.values(sql`SELECT typeof(last_seen_at),hex(last_seen_at),
      CASE WHEN typeof(last_seen_at)='real' THEN last_seen_at ELSE NULL END FROM taskspace_local`)
        )[0],
      );
    const before = await observation();
    expect((await recover(pending.id, true)).status).toBe("confirmed");
    expect(await observation()).toEqual(before);
  },
);

it("rejects a changed REAL observation even when SQLite text formatting is unchanged", async () => {
  const pending = await interrupted("layout");
  await db.run(sql`UPDATE taskspace_local SET last_seen_at=1.0000000000000002`);
  await db.run(sql`CREATE TRIGGER change_confirmed AFTER UPDATE ON local_file_operation
    WHEN NEW.state='confirmed' BEGIN UPDATE taskspace_local SET last_seen_at=1.0000000000000004; END`);
  await expect(recover(pending.id, true)).rejects.toThrow("attachment changed");
  expect((await db.values(sql`SELECT last_seen_at FROM taskspace_local`))[0][0]).toBe(
    1.0000000000000002,
  );
  expect(await rows()).toEqual([pending]);
});
