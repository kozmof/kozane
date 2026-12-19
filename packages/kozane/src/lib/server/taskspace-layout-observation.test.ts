import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LocalFileOperationEvidence } from "../local-file-operation-evidence.js";
import { TASKSPACE_MARKER_FILE, taskspaceMarkerText } from "../taskspace-marker.js";
import {
  directoryEvidence,
  inspectTaskspaceDirectoryOperation,
} from "./taskspace-directory-operations.js";
import { taskspaceLayoutPaths } from "./taskspace-layout-paths.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kozane-layout-observation-"));
  mkdirSync(join(root, "source"));
  writeFileSync(
    join(root, "source", TASKSPACE_MARKER_FILE),
    taskspaceMarkerText("task", "namespace", true),
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
function fixture(nested: boolean, position: "source" | "intermediate" | "target" = "target") {
  const destination = nested ? "source/child" : "destination";
  const paths = taskspaceLayoutPaths(root, "source", destination, "task");
  const original = directoryEvidence(root, "source", "task");
  if (original.state !== "owned") throw Error("Missing fixture directory");
  const operation: LocalFileOperationEvidence = {
    kind: "taskspace.directory",
    version: 1,
    taskspaceId: "task",
    namespaceId: "namespace",
    path: "source",
    pathKind: "workspace_relative",
    intent: JSON.stringify({
      operation: "layout",
      before: {},
      directory: original.identity,
      targetPath: destination,
      paths,
    }),
  };
  if (position !== "source") {
    const intermediate = paths.length === 3 ? paths[1] : "holding";
    renameSync(join(root, "source"), join(root, intermediate));
    if (position === "target") {
      if (nested) mkdirSync(join(root, "source"));
      renameSync(join(root, intermediate), join(root, destination));
    }
  }
  return { operation, paths };
}
it.each([false, true])("reports an exclusive completed layout (nested=%s)", (nested) => {
  expect(inspectTaskspaceDirectoryOperation(fixture(nested).operation, root)).toBe("target-only");
});
it.each(["source", "intermediate"] as const)(
  "reports an exclusive nested %s location",
  (position) => {
    expect(inspectTaskspaceDirectoryOperation(fixture(true, position).operation, root)).toBe(
      position === "source" ? "source-only" : "intermediate-only",
    );
  },
);
it.each([
  [false, "source", "unmarked"],
  [false, "source", "different-directory"],
  [false, "source", "foreign-marker"],
  [true, "source", "different-directory"],
  [true, "source", "foreign-marker"],
  [true, "intermediate", "unmarked"],
  [true, "intermediate", "different-directory"],
  [true, "intermediate", "foreign-marker"],
] as const)(
  "refuses another recorded layout entry (nested=%s, path=%s, kind=%s)",
  (nested, location, kind) => {
    const f = fixture(nested);
    const conflict = join(root, location === "source" ? "source" : f.paths[1]);
    mkdirSync(conflict, { recursive: true });
    if (kind !== "unmarked")
      writeFileSync(
        join(conflict, TASKSPACE_MARKER_FILE),
        taskspaceMarkerText(
          kind === "different-directory" ? "task" : "other-task",
          "namespace",
          true,
        ),
      );
    expect(inspectTaskspaceDirectoryOperation(f.operation, root)).toBe(
      kind === "different-directory" ? "different-directory" : "foreign-marker",
    );
  },
);
