import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createTestDB } from "../../../test-utils/db.js";
import { addNamespace } from "../../../db/api/namespace.js";
import { addTaskspace } from "../../../db/api/taskspace.js";
import * as taskspaces from "../../../db/api/taskspace.js";
import { localFileOperationTable } from "../../../db/schema.js";
import type { DB } from "../../../db/database.js";
import { contentHash } from "../local-file-operations.js";
import {
  inspectTaskspaceFileOperation,
  parseTaskspaceFileIntent,
} from "../taskspace-file-operations.js";
import { readTaskspaceFile } from "../taskspace-files.js";
import * as disk from "../atomic-write.js";
import { rewriteTaskspaceMarkerNamespace } from "./marker.js";
import { recoverFileOperation } from "./recover-file.js";

let db: DB,
  root: string,
  marker: string,
  taskspaceId: string,
  namespaceId: string,
  original: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "kozane-marker-journal-"));
  mkdirSync(join(root, "demo"));
  db = await createTestDB(join(root, "database.sqlite"));
  namespaceId = await addNamespace({ db, name: "Destination" });
  taskspaceId = await addTaskspace({ db, namespaceId, name: "Demo", path: "demo" });
  marker = join(root, "demo", ".taskspace.json");
  original = JSON.stringify({
    kind: "kozane.taskspace",
    version: 2,
    taskspaceId,
    namespaceId: "old",
    ownsDirectory: true,
    custom: "Retain 🪁",
  });
  writeFileSync(marker, original);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});
const rewrite = () =>
  rewriteTaskspaceMarkerNamespace(db, root, join(root, "demo"), taskspaceId, namespaceId);
const rows = () => db.select().from(localFileOperationTable);

it("commits the exact marker path and both hashes before writing, then confirms the observed bytes", async () => {
  const write = disk.writeFileAtomic;
  vi.spyOn(disk, "writeFileAtomic").mockImplementation((path, contents, options) => {
    const reader = new DatabaseSync(join(root, "database.sqlite"), { readOnly: true });
    try {
      const pending = reader.prepare("SELECT state,path,intent FROM local_file_operation").get()!;
      expect(pending).toMatchObject({ state: "pending", path: join("demo", ".taskspace.json") });
      expect(JSON.parse(String(pending.intent))).toEqual({
        operation: "rewrite-marker",
        requestedPath: ".taskspace.json",
        beforeHash: contentHash(original),
        contentHash: contentHash(String(contents)),
      });
      expect(readFileSync(marker, "utf8")).toBe(original);
    } finally {
      reader.close();
    }
    return write(path, contents, options);
  });
  await rewrite();
  const [receipt] = await rows();
  expect(receipt).toMatchObject({ state: "confirmed", error: null });
  expect(inspectTaskspaceFileOperation(receipt, root)).toBe("matching-content");
  expect(JSON.parse(readFileSync(marker, "utf8"))).toMatchObject({
    namespaceId,
    ownsDirectory: true,
    custom: "Retain 🪁",
  });
  expect(() =>
    readTaskspaceFile({ baseDir: join(root, "demo"), subPath: ".taskspace.json" }),
  ).toThrow();
});

it.each([false, true])(
  "leaves the original marker untouched if intent publication fails (deferred=%s)",
  async (deferred) => {
    if (deferred) {
      await db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
      await db.run(
        sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
      await db.run(
        sql`CREATE TRIGGER reject_intent AFTER INSERT ON local_file_operation BEGIN INSERT INTO deferred_child VALUES('missing'); END`,
      );
    } else
      await db.run(
        sql`CREATE TRIGGER reject_intent BEFORE INSERT ON local_file_operation BEGIN SELECT RAISE(ABORT,'refused'); END`,
      );
    await expect(rewrite()).rejects.toThrow();
    expect(readFileSync(marker, "utf8")).toBe(original);
    expect(await rows()).toEqual([]);
  },
);

it("preserves newer marker bytes introduced after the pending intent commits", async () => {
  const read = taskspaces.getTaskspace;
  let reads = 0;
  vi.spyOn(taskspaces, "getTaskspace").mockImplementation(async (input) => {
    const current = await read(input);
    if (++reads === 3) writeFileSync(marker, "Newer bytes after intent");
    return current;
  });
  const writes = vi.spyOn(disk, "writeFileAtomic");
  await expect(rewrite()).rejects.toMatchObject({ phase: "change" });
  expect(reads).toBeGreaterThanOrEqual(3);
  expect(writes).not.toHaveBeenCalled();
  expect(readFileSync(marker, "utf8")).toBe("Newer bytes after intent");
  expect(await rows()).toMatchObject([
    { state: "abandoned", error: expect.stringContaining("changed before writing") },
  ]);
});

it("keeps pending evidence when bytes change between installation and confirmation", async () => {
  const write = disk.writeFileAtomic;
  vi.spyOn(disk, "writeFileAtomic").mockImplementation((path, bytes, options) => {
    write(path, bytes, options);
    writeFileSync(marker, "Newer bytes after installation");
  });
  await expect(rewrite()).rejects.toMatchObject({ phase: "confirm" });
  expect(readFileSync(marker, "utf8")).toBe("Newer bytes after installation");
  expect(await rows()).toMatchObject([{ state: "pending", error: null }]);
});

it.each([false, true])(
  "keeps pending evidence after confirmation failure and recovers without another write (newer=%s)",
  async (newer) => {
    await db.run(
      sql`CREATE TRIGGER reject_confirmation BEFORE UPDATE ON local_file_operation BEGIN SELECT RAISE(ABORT,'refused'); END`,
    );
    await expect(rewrite()).rejects.toMatchObject({ phase: "confirm" });
    const [pending] = await rows();
    expect(pending).toMatchObject({ state: "pending", error: null, confirmedAt: null });
    await db.run(sql`DROP TRIGGER reject_confirmation`);
    if (newer) writeFileSync(marker, "Newer user bytes");
    const bytes = readFileSync(marker, "utf8");
    const writes = vi.spyOn(disk, "writeFileAtomic");
    expect((await recoverFileOperation(db, root, pending.id)).status).toBe(
      newer ? "blocked" : "confirmable",
    );
    if (newer)
      await expect(recoverFileOperation(db, root, pending.id, true)).rejects.toThrow(
        "not verified",
      );
    else expect((await recoverFileOperation(db, root, pending.id, true)).status).toBe("confirmed");
    expect(writes).not.toHaveBeenCalled();
    expect(readFileSync(marker, "utf8")).toBe(bytes);
  },
);

it.each(["symlink", "foreign", "oversize"])(
  "refuses an unsafe %s marker before recording or writing",
  async (kind) => {
    if (kind === "symlink") {
      writeFileSync(join(root, "outside"), original);
      unlinkSync(marker);
      symlinkSync(join(root, "outside"), marker);
    } else writeFileSync(marker, kind === "oversize" ? "x".repeat(65537) : "{}");
    await expect(rewrite()).rejects.toThrow();
    expect(await rows()).toEqual([]);
    if (kind === "symlink") expect(readFileSync(join(root, "outside"), "utf8")).toBe(original);
  },
);

it("rejects marker recovery intents for any other requested path or malformed hash", async () => {
  await rewrite();
  const [receipt] = await rows();
  const intent = JSON.parse(receipt.intent);
  for (const changed of [
    { requestedPath: "secret" },
    { beforeHash: "bad" },
    { contentHash: "bad" },
  ])
    expect(
      parseTaskspaceFileIntent({ ...receipt, intent: JSON.stringify({ ...intent, ...changed }) }),
    ).toBeNull();
});
