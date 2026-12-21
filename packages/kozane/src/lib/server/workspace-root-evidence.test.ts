import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { withReadTx } from "../../db/database.js";
import { createTestDB } from "../../test-utils/db.js";
import { bindCapturedServiceFixture } from "../../test-utils/service-action-capture.js";
import { addNamespace } from "../../db/api/namespace.js";
import { addTaskspace } from "../../db/api/taskspace.js";
import {
  cardTable,
  layerTable,
  partitionTable,
  localFileOperationTable,
  taskspaceTable,
  taskspaceLocalTable,
} from "../../db/schema.js";
import { TASKSPACE_MARKER_FILE, taskspaceMarkerText } from "../taskspace-marker.js";
import * as directoryObservers from "./taskspace-directory-operations.js";
import { readDirectorySnapshot } from "./taskspace-service/directory-state.js";
import { recoverDirectoryOperation } from "./taskspace-service/recover-directory.js";
import * as disk from "./taskspace-directory.js";

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs") & { default: typeof import("node:fs") }>();
  const overrides = {
    openSync: vi.fn(actual.openSync),
    readSync: vi.fn(actual.readSync),
    lstatSync: vi.fn(actual.lstatSync),
  };
  return { ...actual, ...overrides, default: { ...actual.default, ...overrides } };
});
const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
let root: string, workspace: string, alternate: string, alias: string;
const path = "tasks/draft";
beforeEach(() => {
  vi.clearAllMocks();
  root = actual.mkdtempSync(join(tmpdir(), "kozane-root-evidence-"));
  workspace = join(root, "holder", "workspace");
  alternate = join(root, "alternate");
  alias = join(root, "entry");
  for (const base of [workspace, alternate]) {
    actual.mkdirSync(join(base, path), { recursive: true });
    actual.writeFileSync(
      join(base, path, TASKSPACE_MARKER_FILE),
      taskspaceMarkerText("task", "namespace", true),
    );
    actual.writeFileSync(
      join(base, path, "notes.txt"),
      base === alternate ? "Newer workspace" : "Original workspace",
    );
  }
  actual.symlinkSync(workspace, alias);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(fs.openSync).mockImplementation(actual.openSync);
  vi.mocked(fs.readSync).mockImplementation(actual.readSync);
  vi.mocked(fs.lstatSync).mockImplementation(actual.lstatSync);
  actual.rmSync(root, { recursive: true, force: true });
});
function retarget(change: string) {
  if (change === "parent replacement" || change === "entry appeared") {
    if (change === "parent replacement")
      actual.renameSync(dirname(join(workspace, path)), join(root, "earlier-parent"));
    actual.mkdirSync(join(workspace, path), { recursive: true });
    actual.writeFileSync(
      join(workspace, path, TASKSPACE_MARKER_FILE),
      actual.readFileSync(join(alternate, path, TASKSPACE_MARKER_FILE)),
    );
    actual.writeFileSync(join(workspace, path, "notes.txt"), "Newer workspace");
    return;
  }
  if (change === "replacement") {
    actual.renameSync(workspace, join(root, "earlier-workspace"));
    actual.mkdirSync(join(workspace, path), { recursive: true });
    actual.writeFileSync(
      join(workspace, path, TASKSPACE_MARKER_FILE),
      actual.readFileSync(join(alternate, path, TASKSPACE_MARKER_FILE)),
    );
    actual.writeFileSync(join(workspace, path, "notes.txt"), "Newer workspace");
    return;
  }
  actual.unlinkSync(alias);
  if (change === "retarget") actual.symlinkSync(alternate, alias);
  if (change === "loop") actual.symlinkSync(alias, alias);
  if (change === "same target") actual.symlinkSync(workspace, alias);
  if (change === "file") {
    const file = join(root, "not-a-directory");
    actual.writeFileSync(file, "Unrelated bytes");
    actual.symlinkSync(file, alias);
  }
}
function duringMarkerRead(mutate: () => void) {
  let descriptor = -1,
    changed = false;
  vi.mocked(fs.openSync).mockImplementation((path, flags, mode) => {
    const fd = actual.openSync(path, flags, mode);
    descriptor = fd;
    return fd;
  });
  vi.mocked(fs.readSync).mockImplementation((...args) => {
    const count = Reflect.apply(actual.readSync, actual, args) as number;
    if (args[0] === descriptor && count === 0 && !changed) {
      changed = true;
      mutate();
    }
    return count;
  });
  return () => {
    expect(changed).toBe(true);
    expect(() => actual.fstatSync(descriptor)).toThrow();
  };
}
it.each(["retarget", "missing", "loop", "file", "ancestor"])(
  "refuses a changed workspace root after marker reading (%s)",
  (change) => {
    const checked = duringMarkerRead(() => {
      if (change === "ancestor") {
        actual.renameSync(join(root, "holder"), join(root, "earlier-holder"));
        actual.symlinkSync("earlier-holder", join(root, "holder"));
      } else retarget(change);
    });
    expect(
      directoryObservers.directoryEvidence(change === "ancestor" ? workspace : alias, path, "task")
        .state,
    ).toBe("unsafe-path");
    checked();
  },
);
it.each(["retarget", "missing", "loop", "file", "replacement"])(
  "refuses stale absence after root %s without opening a marker",
  (change) => {
    actual.rmSync(join(workspace, path), { recursive: true });
    let changed = false;
    vi.mocked(fs.lstatSync).mockImplementation((...args) => {
      try {
        return Reflect.apply(actual.lstatSync, actual, args);
      } catch (error) {
        if (args[0] === join(workspace, path) && !changed) {
          changed = true;
          retarget(change);
        }
        throw error;
      }
    });
    expect(directoryObservers.directoryEvidence(alias, path, "task").state).toBe("unsafe-path");
    expect(changed).toBe(true);
    expect(fs.openSync).not.toHaveBeenCalled();
  },
);
it("accepts an unchanged symlinked workspace root", () => {
  expect(directoryObservers.directoryEvidence(alias, path, "task").state).toBe("owned");
});
it("accepts a rewritten alias to the same physical workspace", () => {
  const checked = duringMarkerRead(() => retarget("same target"));
  expect(directoryObservers.directoryEvidence(alias, path, "task").state).toBe("owned");
  checked();
});
it.each(
  ([1, 2] as const).flatMap((at) =>
    (["retarget", "replacement", "parent replacement", "entry appeared"] as const).map(
      (change) => [change, at] as const,
    ),
  ),
)("rolls back removal confirmation after root %s at observation %s", async (change, at) => {
  const db = await createTestDB();
  const namespaceId = await addNamespace({ db, name: "Namespace" });
  const taskspaceId = await addTaskspace({ db, namespaceId, name: "Draft", path });
  const before = await withReadTx(db, (tx) => readDirectorySnapshot(tx, taskspaceId));
  if (!before) throw Error("Missing fixture snapshot");
  actual.writeFileSync(
    join(workspace, path, TASKSPACE_MARKER_FILE),
    taskspaceMarkerText(taskspaceId, namespaceId, true),
  );
  const identity = directoryObservers.directoryEvidence(workspace, path, taskspaceId);
  if (identity.state !== "owned") throw Error("Missing fixture directory");
  await db.insert(partitionTable).values({ id: "p", namespaceId, name: "Inbox", isDefault: true });
  await db.insert(layerTable).values({ id: "l", namespaceId, name: "Base", isDefault: true });
  await db
    .insert(cardTable)
    .values({ id: "card", partitionId: "p", layerId: "l", taskspaceId, content: "Linked" });
  await db.insert(localFileOperationTable).values({
    id: "pending",
    kind: "taskspace.directory",
    version: 1,
    taskspaceId,
    namespaceId,
    path,
    pathKind: "workspace_relative",
    state: "pending",
    createdAt: new Date(123000),
    intent: JSON.stringify({ operation: "remove", before, directory: identity.identity }),
  });
  const history = bindCapturedServiceFixture(db);
  await history.initialize();
  actual.rmSync(join(workspace, path), { recursive: true });
  actual.writeFileSync(
    join(alternate, path, TASKSPACE_MARKER_FILE),
    taskspaceMarkerText(taskspaceId, namespaceId, true),
  );
  const state = async () => ({
    operations: await db.select().from(localFileOperationTable),
    shared: await db.select().from(taskspaceTable),
    local: await db.select().from(taskspaceLocalTable),
    cards: await db.select().from(cardTable),
  });
  const prior = await state(),
    remove = vi.spyOn(disk, "removeTaskspaceDirectory"),
    move = vi.spyOn(disk, "moveTaskspaceDirectory");
  let observations = 0,
    observing = false,
    changed = false;
  const inspect = directoryObservers.inspectTaskspaceDirectoryOperation;
  vi.spyOn(directoryObservers, "inspectTaskspaceDirectoryOperation").mockImplementation(
    (...args) => {
      observing = ++observations === at;
      try {
        return inspect(...args);
      } finally {
        observing = false;
      }
    },
  );
  vi.mocked(fs.lstatSync).mockImplementation((...args) => {
    try {
      return Reflect.apply(actual.lstatSync, actual, args);
    } catch (error) {
      if (args[0] === join(workspace, path) && observing && !changed) {
        changed = true;
        retarget(change);
      }
      throw error;
    }
  });
  await expect(recoverDirectoryOperation(db, alias, "pending", true)).rejects.toThrow(
    "unsafe-path",
  );
  expect(observations).toBe(at);
  expect(changed).toBe(true);
  expect(await state()).toEqual(prior);
  expect(actual.readFileSync(join(alternate, path, "notes.txt"), "utf8")).toBe("Newer workspace");
  if (change === "replacement") {
    actual.renameSync(workspace, join(root, "retained-newer-workspace"));
    actual.renameSync(join(root, "earlier-workspace"), workspace);
  } else if (change === "parent replacement" || change === "entry appeared") {
    actual.renameSync(join(workspace, path), join(root, "retained-newer-entry"));
  } else {
    actual.unlinkSync(alias);
    actual.symlinkSync(workspace, alias);
  }
  expect((await recoverDirectoryOperation(db, alias, "pending", true)).status).toBe("confirmed");
  expect((await db.select().from(cardTable))[0].taskspaceId).toBeNull();
  expect(await db.select().from(taskspaceTable)).toEqual([]);
  await history.verify();
  if (change === "replacement")
    expect(
      actual.readFileSync(join(root, "retained-newer-workspace", path, "notes.txt"), "utf8"),
    ).toBe("Newer workspace");
  if (change === "parent replacement" || change === "entry appeared")
    expect(actual.readFileSync(join(root, "retained-newer-entry", "notes.txt"), "utf8")).toBe(
      "Newer workspace",
    );
  expect(remove).not.toHaveBeenCalled();
  expect(move).not.toHaveBeenCalled();
});
