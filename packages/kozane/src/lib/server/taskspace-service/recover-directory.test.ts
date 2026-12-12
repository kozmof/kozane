import * as renameActions from "../../../db/managed-taskspace-rename-action.js";
import { createActionBindings } from "@kozane/core/actions";
import * as removalActions from "../../../db/managed-taskspace-removal-action.js";
import {
  installCapturePrototype,
  captureApplicationRows,
} from "../../../test-utils/action-capture.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../../core/src/database.js";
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
async function capturedRemovalRecovery(
  stage: "success" | "publication" | "commit" | "sql" | "attachment" = "success",
) {
  const pending = await interrupted("remove");
  await db.run(
    sql`UPDATE taskspace_local SET last_seen_at=9007199254740993 WHERE taskspace_id=${taskspaceId}`,
  );
  if (stage === "commit") {
    await db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
    await db.run(
      sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
    );
  }
  if (stage === "sql")
    await db.run(
      sql`CREATE TRIGGER refuse_recovery BEFORE DELETE ON taskspace BEGIN SELECT RAISE(ABORT,'refused'); END`,
    );
  if (stage === "attachment")
    await db.run(
      sql`CREATE TRIGGER refuse_recovery AFTER UPDATE ON local_file_operation BEGIN UPDATE taskspace_local SET path='changed' WHERE taskspace_id=NEW.taskspace_id; END`,
    );
  const source = db as unknown as SourceDB,
    history = await installCapturePrototype(source),
    hooks = history.hooks("recovery"),
    original = removalActions.prepareManagedTaskspaceRemovalAction;
  const allocate = vi.fn(() => {
      throw Error("Unexpected allocation");
    }),
    now = vi.fn(() => {
      throw Error("Unexpected clock");
    });
  const recording = {
    id: "recovery-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
    persistence: {
      enter: (tx: SourceTx, entry: Parameters<typeof hooks.enter>[1]) => hooks.enter(tx, entry),
      leave: hooks.leave,
      complete: async (tx: SourceTx, group: Parameters<typeof hooks.complete>[1]) => {
        expect(
          (
            await tx.values(sql`SELECT state FROM local_file_operation WHERE id=${pending.id}`)
          )[0][0],
        ).toBe("confirmed");
        await hooks.complete(tx, group);
        if (stage === "publication") throw Error("Refused recovery publication");
        if (stage === "commit") await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
      },
    },
  };
  const spy = vi
    .spyOn(removalActions, "prepareManagedTaskspaceRemovalAction")
    .mockImplementation((options) =>
      original({
        ...options,
        recording: recording as unknown as removalActions.ManagedTaskspaceRemovalRecording,
      }),
    );
  const callbacks = [
    vi.spyOn(disk, "removeTaskspaceDirectory"),
    vi.spyOn(disk, "renameTaskspaceDirectory"),
    vi.spyOn(disk, "moveTaskspaceDirectory"),
  ];
  return { pending, source, history, hooks, original, spy, callbacks, allocate, now };
}
it("captures reviewed removal once and keeps preview and confirmed retries read-only", async () => {
  const f = await capturedRemovalRecovery(),
    before = await captureApplicationRows(f.source);
  expect((await recover(f.pending.id)).status).toBe("confirmable");
  expect(f.spy).not.toHaveBeenCalled();
  expect(await f.history.runs()).toEqual([]);
  expect((await recover(f.pending.id, true)).status).toBe("confirmed");
  const runs = await f.history.runs();
  expect(runs).toHaveLength(1);
  expect(JSON.parse(runs[0].invocation!)).toEqual({
    id: "recovery-root",
    kind: "taskspaces.remove",
    contractVersion: 3,
    input: { args: { namespaceId, taskspaceId } },
  });
  expect(await captureApplicationRows(f.source)).toEqual(
    before
      .filter((row) => !(row.table === "taskspace" && row.row.id[1] === taskspaceId))
      .map((row) =>
        row.table === "card" && row.row.taskspace_id[1] === taskspaceId
          ? { ...row, row: { ...row.row, taskspace_id: ["null"] } }
          : row,
      ),
  );
  expect(
    (
      await db.values(
        sql`SELECT CAST(last_seen_at AS TEXT) FROM taskspace_local WHERE taskspace_id=${taskspaceId}`,
      )
    )[0][0],
  ).toBe("9007199254740993");
  f.spy.mockClear();
  expect((await recover(f.pending.id, true)).status).toBe("already-confirmed");
  expect(f.spy).not.toHaveBeenCalled();
  expect(await f.history.runs()).toEqual(runs);
  f.callbacks.forEach((callback) => expect(callback).not.toHaveBeenCalled());
  expect(f.allocate).not.toHaveBeenCalled();
  expect(f.now).not.toHaveBeenCalled();
  await f.history.verify();
});
it.each(["publication", "commit", "sql", "attachment"] as const)(
  "preserves reviewed pending evidence after captured %s failure",
  async (stage) => {
    const f = await capturedRemovalRecovery(stage),
      before = await captureApplicationRows(f.source);
    await expect(recover(f.pending.id, true)).rejects.toThrow();
    expect(await captureApplicationRows(f.source)).toEqual(before);
    expect(await rows()).toEqual([f.pending]);
    expect(await f.history.runs()).toEqual([]);
    expect(existsSync(join(root, path))).toBe(false);
    expect(
      (
        await db.values(
          sql`SELECT path,CAST(last_seen_at AS TEXT) FROM taskspace_local WHERE taskspace_id=${taskspaceId}`,
        )
      )[0][0],
    ).toBe(path);
    expect(
      (
        await db.values(
          sql`SELECT CAST(last_seen_at AS TEXT) FROM taskspace_local WHERE taskspace_id=${taskspaceId}`,
        )
      )[0][0],
    ).toBe("9007199254740993");
    f.callbacks.forEach((callback) => expect(callback).not.toHaveBeenCalled());
    if (stage === "sql" || stage === "attachment") await db.run(sql`DROP TRIGGER refuse_recovery`);
    f.spy.mockImplementation((options) =>
      f.original({
        ...options,
        recording: {
          id: "recovery-retry",
          bindings: createActionBindings({ mode: "record", allocateId: f.allocate, now: f.now }),
          persistence: f.history.hooks("retry"),
        } as unknown as removalActions.ManagedTaskspaceRemovalRecording,
      }),
    );
    expect((await recover(f.pending.id, true)).status).toBe("confirmed");
    await f.history.verify();
  },
);
it("refuses changed disk evidence after preflight without repeating removal", async () => {
  const f = await capturedRemovalRecovery(),
    inspect = evidence.inspectTaskspaceDirectoryOperation;
  let observations = 0;
  vi.spyOn(evidence, "inspectTaskspaceDirectoryOperation").mockImplementation((...args) => {
    const result = inspect(...args);
    if (++observations === 2) {
      mkdirSync(join(root, path));
      writeFileSync(join(root, path, "newer.txt"), "Newer bytes");
    }
    return result;
  });
  await expect(recover(f.pending.id, true)).rejects.toThrow("cannot be confirmed");
  expect(await rows()).toEqual([f.pending]);
  expect(await db.values(sql`SELECT id FROM taskspace WHERE id=${taskspaceId}`)).toHaveLength(1);
  expect(readFileSync(join(root, path, "newer.txt"), "utf8")).toBe("Newer bytes");
  expect(await f.history.runs()).toEqual([]);
  f.callbacks.forEach((callback) => expect(callback).not.toHaveBeenCalled());
  await f.history.verify();
});
it("returns an identical concurrent confirmation without publishing a second root", async () => {
  const f = await capturedRemovalRecovery(),
    outerHooks = f.history.hooks("outer"),
    otherHooks = f.history.hooks("other");
  let competing = false;
  f.spy.mockImplementation((options) => {
    const outer = f.original({
      ...options,
      recording: {
        id: "outer",
        bindings: createActionBindings({ mode: "record", allocateId: f.allocate, now: f.now }),
        persistence: outerHooks,
      } as unknown as removalActions.ManagedTaskspaceRemovalRecording,
    });
    return async () => {
      if (!competing) {
        competing = true;
        await f.original({
          db,
          context: options.context,
          namespaceId,
          taskspaceId,
          before: async () => {},
          complete: async (tx) => {
            await tx.run(
              sql`UPDATE local_file_operation SET state='confirmed',confirmed_at=123 WHERE id=${f.pending.id}`,
            );
          },
          recording: {
            id: "other",
            bindings: createActionBindings({ mode: "record", allocateId: f.allocate, now: f.now }),
            persistence: otherHooks,
          } as unknown as removalActions.ManagedTaskspaceRemovalRecording,
        })();
      }
      return outer();
    };
  });
  expect((await recover(f.pending.id, true)).status).toBe("already-confirmed");
  const runs = await f.history.runs();
  expect(runs).toHaveLength(1);
  expect(JSON.parse(runs[0].invocation!).id).toBe("other");
  f.callbacks.forEach((callback) => expect(callback).not.toHaveBeenCalled());
  await f.history.verify();
});

async function capturedMoveRecovery(
  stage: "success" | "publication" | "commit" | "sql" | "attachment" | "receipt" = "success",
) {
  const pending = await interrupted("move");
  await db.run(
    sql`UPDATE taskspace_local SET last_seen_at=9007199254740993 WHERE taskspace_id=${taskspaceId}`,
  );
  if (stage === "commit") {
    await db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
    await db.run(
      sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
    );
  }
  if (stage === "sql")
    await db.run(
      sql`CREATE TRIGGER refuse_recovery BEFORE UPDATE ON taskspace BEGIN SELECT RAISE(ABORT,'refused'); END`,
    );
  if (stage === "attachment")
    await db.run(
      sql`CREATE TRIGGER refuse_recovery AFTER UPDATE ON local_file_operation BEGIN UPDATE taskspace_local SET path='changed' WHERE taskspace_id=NEW.taskspace_id; END`,
    );
  if (stage === "receipt")
    await db.run(
      sql`CREATE TRIGGER refuse_recovery AFTER UPDATE ON local_file_operation WHEN NEW.intent<>'changed' BEGIN UPDATE local_file_operation SET intent='changed' WHERE id=NEW.id; END`,
    );
  const source = db as unknown as SourceDB,
    history = await installCapturePrototype(source),
    hooks = history.hooks("move-recovery"),
    original = renameActions.prepareManagedTaskspaceRenameAction;
  const allocate = vi.fn(() => {
      throw Error("Unexpected allocation");
    }),
    now = vi.fn(() => 1700000000);
  const recording = {
    id: "move-recovery-root",
    bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
    persistence: {
      enter: (tx: SourceTx, entry: Parameters<typeof hooks.enter>[1]) => hooks.enter(tx, entry),
      leave: hooks.leave,
      complete: async (tx: SourceTx, group: Parameters<typeof hooks.complete>[1]) => {
        expect(
          (
            await tx.values(sql`SELECT state FROM local_file_operation WHERE id=${pending.id}`)
          )[0][0],
        ).toBe("confirmed");
        await hooks.complete(tx, group);
        if (stage === "publication") throw Error("Refused recovery publication");
        if (stage === "commit") await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
      },
    },
  };
  const spy = vi
    .spyOn(renameActions, "prepareManagedTaskspaceRenameAction")
    .mockImplementation((options) =>
      original({
        ...options,
        recording: recording as unknown as renameActions.ManagedTaskspaceRenameRecording,
      }),
    );
  const callbacks = [
    vi.spyOn(disk, "removeTaskspaceDirectory"),
    vi.spyOn(disk, "renameTaskspaceDirectory"),
    vi.spyOn(disk, "moveTaskspaceDirectory"),
  ];
  return { pending, source, history, hooks, original, spy, callbacks, allocate, now };
}
it("captures reviewed move recovery once with a bound clock and atomic path confirmation", async () => {
  const f = await capturedMoveRecovery(),
    before = await captureApplicationRows(f.source);
  expect((await recover(f.pending.id)).status).toBe("confirmable");
  expect(f.spy).not.toHaveBeenCalled();
  expect(await f.history.runs()).toEqual([]);
  expect((await recover(f.pending.id, true)).status).toBe("confirmed");
  const runs = await f.history.runs();
  expect(runs).toHaveLength(1);
  expect(JSON.parse(runs[0].invocation!)).toEqual({
    id: "move-recovery-root",
    kind: "taskspaces.rename",
    contractVersion: 3,
    input: { args: { namespaceId, taskspaceId }, body: { name: "final" } },
  });
  expect(await captureApplicationRows(f.source)).toEqual(
    before.map((row) =>
      row.table === "taskspace" && row.row.id[1] === taskspaceId
        ? {
            ...row,
            row: { ...row.row, name: ["text", "final"], updated_at: ["integer", "1700000000"] },
          }
        : row,
    ),
  );
  const local = (
    await db.values(
      sql`SELECT path,path_kind,CAST(last_seen_at AS TEXT) FROM taskspace_local WHERE taskspace_id=${taskspaceId}`,
    )
  )[0];
  expect([local[0], local[1], local[2]]).toEqual([
    target,
    "workspace_relative",
    "9007199254740993",
  ]);
  expect((await rows())[0]).toMatchObject({
    ...f.pending,
    state: "confirmed",
    confirmedAt: expect.any(Date),
  });
  f.spy.mockClear();
  expect((await recover(f.pending.id, true)).status).toBe("already-confirmed");
  expect(f.spy).not.toHaveBeenCalled();
  expect(await f.history.runs()).toEqual(runs);
  expect(f.allocate).not.toHaveBeenCalled();
  expect(f.now).toHaveBeenCalledTimes(1);
  f.callbacks.forEach((callback) => expect(callback).not.toHaveBeenCalled());
  expect(readFileSync(join(root, target, "a.txt"), "utf8")).toBe("Retained content");
  await f.history.verify();
});
it.each(["publication", "commit", "sql", "attachment", "receipt"] as const)(
  "keeps reviewed move evidence pending after captured %s failure",
  async (stage) => {
    const f = await capturedMoveRecovery(stage),
      before = await captureApplicationRows(f.source);
    await expect(recover(f.pending.id, true)).rejects.toThrow();
    expect(await captureApplicationRows(f.source)).toEqual(before);
    expect(await rows()).toEqual([f.pending]);
    expect(await f.history.runs()).toEqual([]);
    const local = (
      await db.values(
        sql`SELECT path,CAST(last_seen_at AS TEXT) FROM taskspace_local WHERE taskspace_id=${taskspaceId}`,
      )
    )[0];
    expect([local[0], local[1]]).toEqual([path, "9007199254740993"]);
    expect(existsSync(join(root, path))).toBe(false);
    expect(readFileSync(join(root, target, "a.txt"), "utf8")).toBe("Retained content");
    f.callbacks.forEach((callback) => expect(callback).not.toHaveBeenCalled());
    if (["sql", "attachment", "receipt"].includes(stage))
      await db.run(sql`DROP TRIGGER refuse_recovery`);
    f.spy.mockImplementation((options) =>
      f.original({
        ...options,
        recording: {
          id: "move-retry",
          bindings: createActionBindings({ mode: "record", allocateId: f.allocate, now: f.now }),
          persistence: f.history.hooks("move-retry"),
        } as unknown as renameActions.ManagedTaskspaceRenameRecording,
      }),
    );
    expect((await recover(f.pending.id, true)).status).toBe("confirmed");
    await f.history.verify();
  },
);
it.each([0, 8640000000001])(
  "handles reviewed move clock %s without losing evidence",
  async (clock) => {
    const f = await capturedMoveRecovery(),
      before = await captureApplicationRows(f.source);
    f.now.mockReturnValue(clock);
    if (clock === 0) {
      expect((await recover(f.pending.id, true)).status).toBe("confirmed");
      expect(
        (await db.values(sql`SELECT updated_at FROM taskspace WHERE id=${taskspaceId}`))[0][0],
      ).toBe(0);
      await f.history.verify();
    } else {
      await expect(recover(f.pending.id, true)).rejects.toThrow();
      expect(await captureApplicationRows(f.source)).toEqual(before);
      expect(await rows()).toEqual([f.pending]);
      expect(await f.history.runs()).toEqual([]);
      await f.history.verify();
    }
    f.callbacks.forEach((callback) => expect(callback).not.toHaveBeenCalled());
    expect(readFileSync(join(root, target, "a.txt"), "utf8")).toBe("Retained content");
  },
);
it("preserves newer disk content if move evidence changes after preflight", async () => {
  const f = await capturedMoveRecovery(),
    inspect = evidence.inspectTaskspaceDirectoryOperation;
  let observations = 0;
  vi.spyOn(evidence, "inspectTaskspaceDirectoryOperation").mockImplementation((...args) => {
    const result = inspect(...args);
    if (++observations === 2) {
      mkdirSync(join(root, path));
      writeFileSync(join(root, path, "newer.txt"), "Newer bytes");
    }
    return result;
  });
  await expect(recover(f.pending.id, true)).rejects.toThrow("cannot be confirmed");
  expect(await rows()).toEqual([f.pending]);
  expect((await db.values(sql`SELECT name FROM taskspace WHERE id=${taskspaceId}`))[0][0]).toBe(
    "draft",
  );
  expect(readFileSync(join(root, path, "newer.txt"), "utf8")).toBe("Newer bytes");
  expect(readFileSync(join(root, target, "a.txt"), "utf8")).toBe("Retained content");
  expect(await f.history.runs()).toEqual([]);
  f.callbacks.forEach((callback) => expect(callback).not.toHaveBeenCalled());
  await f.history.verify();
});
it("returns an identical concurrent move confirmation without rebinding the clock", async () => {
  const f = await capturedMoveRecovery(),
    outerHooks = f.history.hooks("outer-move"),
    otherHooks = f.history.hooks("other-move");
  let competing = false;
  f.spy.mockImplementation((options) => {
    const outer = f.original({
      ...options,
      recording: {
        id: "outer-move",
        bindings: createActionBindings({ mode: "record", allocateId: f.allocate, now: f.now }),
        persistence: outerHooks,
      } as unknown as renameActions.ManagedTaskspaceRenameRecording,
    });
    return async () => {
      if (!competing) {
        competing = true;
        await f.original({
          db,
          context: options.context,
          namespaceId,
          taskspaceId,
          body: { name: "final" },
          before: async () => {},
          complete: async (tx) => {
            await tx.run(
              sql`UPDATE taskspace_local SET path=${target} WHERE taskspace_id=${taskspaceId}`,
            );
            await tx.run(
              sql`UPDATE local_file_operation SET state='confirmed',confirmed_at=123 WHERE id=${f.pending.id}`,
            );
          },
          recording: {
            id: "other-move",
            bindings: createActionBindings({ mode: "record", allocateId: f.allocate, now: f.now }),
            persistence: otherHooks,
          } as unknown as renameActions.ManagedTaskspaceRenameRecording,
        })();
      }
      return outer();
    };
  });
  expect((await recover(f.pending.id, true)).status).toBe("already-confirmed");
  const runs = await f.history.runs();
  expect(runs).toHaveLength(1);
  expect(JSON.parse(runs[0].invocation!).id).toBe("other-move");
  expect(f.now).toHaveBeenCalledTimes(1);
  expect(f.allocate).not.toHaveBeenCalled();
  f.callbacks.forEach((callback) => expect(callback).not.toHaveBeenCalled());
  await f.history.verify();
});
