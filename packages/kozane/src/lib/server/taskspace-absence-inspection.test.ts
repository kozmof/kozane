import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { TASKSPACE_MARKER_FILE, taskspaceMarkerText } from "../taskspace-marker.js";
import type { LocalFileOperationEvidence } from "../local-file-operation-evidence.js";
import {
  directoryEvidence,
  inspectTaskspaceDirectoryOperation,
} from "./taskspace-directory-operations.js";
import { inspectTaskspaceFileOperation } from "./taskspace-file-operations.js";

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs") & { default: typeof import("node:fs") }>();
  const overrides = { lstatSync: vi.fn(actual.lstatSync) };
  return { ...actual, ...overrides, default: { ...actual.default, ...overrides } };
});
const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
let root: string;
beforeEach(() => {
  vi.clearAllMocks();
  root = actual.mkdtempSync(join(tmpdir(), "kozane-absence-inspection-"));
  actual.mkdirSync(join(root, "parent", "destination"), { recursive: true });
  actual.writeFileSync(
    join(root, "parent", "destination", TASKSPACE_MARKER_FILE),
    taskspaceMarkerText("task", "namespace", true),
  );
  actual.writeFileSync(join(root, "parent", "renamed"), "Moved file");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(fs.lstatSync).mockImplementation(actual.lstatSync);
  actual.rmSync(root, { recursive: true, force: true });
});
const kinds = ["file removal", "file rename", "directory removal", "layout"] as const;
for (const kind of kinds) {
  it.each([
    "parent replacement",
    "missing parent appears",
    "missing entry appears",
    "parent symlink",
    "unrelated sibling",
  ])(`${kind} verifies absence after %s`, (change) => {
    const original = directoryEvidence(root, "parent/destination", "task");
    if (original.state !== "owned") throw Error("Missing fixture identity");
    const file = kind.startsWith("file");
    const intent = file
      ? kind === "file removal"
        ? { operation: "remove-entry", requestedPath: "source" }
        : {
            operation: "rename-entry",
            requestedPath: "source",
            name: "renamed",
            targetPath: "parent/renamed",
          }
      : {
          operation: kind === "layout" ? "layout" : "remove",
          before: {},
          directory: original.identity,
          ...(kind === "layout"
            ? { targetPath: "parent/destination", paths: ["parent/source", "parent/destination"] }
            : {}),
        };
    const operation: LocalFileOperationEvidence = {
      kind: file ? "taskspace.file" : "taskspace.directory",
      version: 1,
      taskspaceId: "task",
      namespaceId: "namespace",
      path: "parent/source",
      pathKind: "workspace_relative",
      intent: JSON.stringify(intent),
    };
    if (change === "missing parent appears")
      actual.renameSync(join(root, "parent"), join(root, "earlier-parent"));
    const missing = join(root, change === "missing parent appears" ? "parent" : "parent/source");
    let changed = false;
    vi.mocked(fs.lstatSync).mockImplementation((...args) => {
      try {
        return Reflect.apply(actual.lstatSync, actual, args);
      } catch (error) {
        if (args[0] === missing && !changed) {
          changed = true;
          if (change === "unrelated sibling")
            actual.writeFileSync(join(root, "parent", "unrelated"), "Other work");
          else {
            if (change === "parent replacement" || change === "parent symlink")
              actual.renameSync(join(root, "parent"), join(root, "earlier-parent"));
            if (change === "parent symlink")
              actual.symlinkSync("earlier-parent", join(root, "parent"));
            else if (change !== "missing entry appears") {
              actual.mkdirSync(join(root, "parent"));
              for (const name of ["destination", "renamed"])
                actual.renameSync(join(root, "earlier-parent", name), join(root, "parent", name));
            }
            actual.mkdirSync(join(root, "parent", "source"));
            actual.writeFileSync(
              join(root, "parent", "source", "notes.txt"),
              "Newer independent work",
            );
          }
        }
        throw error;
      }
    });
    const observation = file
      ? inspectTaskspaceFileOperation(operation, root)
      : inspectTaskspaceDirectoryOperation(operation, root);
    const completed =
      kind === "file removal"
        ? "entry-absent"
        : kind === "directory removal"
          ? "source-absent"
          : "target-only";
    expect(observation).toBe(change === "unrelated sibling" ? completed : "unsafe-path");
    expect(changed).toBe(true);
    if (change !== "unrelated sibling")
      expect(actual.readFileSync(join(root, "parent", "source", "notes.txt"), "utf8")).toBe(
        "Newer independent work",
      );
  });
}

it("refuses the removed combined rename and directory move intent before filesystem inspection", () => {
  const directory = directoryEvidence(root, "parent/destination", "task");
  if (directory.state !== "owned") throw Error("Missing fixture identity");
  vi.mocked(fs.lstatSync).mockClear();
  expect(
    inspectTaskspaceDirectoryOperation(
      {
        kind: "taskspace.directory",
        version: 1,
        taskspaceId: "task",
        namespaceId: "namespace",
        path: "parent/source",
        pathKind: "workspace_relative",
        intent: JSON.stringify({
          operation: "move",
          before: {},
          directory: directory.identity,
          name: "destination",
          targetPath: "parent/destination",
        }),
      },
      root,
    ),
  ).toBe("invalid-intent");
  expect(fs.lstatSync).not.toHaveBeenCalled();
});
