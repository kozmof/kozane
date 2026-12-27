import { readActionHistoryRoot } from "@kozane/core/actions";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
  type Tx,
} from "@kozane/core/database";
import { bindCapturedServiceFixture } from "../../../test-utils/service-action-capture.js";
import { captureHistoryWriterState } from "../../../test-utils/action-history-writer.js";
import * as removalActions from "../../../db/managed-taskspace-removal-action.js";
import { captureApplicationRows } from "../../../test-utils/action-tables.js";
import type { DB as SourceDB } from "../../../../../core/src/database.js";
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
import { removeTaskspace } from "./mutate.js";
import { recoverTaskspaceOperation } from "./recover-operation.js";
import { recoverDirectoryOperation } from "./recover-directory.js";
import { oneAtATime } from "./queue.js";

let db: DB;
let root: string;
let taskspaceId: string;
let namespaceId: string;
let previousRoot: string | undefined;
let history: ReturnType<typeof bindCapturedServiceFixture>;
let rejectConfirmation: boolean;
let removalProbe: ((tx: Tx) => Promise<void>) | undefined;
let removalEntryProbe: ((tx: Tx) => Promise<void>) | undefined;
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
  const base = db;
  rejectConfirmation = false;
  removalProbe = undefined;
  removalEntryProbe = undefined;
  db = createDatabaseAdapter(Object.create(base), {
    read: (operation) => withReadTx(base, (tx) => operation(tx as unknown as DatabaseHandle)),
    write: (operation) =>
      withTx(base, async (tx) => {
        const result = await operation(tx);
        if (
          rejectConfirmation &&
          (await tx.values(sql`SELECT 1 FROM local_file_operation WHERE state='confirmed' LIMIT 1`))
            .length
        )
          throw Error("Interrupted confirmation commit");
        return result;
      }),
  });
  history = bindCapturedServiceFixture(db);
  const original = removalActions.prepareManagedTaskspaceRemovalAction;
  vi.spyOn(removalActions, "prepareManagedTaskspaceRemovalAction").mockImplementation((options) =>
    original({
      ...options,
      before: async (tx) => {
        await options.before(tx);
        await removalEntryProbe?.(tx);
      },
      complete: async (tx) => {
        await removalProbe?.(tx);
        await options.complete(tx);
      },
    }),
  );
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
it("refuses removed combined rename intents without changing their evidence or files", async () => {
  const pending = await interrupted("layout");
  const intent = JSON.parse(pending.intent);
  delete intent.paths;
  intent.operation = "move";
  intent.name = "final";
  await db.update(localFileOperationTable).set({ intent: JSON.stringify(intent) });
  const before = await record(),
    journal = await rows();
  const bytes = readFileSync(join(root, target, "a.txt"));
  expect(evidence.inspectTaskspaceDirectoryOperation(journal[0], root)).toBe("invalid-intent");
  expect((await recover(pending.id)).status).toBe("blocked");
  await expect(recover(pending.id, true)).rejects.toThrow("cannot be confirmed");
  expect(await record()).toEqual(before);
  expect(await rows()).toEqual(journal);
  expect(readFileSync(join(root, target, "a.txt"))).toEqual(bytes);
});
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
async function interrupted(operation: "remove" | "layout" = "layout") {
  rejectConfirmation = true;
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
      : removeTaskspace({ db }, params),
  ).rejects.toMatchObject(operation === "layout" ? { phase: "confirm" } : { status: 500 });
  rejectConfirmation = false;
  const [row] = await rows();
  expect(row).toMatchObject({ state: "pending", error: null });
  return row;
}

it.each(["remove", "layout"] as const)(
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
        name: "draft",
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

it.each(["remove", "layout"] as const)(
  "rolls back every %s change when recovery confirmation fails at commit",
  async (operation) => {
    const pending = await interrupted(operation);
    const original = await record();
    rejectConfirmation = true;
    await expect(recover(pending.id, true)).rejects.toThrow("Interrupted confirmation commit");
    expect(await record()).toEqual(original);
    expect((await db.select().from(cardTable))[0].taskspaceId).toBe(taskspaceId);
    expect(await rows()).toEqual([pending]);
    rejectConfirmation = false;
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
        ? sql`CREATE TRIGGER change_intent AFTER UPDATE ON taskspace_local BEGIN DELETE FROM local_file_operation; END`
        : sql`CREATE TRIGGER change_intent AFTER UPDATE ON taskspace_local BEGIN UPDATE local_file_operation SET intent='{}'; END`,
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

it.each(["remove", "layout"] as const)(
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
  removalProbe = async (tx) => {
    await tx.run(
      sql.raw(`CREATE TRIGGER change_confirmed AFTER UPDATE ON local_file_operation
    WHEN NEW.state='confirmed' BEGIN
      INSERT INTO taskspace(id,namespace_id,name,created_at,updated_at) VALUES('${taskspaceId}','${namespaceId}','resurrected',123,456);
      UPDATE card SET taskspace_id='${taskspaceId}';
    END`),
    );
  };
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
  if (stage === "publication")
    history.publication.run = async () => {
      throw Error("Refused recovery publication");
    };
  if (stage === "commit") rejectConfirmation = true;
  if (stage === "sql")
    removalEntryProbe = async (tx) => {
      await tx.run(
        sql`CREATE TRIGGER refuse_recovery BEFORE DELETE ON taskspace BEGIN SELECT RAISE(ABORT,'refused'); END`,
      );
    };
  if (stage === "attachment")
    removalProbe = async (tx) => {
      await tx.run(
        sql`CREATE TRIGGER refuse_recovery AFTER UPDATE ON local_file_operation BEGIN UPDATE taskspace_local SET path='changed' WHERE taskspace_id=NEW.taskspace_id; END`,
      );
    };
  const source = db as unknown as SourceDB,
    original = vi
      .mocked(removalActions.prepareManagedTaskspaceRemovalAction)
      .getMockImplementation()!,
    spy = vi.mocked(removalActions.prepareManagedTaskspaceRemovalAction);
  spy.mockClear();
  const callbacks = [
    vi.spyOn(disk, "removeTaskspaceDirectory"),
    vi.spyOn(disk, "renameTaskspaceDirectory"),
    vi.spyOn(disk, "moveTaskspaceDirectory"),
  ];
  return { pending, source, history, original, spy, callbacks };
}
it("captures reviewed removal once and keeps preview and confirmed retries read-only", async () => {
  const f = await capturedRemovalRecovery(),
    before = await captureApplicationRows(f.source);
  expect((await recover(f.pending.id)).status).toBe("confirmable");
  expect(f.spy).not.toHaveBeenCalled();
  expect(f.history.groups).toEqual([]);
  expect((await recover(f.pending.id, true)).status).toBe("confirmed");
  const runs = [...f.history.groups];
  expect(runs).toHaveLength(1);
  expect(runs[0].invocation).toEqual({
    id: runs[0].invocation.id,
    kind: "taskspaces.remove",
    contractVersion: 1,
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
  expect(f.history.groups).toEqual(runs);
  f.callbacks.forEach((callback) => expect(callback).not.toHaveBeenCalled());
  expect(runs[0].generated).toEqual({});
  expect(await readActionHistoryRoot(db, runs[0].invocation.id)).not.toBeNull();
  await f.history.verify();
});
it.each(["publication", "commit", "sql", "attachment"] as const)(
  "preserves reviewed pending evidence after captured %s failure",
  async (stage) => {
    const f = await capturedRemovalRecovery(stage),
      before = await captureApplicationRows(f.source),
      writer = await captureHistoryWriterState(f.source);
    const attempt = recover(f.pending.id, true);
    if (stage === "sql")
      await expect(attempt).rejects.toMatchObject({
        cause: expect.objectContaining({ message: expect.stringContaining("refused") }),
      });
    else
      await expect(attempt).rejects.toThrow(
        stage === "publication"
          ? "Refused recovery publication"
          : stage === "commit"
            ? "Interrupted confirmation commit"
            : "attachment changed",
      );
    expect(await captureHistoryWriterState(f.source)).toEqual(writer);
    expect(await captureApplicationRows(f.source)).toEqual(before);
    expect(await rows()).toEqual([f.pending]);
    expect(f.history.groups).toEqual([]);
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
    removalProbe = undefined;
    removalEntryProbe = undefined;
    rejectConfirmation = false;
    f.history.publication.run = undefined;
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
  expect(f.history.groups).toEqual([]);
  f.callbacks.forEach((callback) => expect(callback).not.toHaveBeenCalled());
  await f.history.verify();
});
it("returns an identical concurrent confirmation without publishing a second root", async () => {
  const f = await capturedRemovalRecovery();
  let competing = false;
  f.spy.mockImplementation((options) => {
    const outer = f.original(options);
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
        })();
      }
      return outer();
    };
  });
  expect((await recover(f.pending.id, true)).status).toBe("already-confirmed");
  const runs = f.history.groups;
  expect(runs).toHaveLength(1);
  expect(runs[0].invocation.kind).toBe("taskspaces.remove");
  expect(await readActionHistoryRoot(db, runs[0].invocation.id)).not.toBeNull();
  f.callbacks.forEach((callback) => expect(callback).not.toHaveBeenCalled());
  await f.history.verify();
});
