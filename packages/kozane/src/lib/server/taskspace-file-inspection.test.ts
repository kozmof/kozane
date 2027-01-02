import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestDB } from "../../test-utils/db.js";
import { addNamespace } from "../../db/api/namespace.js";
import { addTaskspace } from "../../db/api/taskspace.js";
import { localFileOperationTable, taskspaceLocalTable } from "../../db/schema.js";
import type { LocalFileOperationEvidence } from "../local-file-operation-evidence.js";
import { contentHash } from "./local-file-operations.js";
import { inspectTaskspaceFileOperation } from "./taskspace-file-operations.js";
import { recoverFileOperation } from "./taskspace-service/recover-file.js";

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs") & { default: typeof import("node:fs") }>();
  const overrides = { openSync: vi.fn(actual.openSync), readSync: vi.fn(actual.readSync) };
  return { ...actual, ...overrides, default: { ...actual.default, ...overrides } };
});
const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
let root: string;
const expected = "Expected file bytes";
const target = () => join(root, "files", "note.txt");
const operation = (): LocalFileOperationEvidence => ({
  kind: "taskspace.file",
  version: 1,
  taskspaceId: "task",
  namespaceId: "namespace",
  path: "files/note.txt",
  pathKind: "workspace_relative",
  intent: JSON.stringify({
    operation: "save-file",
    requestedPath: "note.txt",
    contentHash: contentHash(expected),
    signature: null,
  }),
});
beforeEach(() => {
  vi.clearAllMocks();
  root = actual.mkdtempSync(join(tmpdir(), "kozane-file-inspection-"));
  actual.mkdirSync(join(root, "files"));
  actual.writeFileSync(target(), expected);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(fs.openSync).mockImplementation(actual.openSync);
  vi.mocked(fs.readSync).mockImplementation(actual.readSync);
  actual.rmSync(root, { recursive: true, force: true });
});

function duringRead(mutate: () => void, at = 1) {
  let descriptor = -1;
  let reads = 0;
  vi.mocked(fs.openSync).mockImplementation((path, flags, mode) => {
    const fd = actual.openSync(path, flags, mode);
    if (path === target()) descriptor = fd;
    return fd;
  });
  vi.mocked(fs.readSync).mockImplementation((...args) => {
    const count = Reflect.apply(actual.readSync, actual, args) as number;
    if (args[0] === descriptor && count === 0 && ++reads === at) mutate();
    return count;
  });
  return () => ({ descriptor, reads });
}

it.each([
  ["replacement", "different-content"],
  ["matching replacement", "different-content"],
  ["in-place edit", "different-content"],
  ["growth", "different-content"],
  ["removal", "different-content"],
  ["symlink", "unsafe-path"],
  ["parent replacement", "different-content"],
  ["parent symlink", "unsafe-path"],
] as const)("refuses stale matching bytes after %s during the read", (change, observation) => {
  const state = duringRead(() => {
    if (change === "in-place edit") actual.writeFileSync(target(), "Different contents!");
    else if (change === "growth") actual.appendFileSync(target(), "newer bytes");
    else if (change.startsWith("parent")) {
      actual.renameSync(join(root, "files"), join(root, "earlier"));
      if (change === "parent symlink") actual.symlinkSync("earlier", join(root, "files"));
      else {
        actual.mkdirSync(join(root, "files"));
        actual.writeFileSync(target(), expected);
      }
    } else {
      actual.renameSync(target(), join(root, "earlier.txt"));
      if (change === "symlink") actual.symlinkSync("../earlier.txt", target());
      else if (change !== "removal")
        actual.writeFileSync(
          target(),
          change === "matching replacement" ? expected : "Newer bytes",
        );
    }
  });
  expect(inspectTaskspaceFileOperation(operation(), root)).toBe(observation);
  expect(state().reads).toBe(1);
  expect(() => actual.fstatSync(state().descriptor)).toThrow();
});

it("refuses replacement between the initial path check and opening the file", () => {
  vi.mocked(fs.openSync).mockImplementation((path, flags, mode) => {
    if (path === target()) {
      actual.renameSync(target(), join(root, "earlier.txt"));
      actual.writeFileSync(target(), expected);
    }
    return actual.openSync(path, flags, mode);
  });
  expect(inspectTaskspaceFileOperation(operation(), root)).toBe("different-content");
  expect(fs.readSync).not.toHaveBeenCalled();
});

it.each(["", "日本語 🪁\n".repeat(20000)])("accepts unchanged bounded files (%#)", (contents) => {
  actual.writeFileSync(target(), contents);
  const evidence = operation();
  evidence.intent = JSON.stringify({
    operation: "save-file",
    requestedPath: "note.txt",
    contentHash: contentHash(contents),
    signature: null,
  });
  expect(inspectTaskspaceFileOperation(evidence, root)).toBe("matching-content");
});

it.each([1, 2])(
  "refuses stale recovery evidence at read %s and keeps a fresh retry explicit",
  async (at) => {
    const db = await createTestDB();
    const namespaceId = await addNamespace({ db, name: "Namespace" });
    const taskspaceId = await addTaskspace({ db, namespaceId, name: "Files", path: "files" });
    await db.insert(localFileOperationTable).values({
      ...operation(),
      id: "pending",
      namespaceId,
      taskspaceId,
      state: "pending",
      createdAt: new Date(123000),
    });
    const before = await db.select().from(localFileOperationTable);
    const attachment = await db.select().from(taskspaceLocalTable);
    const state = duringRead(() => actual.writeFileSync(target(), "Newer file contents"), at);
    await expect(recoverFileOperation(db, root, "pending", true)).rejects.toThrow(
      "different-content",
    );
    expect(state().reads).toBe(at);
    expect(await db.select().from(localFileOperationTable)).toEqual(before);
    expect(await db.select().from(taskspaceLocalTable)).toEqual(attachment);
    expect(actual.readFileSync(target(), "utf8")).toBe("Newer file contents");
    actual.writeFileSync(target(), expected);
    expect((await recoverFileOperation(db, root, "pending", true)).status).toBe("confirmed");
    expect(actual.readFileSync(target(), "utf8")).toBe(expected);
  },
);
