import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TASKSPACE_MARKER_FILE, taskspaceMarkerText } from "../taskspace-marker.js";
import { inspectLocalClaim, localClaimIntent } from "./local-file-operations.js";
import { directoryEvidence } from "./taskspace-directory-operations.js";

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs") & { default: typeof import("node:fs") }>();
  const overrides = { openSync: vi.fn(actual.openSync), readSync: vi.fn(actual.readSync) };
  return { ...actual, ...overrides, default: { ...actual.default, ...overrides } };
});
const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
let root: string;
const bytes = taskspaceMarkerText("task", "namespace", true);
const marker = () => join(root, "parent", "task", TASKSPACE_MARKER_FILE);
beforeEach(() => {
  vi.clearAllMocks();
  root = actual.mkdtempSync(join(tmpdir(), "kozane-marker-inspection-"));
  actual.mkdirSync(join(root, "parent", "task"), { recursive: true });
  actual.writeFileSync(marker(), bytes);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(fs.openSync).mockImplementation(actual.openSync);
  vi.mocked(fs.readSync).mockImplementation(actual.readSync);
  actual.rmSync(root, { recursive: true, force: true });
});
function observe(kind: "claim" | "directory") {
  return kind === "claim"
    ? inspectLocalClaim(
        {
          kind: "taskspace.claim",
          version: 1,
          taskspaceId: "task",
          namespaceId: "namespace",
          path: "parent/task",
          pathKind: "workspace_relative",
          intent: localClaimIntent("task", "namespace", {
            adoptExisting: false,
            parentsInside: true,
            ownIfCreated: true,
          }),
        },
        root,
      )
    : directoryEvidence(root, "parent/task", "task").state;
}
const changes = [
  "replacement",
  "matching replacement",
  "in-place edit",
  "growth",
  "removal",
  "symlink",
  "parent replacement",
  "parent symlink",
] as const;
for (const kind of ["claim", "directory"] as const) {
  it.each(changes)(`${kind} refuses stale marker bytes after %s during the read`, (change) => {
    let descriptor = -1,
      changed = false;
    vi.mocked(fs.openSync).mockImplementation((path, flags, mode) => {
      const fd = actual.openSync(path, flags, mode);
      if (path === marker()) descriptor = fd;
      return fd;
    });
    vi.mocked(fs.readSync).mockImplementation((...args) => {
      const count = Reflect.apply(actual.readSync, actual, args) as number;
      if (!changed && args[0] === descriptor && count === 0) {
        changed = true;
        if (change === "in-place edit")
          actual.writeFileSync(marker(), "x".repeat(Buffer.byteLength(bytes)));
        else if (change === "growth") actual.appendFileSync(marker(), "changed");
        else if (change.startsWith("parent")) {
          actual.renameSync(join(root, "parent"), join(root, "earlier"));
          if (change === "parent symlink") actual.symlinkSync("earlier", join(root, "parent"));
          else {
            actual.mkdirSync(join(root, "parent", "task"), { recursive: true });
            actual.writeFileSync(marker(), bytes);
          }
        } else {
          actual.renameSync(marker(), join(root, "earlier-marker"));
          if (change === "symlink") actual.symlinkSync("../../earlier-marker", marker());
          else if (change !== "removal")
            actual.writeFileSync(
              marker(),
              change === "matching replacement" ? bytes : "Newer marker",
            );
        }
      }
      return count;
    });
    const result = observe(kind);
    expect(result).toBe(
      change.startsWith("parent")
        ? "unsafe-path"
        : kind === "directory"
          ? "foreign-marker"
          : change === "removal"
            ? "directory-without-marker"
            : "different-marker",
    );
    expect(changed).toBe(true);
    expect(() => actual.fstatSync(descriptor)).toThrow();
  });
  it(`${kind} refuses matching marker replacement before open`, () => {
    vi.mocked(fs.openSync).mockImplementation((path, flags, mode) => {
      if (path === marker()) {
        actual.renameSync(marker(), join(root, "earlier-marker"));
        actual.writeFileSync(marker(), bytes);
      }
      return actual.openSync(path, flags, mode);
    });
    expect(observe(kind)).toBe(kind === "claim" ? "different-marker" : "foreign-marker");
    expect(fs.readSync).not.toHaveBeenCalled();
  });
  it(`${kind} accepts an unchanged marker`, () => {
    expect(observe(kind)).toBe(kind === "claim" ? "matching-marker" : "owned");
  });
  it(`${kind} permits unrelated directory edits while the marker remains unchanged`, () => {
    let changed = false;
    vi.mocked(fs.readSync).mockImplementation((...args) => {
      const count = Reflect.apply(actual.readSync, actual, args) as number;
      if (count === 0 && !changed) {
        changed = true;
        actual.writeFileSync(join(root, "parent", "unrelated"), "Other work");
      }
      return count;
    });
    expect(observe(kind)).toBe(kind === "claim" ? "matching-marker" : "owned");
    expect(changed).toBe(true);
  });
}
