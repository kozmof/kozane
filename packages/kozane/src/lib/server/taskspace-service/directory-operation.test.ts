import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
  type Tx,
} from "@kozane/core/database";
import { bindCapturedServiceFixture } from "../../../test-utils/service-action-capture.js";
import * as removalActions from "../../../db/managed-taskspace-removal-action.js";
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
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createTestDB } from "../../../test-utils/db.js";
import type { DB } from "../../../db/database.js";
import type { DB as CoreDB } from "../../../../../core/src/database.js";
import { addNamespace } from "../../../db/api/namespace.js";
import {
  addTaskspace,
  getTaskspace,
  updateTaskspaceName,
  updateTaskspace,
  deleteTaskspace,
} from "../../../db/api/taskspace.js";
import {
  cardTable,
  layerTable,
  partitionTable,
  localFileOperationTable,
} from "../../../db/schema.js";
import { _resetWorkspaceRootForTest } from "../../../db/internal/config.js";
import { captureApplicationRows } from "../../../test-utils/action-tables.js";
import { TASKSPACE_MARKER_FILE, taskspaceMarkerText } from "../../taskspace-marker.js";
import * as disk from "../taskspace-directory.js";
import {
  directoryEvidence,
  inspectTaskspaceDirectoryOperation,
  pendingTaskspaceDirectoryOperations,
} from "../taskspace-directory-operations.js";
import { createLocalClaimStartupCheck } from "../local-claim-startup.js";
import { recoverLocalClaim } from "./recover-claim.js";
import { recoverDirectoryOperation } from "./recover-directory.js";
import { journalTaskspaceDirectoryChange } from "./directory-operation.js";
import { removeTaskspace } from "./mutate.js";
import { readDirectoryTaskspace } from "./directory-state.js";
import { oneAtATime } from "./queue.js";

let db: DB;
let root: string;
let params: { namespaceId: string; taskspaceId: string };
let previousRoot: string | undefined;
let rejectCommit: "pending" | "confirmed" | undefined;
let removalProbe: ((tx: Tx) => Promise<void>) | undefined;
let capture: ReturnType<typeof bindCapturedServiceFixture>;
const path = join("tasks", "draft");
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "kozane-directory-journal-"));
  mkdirSync(join(root, ".kozane"));
  writeFileSync(
    join(root, ".kozane", "config.json"),
    JSON.stringify({ name: "Test", taskspace: { defaultDir: "tasks", namespaceDirs: false } }),
  );
  mkdirSync(join(root, path, "notes"), { recursive: true });
  writeFileSync(join(root, path, "notes", "a.md"), "Retained content");
  db = await createTestDB(join(root, "database.sqlite"));
  const namespaceId = await addNamespace({ db, name: "Namespace" });
  const taskspaceId = await addTaskspace({
    db,
    namespaceId,
    name: "draft",
    path,
    lastSeenAt: new Date(123000),
  });
  params = { namespaceId, taskspaceId };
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
  rejectCommit = undefined;
  removalProbe = undefined;
  db = createDatabaseAdapter(Object.create(base), {
    read: (operation) => withReadTx(base, (tx) => operation(tx as unknown as DatabaseHandle)),
    write: (operation) =>
      withTx(base, async (tx) => {
        const result = await operation(tx);
        if (
          rejectCommit &&
          (
            await tx.values(
              sql`SELECT 1 FROM local_file_operation WHERE state=${rejectCommit} LIMIT 1`,
            )
          ).length
        )
          throw Error("Commit refused");
        return result;
      }),
  });
  capture = bindCapturedServiceFixture(db);
  const original = removalActions.prepareManagedTaskspaceRemovalAction;
  vi.spyOn(removalActions, "prepareManagedTaskspaceRemovalAction").mockImplementation((options) =>
    original({
      ...options,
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
const record = () => getTaskspace({ db, taskspaceId: params.taskspaceId });
const rows = () => db.select().from(localFileOperationTable);
// The source alias and host adapter share their runtime handle in these filesystem tests.
const shared = () => captureApplicationRows(db as unknown as CoreDB);
it("refuses combined rename requests before recording intent or touching disk", async () => {
  const original = (await record())!,
    callback = vi.fn();
  await expect(
    journalTaskspaceDirectoryChange(
      {
        db,
        root,
        namespaceId: params.namespaceId,
        original,
        // @ts-expect-error Combined rename requests are no longer supported.
        request: { operation: "move", name: "final" },
        recheck: async () => {},
      },
      callback,
      () => undefined,
    ),
  ).rejects.toThrow("Unsupported taskspace directory operation");
  expect(callback).not.toHaveBeenCalled();
  expect(await rows()).toEqual([]);
  expect(await record()).toEqual(original);
  expect(readFileSync(join(root, path, "notes", "a.md"), "utf8")).toBe("Retained content");
});
async function confirmationProbe(
  operation: "layout" | "remove",
  statement: Parameters<DB["run"]>[0],
) {
  if (operation === "layout") await db.run(statement);
  else
    removalProbe = async (tx) => {
      await tx.run(statement);
    };
}
async function change(operation: "layout" | "remove") {
  if (operation === "remove") return removeTaskspace({ db }, params);
  return journalTaskspaceDirectoryChange(
    {
      db,
      root,
      namespaceId: params.namespaceId,
      original: (await readDirectoryTaskspace(db, params.taskspaceId))!,
      request: { operation: "layout", targetPath: "tasks/final" },
      recheck: async () => {},
    },
    () =>
      disk.moveTaskspaceDirectory({
        workspaceRoot: root,
        storedPath: path,
        taskspaceId: params.taskspaceId,
        nextStored: "tasks/final",
      }),
    (tx, next) => updateTaskspace({ db: tx, taskspaceId: params.taskspaceId, path: next }),
  );
}

it("owns the host database and routing before removal waits in the taskspace queue", async () => {
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = oneAtATime(params.taskspaceId, async () => {
    entered();
    await waiting;
  });
  await started;
  const locals = { db },
    routing = { ...params };
  const changing = removeTaskspace(locals, routing);
  locals.db = null as never;
  routing.namespaceId = "missing";
  routing.taskspaceId = "missing";
  try {
    release();
    await held;
    expect(await changing).toEqual({ ok: true, directory: "deleted" });
    expect(await rows()).toMatchObject([{ ...params, state: "confirmed" }]);
    expect(existsSync(join(root, path))).toBe(false);
  } finally {
    release();
    await held;
  }
});

it.each(["label", "timestamp", "path", "observation", "namespace"] as const)(
  "rolls back a move when confirmation changes final %s state",
  async (field) => {
    const statements = {
      label: "UPDATE taskspace SET name='Different'",
      timestamp: "UPDATE taskspace SET updated_at=updated_at+1",
      path: "UPDATE taskspace_local SET path='different'",
      observation: "UPDATE taskspace_local SET last_seen_at=NULL",
      namespace: "UPDATE taskspace SET namespace_id=NULL",
    };
    await db.run(
      sql.raw(`CREATE TRIGGER change_publication AFTER UPDATE ON local_file_operation
      WHEN NEW.state='confirmed' AND OLD.state='pending' BEGIN ${statements[field]}; END`),
    );
    const before = await shared();
    const original = await record();
    await expect(change("layout")).rejects.toMatchObject({ phase: "confirm" });
    expect(await shared()).toEqual(before);
    expect(await record()).toEqual(original);
    expect(await rows()).toMatchObject([{ state: "pending", error: null }]);
    expect(readFileSync(join(root, "tasks", "final", "notes", "a.md"), "utf8")).toBe(
      "Retained content",
    );
  },
);

it.each(["layout", "remove"] as const)(
  "recovers refused %s publication with an exact large observation without repeating disk work",
  async (operation) => {
    await db.run(sql`UPDATE taskspace_local SET last_seen_at=9007199254740993
    WHERE taskspace_id=${params.taskspaceId}`);
    const attachment = async () =>
      (
        await db.values(sql`SELECT path,path_kind,typeof(last_seen_at),hex(last_seen_at)
        FROM taskspace_local WHERE taskspace_id=${params.taskspaceId}`)
      ).map((row) => Array.from(row));
    const before = await shared();
    const originalAttachment = await attachment();
    await confirmationProbe(
      operation,
      sql`CREATE TRIGGER change_observation AFTER UPDATE ON local_file_operation
    WHEN NEW.state='confirmed' AND OLD.state='pending'
    BEGIN UPDATE taskspace_local SET last_seen_at=9007199254740995; END`,
    );
    const callback = vi.spyOn(
      disk,
      operation === "layout" ? "moveTaskspaceDirectory" : "removeTaskspaceDirectory",
    );
    await expect(change(operation)).rejects.toMatchObject(
      operation === "layout"
        ? { phase: "confirm" }
        : {
            status: 500,
            message: expect.stringContaining("needs recovery"),
          },
    );
    expect(await shared()).toEqual(before);
    expect(await attachment()).toEqual(originalAttachment);
    const [pending] = await rows();
    expect(pending).toMatchObject({ state: "pending", confirmedAt: null, error: null });
    expect(inspectTaskspaceDirectoryOperation(pending, root)).toBe(
      operation === "layout" ? "target-only" : "source-absent",
    );
    if (operation === "layout") await db.run(sql`DROP TRIGGER change_observation`);
    else removalProbe = undefined;
    expect((await recoverDirectoryOperation(db, root, pending.id, true)).status).toBe("confirmed");
    expect((await recoverDirectoryOperation(db, root, pending.id, true)).status).toBe(
      "already-confirmed",
    );
    expect(callback).toHaveBeenCalledOnce();
    const expectedAttachment = originalAttachment.map((row) => [...row]);
    if (operation === "layout") expectedAttachment[0][0] = "tasks/final";
    expect(await attachment()).toEqual(expectedAttachment);
    expect(await rows()).toMatchObject([{ state: "confirmed", error: null }]);
    if (operation === "remove") await capture.verify();
  },
);

it("rolls back removal if confirmation recreates the shared identity and card link", async () => {
  await confirmationProbe(
    "remove",
    sql.raw(`CREATE TRIGGER change_publication AFTER UPDATE ON local_file_operation
    WHEN NEW.state='confirmed' AND OLD.state='pending' BEGIN
      INSERT INTO taskspace(id,namespace_id,name,created_at,updated_at) VALUES('${params.taskspaceId}','${params.namespaceId}','Recreated',1,2);
      UPDATE card SET taskspace_id='${params.taskspaceId}';
    END`),
  );
  const before = await shared();
  const original = await record();
  await expect(change("remove")).rejects.toMatchObject({
    status: 500,
    message: expect.stringContaining("needs recovery"),
  });
  expect(await shared()).toEqual(before);
  expect(await record()).toEqual(original);
  expect((await db.select().from(cardTable))[0].taskspaceId).toBe(params.taskspaceId);
  expect(await rows()).toMatchObject([{ state: "pending", error: null }]);
  expect(existsSync(join(root, path))).toBe(false);
});

it.each(["layout", "remove"] as const)(
  "keeps newer disk state after %s publication is refused",
  async (operation) => {
    const before = await shared();
    const original = (await record())!;
    await expect(
      journalTaskspaceDirectoryChange(
        {
          db,
          namespaceId: params.namespaceId,
          root,
          original,
          request:
            operation === "layout"
              ? { operation: "layout", targetPath: "tasks/final" }
              : { operation: "remove" },
          recheck: async () => {},
        },
        () =>
          operation === "layout"
            ? disk.moveTaskspaceDirectory({
                workspaceRoot: root,
                storedPath: path,
                taskspaceId: params.taskspaceId,
                nextStored: "tasks/final",
              })
            : disk.removeTaskspaceDirectory({
                workspaceRoot: root,
                storedPath: path,
                taskspaceId: params.taskspaceId,
              }),
        async (tx, result) => {
          if (operation === "layout") {
            await updateTaskspace({
              db: tx,
              taskspaceId: params.taskspaceId,
              path: String(result),
            });
            writeFileSync(join(root, "tasks", "final", TASKSPACE_MARKER_FILE), "Newer marker");
          } else {
            await deleteTaskspace({ db: tx, taskspaceId: params.taskspaceId });
            mkdirSync(join(root, path));
            writeFileSync(join(root, path, "new.txt"), "Recreated directory");
          }
        },
      ),
    ).rejects.toMatchObject({ phase: "confirm" });
    expect(await shared()).toEqual(before);
    expect(await record()).toEqual(original);
    expect(await rows()).toMatchObject([{ state: "pending", error: null }]);
    expect(
      readFileSync(
        operation === "layout"
          ? join(root, "tasks", "final", TASKSPACE_MARKER_FILE)
          : join(root, path, "new.txt"),
        "utf8",
      ),
    ).toBe(operation === "layout" ? "Newer marker" : "Recreated directory");
  },
);

it("owns the directory request, snapshot dates and recheck before awaiting intent publication", async () => {
  const original = (await record())!;
  const input = {
    db,
    namespaceId: params.namespaceId,
    root,
    original,
    request: { operation: "layout" as const, targetPath: "tasks/final" },
    recheck: async () => {},
  };
  const changing = journalTaskspaceDirectoryChange(
    input,
    () =>
      disk.moveTaskspaceDirectory({
        workspaceRoot: root,
        storedPath: path,
        taskspaceId: params.taskspaceId,
        nextStored: "tasks/final",
      }),
    async (tx, target) => {
      await updateTaskspace({
        db: tx,
        taskspaceId: params.taskspaceId,
        path: target,
      });
    },
  );
  input.request.targetPath = "tasks/changed";
  input.original.name = "changed";
  input.original.updatedAt.setTime(1000);
  input.recheck = async () => {
    throw Error("Changed callback");
  };
  await changing;
  expect(await record()).toMatchObject({ name: "draft", path: join("tasks", "final") });
  expect((await rows())[0].state).toBe("confirmed");
});

it("does not expose mutable marker identity to the filesystem callback", async () => {
  const original = (await record())!;
  const before = await shared();
  await expect(
    journalTaskspaceDirectoryChange(
      {
        db,
        namespaceId: params.namespaceId,
        root,
        original,
        request: { operation: "remove" },
        recheck: async () => {},
      },
      (identity) => {
        Object.assign(identity, { markerHash: "changed" });
      },
      () => undefined,
    ),
  ).rejects.toMatchObject({ phase: "change", cause: expect.any(TypeError) });
  expect(await shared()).toEqual(before);
  expect(await record()).toEqual(original);
  expect((await rows())[0]).toMatchObject({ state: "pending", error: expect.any(String) });
  expect(readFileSync(join(root, path, "notes", "a.md"), "utf8")).toBe("Retained content");
});

it.each(["layout", "remove"] as const)(
  "rolls back %s publication if a trigger rewrites its receipt",
  async (operation) => {
    await confirmationProbe(
      operation,
      sql`CREATE TRIGGER change_confirmation AFTER UPDATE ON local_file_operation
    WHEN NEW.state='confirmed' AND OLD.state='pending'
    BEGIN UPDATE local_file_operation SET created_at=created_at+1 WHERE id=NEW.id; END`,
    );
    const before = await shared();
    const original = await record();
    const callback = vi.spyOn(
      disk,
      operation === "layout" ? "moveTaskspaceDirectory" : "removeTaskspaceDirectory",
    );
    await expect(change(operation)).rejects.toMatchObject(
      operation === "layout"
        ? { phase: "confirm" }
        : {
            status: 500,
            message: expect.stringContaining("needs recovery"),
          },
    );
    expect(callback).toHaveBeenCalledTimes(1);
    expect(await shared()).toEqual(before);
    expect(await record()).toEqual(original);
    expect(await rows()).toMatchObject([{ state: "pending", confirmedAt: null, error: null }]);
    expect(inspectTaskspaceDirectoryOperation((await rows())[0], root)).toBe(
      operation === "layout" ? "target-only" : "source-absent",
    );
  },
);

it("refuses unrepresentable shared timestamps before recording intent or touching disk", async () => {
  await db.run(sql`UPDATE taskspace SET created_at=8640000000001 WHERE id=${params.taskspaceId}`);
  const callback = vi.spyOn(disk, "removeTaskspaceDirectory");
  await expect(change("remove")).rejects.toMatchObject({ status: 409 });
  expect(await rows()).toEqual([]);
  expect(callback).not.toHaveBeenCalled();
  expect(readFileSync(join(root, path, "notes", "a.md"), "utf8")).toBe("Retained content");
});

it.each(["layout", "remove"] as const)(
  "commits %s shared changes, attachment and confirmation together",
  async (operation) => {
    const original = (await record())!;
    await change(operation);
    if (operation === "remove") await capture.verify();
    const [row] = await rows();
    expect(row).toMatchObject({
      kind: "taskspace.directory",
      version: 1,
      ...params,
      path,
      state: "confirmed",
      error: null,
    });
    expect(row.confirmedAt).toBeInstanceOf(Date);
    expect(inspectTaskspaceDirectoryOperation(row, root)).toBe(
      operation === "layout" ? "target-only" : "source-absent",
    );
    if (operation === "layout") {
      expect(await record()).toMatchObject({
        name: "draft",
        path: join("tasks", "final"),
        createdAt: original.createdAt,
        lastSeenAt: original.lastSeenAt,
      });
      expect(readFileSync(join(root, "tasks", "final", "notes", "a.md"), "utf8")).toBe(
        "Retained content",
      );
    } else {
      expect(await record()).toBeUndefined();
      expect((await db.select().from(cardTable))[0].taskspaceId).toBeNull();
      expect(existsSync(join(root, path))).toBe(false);
    }
  },
);

it("commits intent before invoking the directory callback", async () => {
  const original = disk.moveTaskspaceDirectory;
  vi.spyOn(disk, "moveTaskspaceDirectory").mockImplementation((input) => {
    const reader = new DatabaseSync(join(root, "database.sqlite"), { readOnly: true });
    try {
      expect(reader.prepare("SELECT state,kind FROM local_file_operation").get()).toMatchObject({
        state: "pending",
        kind: "taskspace.directory",
      });
      expect(reader.prepare("SELECT name FROM taskspace").get()).toMatchObject({ name: "draft" });
    } finally {
      reader.close();
    }
    return original(input);
  });
  await change("layout");
});

it.each([
  ["layout", false],
  ["remove", false],
  ["layout", true],
  ["remove", true],
] as const)("leaves disk untouched when %s intent fails (commit=%s)", async (operation, commit) => {
  if (commit) rejectCommit = "pending";
  else
    await db.run(
      sql`CREATE TRIGGER reject_intent BEFORE INSERT ON local_file_operation BEGIN SELECT RAISE(ABORT,'intent refused'); END`,
    );
  const before = await shared();
  const callback = vi.spyOn(
    disk,
    operation === "layout" ? "moveTaskspaceDirectory" : "removeTaskspaceDirectory",
  );
  await expect(change(operation)).rejects.toThrow();
  expect(callback).not.toHaveBeenCalled();
  expect(await rows()).toEqual([]);
  expect(await shared()).toEqual(before);
  expect(readFileSync(join(root, path, "notes", "a.md"), "utf8")).toBe("Retained content");
});

it.each([
  ["layout", false],
  ["remove", false],
  ["layout", true],
  ["remove", true],
] as const)(
  "retains %s after confirmation failure and rolls back all shared changes (commit=%s)",
  async (operation, commit) => {
    if (commit) rejectCommit = "confirmed";
    else
      await confirmationProbe(
        operation,
        sql`CREATE TRIGGER reject_confirmation BEFORE UPDATE ON local_file_operation BEGIN SELECT RAISE(ABORT,'confirmation refused'); END`,
      );
    const before = await shared();
    const attachment = await record();
    const callback = vi.spyOn(
      disk,
      operation === "layout" ? "moveTaskspaceDirectory" : "removeTaskspaceDirectory",
    );
    await expect(change(operation)).rejects.toMatchObject(
      operation === "layout"
        ? { phase: "confirm" }
        : {
            status: 500,
            message: expect.stringContaining("needs recovery"),
          },
    );
    const pending = await rows();
    expect(pending[0]).toMatchObject({ state: "pending", confirmedAt: null });
    expect(await shared()).toEqual(before);
    expect(await record()).toEqual(attachment);
    for (let i = 0; i < 2; i++)
      expect((await pendingTaskspaceDirectoryOperations(db, root)).named[0].observation).toBe(
        operation === "layout" ? "target-only" : "source-absent",
      );
    const warn = vi.fn();
    await createLocalClaimStartupCheck(warn)(db, root);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toContain("pending taskspace directory operation");
    expect(warn.mock.calls[0][0]).toContain("kozane taskspace recover <operationId>");
    expect(callback).toHaveBeenCalledOnce();
    expect(await rows()).toEqual(pending);
    await expect(recoverLocalClaim(db, root, pending[0].id, true)).rejects.toThrow(
      "not a directory claim",
    );
  },
);

it("keeps partial deletion evidence and the marker without retrying deletion", async () => {
  const before = await shared();
  const callback = vi.spyOn(disk, "removeTaskspaceDirectory").mockImplementation(() => {
    rmSync(join(root, path, "notes", "a.md"));
    throw new Error("Partial deletion");
  });
  await expect(change("remove")).rejects.toMatchObject({ status: 500 });
  const [row] = await rows();
  expect(row).toMatchObject({
    state: "pending",
    error: expect.stringContaining("Partial deletion"),
  });
  expect(inspectTaskspaceDirectoryOperation(row, root)).toBe("source-present");
  expect(existsSync(join(root, path, TASKSPACE_MARKER_FILE))).toBe(true);
  expect(await shared()).toEqual(before);
  expect(callback).toHaveBeenCalledOnce();
});

it.each(["marker", "inode", "shared-record"] as const)(
  "refuses a changed %s before invoking directory work",
  async (changed) => {
    const original = (await record())!;
    const callback = vi.fn();
    await expect(
      journalTaskspaceDirectoryChange(
        {
          db,
          namespaceId: params.namespaceId,
          root,
          original,
          request: { operation: "remove" },
          recheck: async () => {
            if (changed === "marker")
              writeFileSync(
                join(root, path, TASKSPACE_MARKER_FILE),
                taskspaceMarkerText(params.taskspaceId, params.namespaceId, true) + " ",
              );
            if (changed === "inode") {
              renameSync(join(root, path), join(root, "kept"));
              mkdirSync(join(root, path));
              writeFileSync(
                join(root, path, TASKSPACE_MARKER_FILE),
                taskspaceMarkerText(params.taskspaceId, params.namespaceId, true),
              );
            }
            if (changed === "shared-record")
              await updateTaskspaceName({
                db,
                taskspaceId: params.taskspaceId,
                name: "Later label",
              });
          },
        },
        callback,
        () => undefined,
      ),
    ).rejects.toMatchObject({ phase: "change" });
    expect(callback).not.toHaveBeenCalled();
    expect((await rows())[0].state).toBe("abandoned");
  },
);

it("preserves a concurrent shared edit made after the disk move", async () => {
  const original = (await record())!;
  await expect(
    journalTaskspaceDirectoryChange(
      {
        db,
        namespaceId: params.namespaceId,
        root,
        original,
        request: { operation: "layout", targetPath: "tasks/final" },
        recheck: async () => undefined,
      },
      async () => {
        const target = disk.moveTaskspaceDirectory({
          workspaceRoot: root,
          storedPath: path,
          taskspaceId: params.taskspaceId,
          nextStored: "tasks/final",
        });
        await updateTaskspaceName({ db, taskspaceId: params.taskspaceId, name: "Later label" });
        return target;
      },
      () => {
        throw new Error("Must not overwrite later edit");
      },
    ),
  ).rejects.toMatchObject({ phase: "confirm" });
  expect(await record()).toMatchObject({ name: "Later label", path });
  expect(inspectTaskspaceDirectoryOperation((await rows())[0], root)).toBe("target-only");
});

it("refuses traversal, symlinks, a replaced directory and a different marker during inspection", async () => {
  const evidence = directoryEvidence(root, path, params.taskspaceId);
  expect(evidence.state).toBe("owned");
  await change("layout");
  const [row] = await rows();
  const intent = JSON.parse(row.intent);
  expect(
    inspectTaskspaceDirectoryOperation(
      {
        ...row,
        path: "../outside",
        intent: JSON.stringify({ ...intent, targetPath: join("..", "final") }),
      },
      root,
    ),
  ).toBe("invalid-intent");
  expect(
    inspectTaskspaceDirectoryOperation(
      { ...row, intent: JSON.stringify({ ...intent, targetPath: "../outside" }) },
      root,
    ),
  ).toBe("invalid-intent");
  writeFileSync(join(root, "tasks", "final", TASKSPACE_MARKER_FILE), "{}");
  expect(inspectTaskspaceDirectoryOperation(row, root)).toBe("foreign-marker");
  rmSync(join(root, "tasks", "final"), { recursive: true });
  symlinkSync(join(root, "unrelated"), join(root, "tasks", "final"));
  expect(inspectTaskspaceDirectoryOperation(row, root)).toBe("unsafe-path");
});
