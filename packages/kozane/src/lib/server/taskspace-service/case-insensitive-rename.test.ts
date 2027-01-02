import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createTestDB } from "../../../test-utils/db.js";
import type { DB } from "../../../db/database.js";
import { addNamespace } from "../../../db/api/namespace.js";
import { addTaskspace } from "../../../db/api/taskspace.js";
import { localFileOperationTable } from "../../../db/schema.js";
import { _resetWorkspaceRootForTest } from "../../../db/internal/config.js";
import { inspectTaskspaceFileOperation } from "../taskspace-file-operations.js";
import { renameEntry } from "./files.js";

// Stand in for a case-insensitive disk: a name in another letter case reaches the entry too.
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs") & { default: typeof import("node:fs") }>();
  const lstatSync = ((path: string, options?: never) => {
    try {
      return actual.lstatSync(path, options);
    } catch (error) {
      const wanted = basename(path).toLowerCase();
      const parent = dirname(path);
      const found =
        actual.existsSync(parent) &&
        actual.readdirSync(parent).find((name) => name.toLowerCase() === wanted);
      if (!found) throw error;
      return actual.lstatSync(join(parent, found), options);
    }
  }) as typeof actual.lstatSync;
  return { ...actual, lstatSync, default: { ...actual.default, lstatSync } };
});
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

let db: DB;
let root: string;
let params: { namespaceId: string; taskspaceId: string };
let previousRoot: string | undefined;
beforeEach(async () => {
  root = fs.mkdtempSync(join(tmpdir(), "kozane-case-rename-"));
  fs.mkdirSync(join(root, ".kozane"));
  fs.writeFileSync(join(root, ".kozane", "config.json"), JSON.stringify({ name: "Test" }));
  fs.mkdirSync(join(root, "demo"));
  fs.writeFileSync(join(root, "demo", "readme.md"), "Original");
  fs.symlinkSync("readme.md", join(root, "demo", "link"));
  db = await createTestDB(join(root, "database.sqlite"));
  const namespaceId = await addNamespace({ db, name: "Namespace" });
  const taskspaceId = await addTaskspace({ db, namespaceId, name: "Demo", path: "demo" });
  params = { namespaceId, taskspaceId };
  previousRoot = process.env.KOZANE_WORKSPACE_ROOT;
  process.env.KOZANE_WORKSPACE_ROOT = root;
  _resetWorkspaceRootForTest();
});
afterEach(() => {
  if (previousRoot === undefined) delete process.env.KOZANE_WORKSPACE_ROOT;
  else process.env.KOZANE_WORKSPACE_ROOT = previousRoot;
  _resetWorkspaceRootForTest();
  fs.rmSync(root, { recursive: true, force: true });
});

it.each([
  ["readme.md", "README.md"],
  ["link", "LINK"],
  ["readme.md", "readme.md"],
])("confirms renaming %s to %s", async (path, name) => {
  await renameEntry({ db }, params, { path, name });
  expect(fs.readdirSync(join(root, "demo"))).toContain(name);
  const [row] = await db.select().from(localFileOperationTable);
  expect(row).toMatchObject({ state: "confirmed", error: null });
});

it("sees that a case-only rename has not happened", async () => {
  await renameEntry({ db }, params, { path: "readme.md", name: "README.md" });
  const [row] = await db.select().from(localFileOperationTable);
  fs.renameSync(join(root, "demo", "README.md"), join(root, "demo", "readme.md"));
  expect(inspectTaskspaceFileOperation(row, root)).toBe("source-only");
});
