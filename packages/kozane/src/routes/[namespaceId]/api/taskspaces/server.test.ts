import { readActionHistoryRoot } from "@kozane/core/actions";
import * as creationActions from "../../../../db/managed-taskspace-creation-action.js";
import * as removalActions from "../../../../db/managed-taskspace-removal-action.js";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import { bindCapturedServiceFixture } from "../../../../test-utils/service-action-capture.js";
import * as directories from "../../../../lib/server/taskspace-directory.js";
import { TaskspaceFilesError } from "../../../../lib/server/taskspace-files.js";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import { tmpdir } from "os";
import { POST } from "./+server.js";
import { addNamespace } from "$db/api/namespace.js";
import { addScope } from "$db/api/scope.js";
import { getAllTaskspaces } from "$db/api/taskspace.js";
import { createTestDB } from "../../../../test-utils/db.js";
import type { DB } from "$db/tx.js";
import { TASKSPACE_MARKER_FILE } from "../../../../lib/taskspace-marker.js";
import { _resetWorkspaceRootForTest } from "$db/internal/config.js";
import { namespaceTable, localFileOperationTable } from "$db/schema.js";
import { shortIdKey } from "$lib/short-id-key.js";

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/namespace-1/api/taskspaces", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function event(db: DB, namespaceId: string, request: Request) {
  return { locals: { db }, params: { namespaceId }, request } as never;
}

async function expectHttpRejection(value: unknown, status: number, message: string) {
  await expect(Promise.resolve(value)).rejects.toMatchObject({ status, body: { message } });
}

describe("POST /[namespaceId]/api/taskspaces", () => {
  let db: DB;
  let capture: ReturnType<typeof bindCapturedServiceFixture>;
  let namespaceId: string;
  let scopeId: string;
  let tmpRoot: string;
  let prevEnv: string | undefined;

  beforeEach(async () => {
    db = await createTestDB();
    namespaceId = await addNamespace({ db, name: "Test Namespace" });
    scopeId = await addScope({ db, name: "My Scope" });

    tmpRoot = join(tmpdir(), `kozane-taskspace-test-${randomUUID()}`);
    mkdirSync(join(tmpRoot, ".kozane"), { recursive: true });
    writeFileSync(join(tmpRoot, ".kozane", "config.json"), JSON.stringify({ name: "test" }));

    prevEnv = process.env.KOZANE_WORKSPACE_ROOT;
    process.env.KOZANE_WORKSPACE_ROOT = tmpRoot;
    _resetWorkspaceRootForTest();
    capture = bindCapturedServiceFixture(db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevEnv === undefined) delete process.env.KOZANE_WORKSPACE_ROOT;
    else process.env.KOZANE_WORKSPACE_ROOT = prevEnv;
    _resetWorkspaceRootForTest();
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("refuses a default directory that is a symlink out of the workspace", async () => {
    const outside = join(tmpdir(), `kozane-taskspace-outside-${randomUUID()}`);
    mkdirSync(outside);
    try {
      symlinkSync(outside, join(tmpRoot, "escape"));
      writeFileSync(
        join(tmpRoot, ".kozane", "config.json"),
        JSON.stringify({ name: "test", taskspace: { defaultDir: "escape" } }),
      );
      _resetWorkspaceRootForTest();

      await expectHttpRejection(
        POST(event(db, namespaceId, jsonRequest({ name: "draft", scopeId }))),
        400,
        "Taskspace path must be inside the workspace root",
      );
      expect(existsSync(join(outside, "draft"))).toBe(false);
      // Not even the namespace folder is made out there.
      expect(existsSync(join(outside, "Test-Namespace"))).toBe(false);
      // The row recorded before the directory was attempted is taken back.
      expect(await getAllTaskspaces({ db })).toHaveLength(0);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("rejects missing name", async () => {
    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ scopeId }))),
      400,
      "name is required",
    );
  });

  it("rejects blank name", async () => {
    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "   ", scopeId }))),
      400,
      "name is required",
    );
  });

  it("rejects missing scopeId", async () => {
    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "my-draft" }))),
      400,
      "scopeId is required",
    );
  });

  it("rejects path traversal via name", async () => {
    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "../../outside", scopeId }))),
      400,
      "Taskspace name cannot contain a path separator",
    );
  });

  it("rejects a nested name, which would land outside the default directory", async () => {
    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "a/b", scopeId }))),
      400,
      "Taskspace name cannot contain a path separator",
    );
    expect(existsSync(join(tmpRoot, "taskspaces", "Test-Namespace", "a"))).toBe(false);
    expect(await getAllTaskspaces({ db })).toHaveLength(0);
  });

  it("rejects a dot-prefixed name before creating a hidden directory", async () => {
    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: ".hidden", scopeId }))),
      400,
      "Taskspace name cannot start with a dot",
    );
    expect(existsSync(join(tmpRoot, "taskspaces", "Test-Namespace", ".hidden"))).toBe(false);
  });

  it("accepts a name that merely contains two dots", async () => {
    const res = await POST(event(db, namespaceId, jsonRequest({ name: "notes..v2", scopeId })));
    expect(res.status).toBe(200);
    expect((await res.json()).path).toBe(join("taskspaces", "Test-Namespace", "notes..v2"));
  });

  it("still refuses a configured default directory outside the workspace", async () => {
    writeFileSync(
      join(tmpRoot, ".kozane", "config.json"),
      JSON.stringify({ name: "test", taskspace: { defaultDir: "../elsewhere" } }),
    );
    _resetWorkspaceRootForTest();
    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "draft", scopeId }))),
      400,
      "Taskspace path must be inside the workspace root",
    );
  });

  it("creates the taskspace directory and marker file", async () => {
    const res = await POST(event(db, namespaceId, jsonRequest({ name: "my-draft", scopeId })));

    expect(res.status).toBe(200);
    const { id, path, pathKind } = await res.json();
    expect(id).toBeTruthy();
    expect(path).toBe(join("taskspaces", "Test-Namespace", "my-draft"));
    expect(pathKind).toBe("workspace_relative");

    const markerPath = join(
      tmpRoot,
      "taskspaces",
      "Test-Namespace",
      "my-draft",
      TASKSPACE_MARKER_FILE,
    );
    expect(existsSync(markerPath)).toBe(true);
    const marker = JSON.parse(readFileSync(markerPath, "utf-8"));
    expect(marker.taskspaceId).toBe(id);
    expect(marker.namespaceId).toBe(namespaceId);
    // The browser made this directory, so it may rename or delete it later.
    expect(marker.ownsDirectory).toBe(true);
  });

  it("puts the taskspace directly in defaultDir when namespaceDirs is off", async () => {
    writeFileSync(
      join(tmpRoot, ".kozane", "config.json"),
      JSON.stringify({ name: "test", taskspace: { namespaceDirs: false } }),
    );
    _resetWorkspaceRootForTest();
    const res = await POST(event(db, namespaceId, jsonRequest({ name: "flat", scopeId })));
    expect((await res.json()).path).toBe(join("taskspaces", "flat"));
    expect(existsSync(join(tmpRoot, "taskspaces", "flat", TASKSPACE_MARKER_FILE))).toBe(true);
  });

  describe("with taskspace.namespacePaths", () => {
    const usePaths = (namespacePaths: Record<string, string>) => {
      writeFileSync(
        join(tmpRoot, ".kozane", "config.json"),
        JSON.stringify({ name: "test", taskspace: { namespacePaths } }),
      );
      _resetWorkspaceRootForTest();
    };

    it("puts the namespace's taskspaces in its own path", async () => {
      // A short ID, as `kozane namespace list` prints it.
      usePaths({ [shortIdKey(namespaceId).slice(0, 7)]: "clients/acme" });
      const res = await POST(event(db, namespaceId, jsonRequest({ name: "notes", scopeId })));
      expect((await res.json()).path).toBe(join("clients", "acme", "notes"));
      expect(existsSync(join(tmpRoot, "clients", "acme", "notes", TASKSPACE_MARKER_FILE))).toBe(
        true,
      );
    });

    it("uses an absolute path inside the workspace as it is", async () => {
      usePaths({ [namespaceId]: join(tmpRoot, "abs") });
      const res = await POST(event(db, namespaceId, jsonRequest({ name: "notes", scopeId })));
      expect((await res.json()).path).toBe(join("abs", "notes"));
    });

    it("leaves other namespaces in the default layout", async () => {
      const other = await addNamespace({ db, name: "Other" });
      usePaths({ [namespaceId]: "clients/acme" });
      const res = await POST(event(db, other, jsonRequest({ name: "notes", scopeId })));
      expect((await res.json()).path).toBe(join("taskspaces", "Other", "notes"));
    });

    it("refuses a key that matches more than one namespace", async () => {
      // Fixed IDs whose short IDs both start with `abcdef0`.
      const first = "019dddef-87e3-7000-8000-abcdef000001";
      await db.insert(namespaceTable).values([
        { id: first, name: "First" },
        { id: "019dddef-87e3-7000-8000-abcdef000002", name: "Second" },
      ]);
      usePaths({ abcdef0: "shared" });
      await expect(
        POST(event(db, first, jsonRequest({ name: "notes", scopeId }))),
      ).rejects.toMatchObject({
        status: 400,
        body: {
          message: expect.stringContaining(
            'taskspace.namespacePaths key "abcdef0" matches 2 namespaces',
          ),
        },
      });
      expect(await getAllTaskspaces({ db })).toHaveLength(0);
    });
  });

  it("makes a namespace name with a slash into one folder", async () => {
    const slashed = await addNamespace({ db, name: "client/acme" });
    const res = await POST(event(db, slashed, jsonRequest({ name: "notes", scopeId })));
    expect((await res.json()).path).toBe(join("taskspaces", "client-acme", "notes"));
  });

  it("rejects an existing directory without changing its contents or creating a DB row", async () => {
    const target = join(tmpRoot, "taskspaces", "Test-Namespace", "existing");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "keep.txt"), "important");
    writeFileSync(join(target, TASKSPACE_MARKER_FILE), "original marker");

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "existing", scopeId }))),
      409,
      "Taskspace directory already exists",
    );

    expect(readFileSync(join(target, "keep.txt"), "utf-8")).toBe("important");
    expect(readFileSync(join(target, TASKSPACE_MARKER_FILE), "utf-8")).toBe("original marker");
    expect(await getAllTaskspaces({ db })).toHaveLength(0);
  });

  it("refuses to create a taskspace inside another taskspace's directory", async () => {
    // A taskspace made while namespaceDirs was off, named like the namespace folder.
    const outer = join(tmpRoot, "taskspaces", "Test-Namespace");
    mkdirSync(outer, { recursive: true });
    writeFileSync(join(outer, TASKSPACE_MARKER_FILE), "{}");

    await expect(
      POST(event(db, namespaceId, jsonRequest({ name: "notes", scopeId }))),
    ).rejects.toMatchObject({
      status: 409,
      body: { message: expect.stringContaining("would be inside the taskspace at") },
    });
    expect(existsSync(join(outer, "notes"))).toBe(false);
    expect(await getAllTaskspaces({ db })).toHaveLength(0);
  });

  it("creates a taskspace under a folder that is a symlink inside the workspace", async () => {
    mkdirSync(join(tmpRoot, "real"));
    symlinkSync(join(tmpRoot, "real"), join(tmpRoot, "taskspaces"));
    const response = await POST(event(db, namespaceId, jsonRequest({ name: "notes", scopeId })));
    expect((await response.json()).path).toBe(join("real", "Test-Namespace", "notes"));
    expect(
      existsSync(join(tmpRoot, "real", "Test-Namespace", "notes", TASKSPACE_MARKER_FILE)),
    ).toBe(true);
    expect((await db.select().from(localFileOperationTable)).map(({ state }) => state)).toEqual([
      "confirmed",
    ]);
  });

  it("leaves nothing to recover after the directory already exists", async () => {
    const taken = join(tmpRoot, "taskspaces", "Test-Namespace", "notes");
    mkdirSync(taken, { recursive: true });
    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "notes", scopeId }))),
      409,
      "Taskspace directory already exists",
    );
    expect(await getAllTaskspaces({ db })).toHaveLength(0);
    expect((await db.select().from(localFileOperationTable)).map(({ state }) => state)).toEqual([
      "abandoned",
    ]);
  });

  it("refuses a parent folder that is a dangling symlink with 400", async () => {
    symlinkSync(join(tmpRoot, "gone"), join(tmpRoot, "taskspaces"));
    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "notes", scopeId }))),
      400,
      "Taskspace path must be inside the workspace root",
    );
    expect(await getAllTaskspaces({ db })).toHaveLength(0);
  });

  it("rejects an unknown namespace before touching the filesystem", async () => {
    await expectHttpRejection(
      POST(event(db, "missing-namespace", jsonRequest({ name: "missing", scopeId }))),
      404,
      "Namespace not found",
    );
    expect(existsSync(join(tmpRoot, "taskspaces", "Test-Namespace", "missing"))).toBe(false);
  });

  it("rejects an unknown scope before touching the filesystem", async () => {
    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "missing", scopeId: "missing-scope" }))),
      400,
      "Scope not found",
    );
    expect(existsSync(join(tmpRoot, "taskspaces", "Test-Namespace", "missing"))).toBe(false);
  });

  it("treats a file at the target path as a collision", async () => {
    // A regular file at the would-be target makes the directory claim fail with EEXIST. The
    // handler must take back the taskspace row it inserted and leave the file alone.
    mkdirSync(join(tmpRoot, "taskspaces", "Test-Namespace"), { recursive: true });
    writeFileSync(join(tmpRoot, "taskspaces", "Test-Namespace", "blocked"), "not a dir");

    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "blocked", scopeId }))),
      409,
      "Taskspace directory already exists",
    );
    expect(readFileSync(join(tmpRoot, "taskspaces", "Test-Namespace", "blocked"), "utf-8")).toBe(
      "not a dir",
    );
    expect(await getAllTaskspaces({ db })).toHaveLength(0);
  });

  it("directs callers to recovery if failed creation cannot remove its shared identity", async () => {
    mkdirSync(join(tmpRoot, "taskspaces", "Test-Namespace", "blocked"), { recursive: true });
    writeFileSync(join(tmpRoot, "taskspaces", "Test-Namespace", "blocked", "user.txt"), "Keep");
    const original = removalActions.prepareManagedTaskspaceRemovalAction;
    vi.spyOn(removalActions, "prepareManagedTaskspaceRemovalAction").mockImplementation((options) =>
      original({
        ...options,
        complete: async (tx) => {
          await options.complete(tx);
          throw Error("Compensation refused");
        },
      }),
    );
    await expectHttpRejection(
      POST(event(db, namespaceId, jsonRequest({ name: "blocked", scopeId }))),
      500,
      "Directory creation needs recovery. Run 'kozane doctor' before creating it again.",
    );
    expect(await getAllTaskspaces({ db })).toMatchObject([{ name: "blocked", path: null }]);
    expect(await db.select().from(localFileOperationTable)).toMatchObject([
      { state: "pending", error: null },
    ]);
    expect(
      readFileSync(join(tmpRoot, "taskspaces", "Test-Namespace", "blocked", "user.txt"), "utf8"),
    ).toBe("Keep");
    await capture.verify();
  });
  async function capturedCreation(
    stage: "success" | "publication" | "commit" | "intent" | "clock" = "success",
  ) {
    const path = join("taskspaces", "Test-Namespace", "draft");
    if (stage === "commit") {
      const base = db;
      db = createDatabaseAdapter(Object.create(base), {
        read: (operation) => withReadTx(base, (tx) => operation(tx as unknown as DatabaseHandle)),
        write: (operation) =>
          withTx(base, async (tx) => {
            const result = await operation(tx);
            if ((await tx.values(sql`SELECT 1 FROM action_effect_set LIMIT 1`)).length)
              throw Error("Refused claim commit");
            return result;
          }),
      });
      capture = bindCapturedServiceFixture(db);
    }
    await capture.initialize();
    if (stage === "intent") {
      const original = creationActions.prepareManagedTaskspaceCreationAction;
      vi.spyOn(creationActions, "prepareManagedTaskspaceCreationAction").mockImplementation(
        (options) =>
          original({
            ...options,
            complete: async (...args) => {
              await options.complete(...args);
              throw Error("Refused intent");
            },
          }),
      );
    }
    const now = vi.spyOn(Date, "now").mockReturnValue(1700000000000);
    if (stage === "clock") now.mockReturnValue(8640000000001000);
    capture.publication.run = async (tx) => {
      const kind = (
        await tx.values(
          sql`SELECT kind FROM action WHERE parent_id IS NULL ORDER BY seq DESC LIMIT 1`,
        )
      )[0][0];
      if (kind !== "taskspaces.create") return;
      expect(existsSync(join(tmpRoot, path))).toBe(false);
      expect((await tx.values(sql`SELECT state FROM local_file_operation`))[0][0]).toBe("pending");
      expect(await tx.values(sql`SELECT taskspace_id FROM taskspace_local`)).toHaveLength(0);
      if (stage === "publication") throw Error("Refused claim publication");
    };
    const disk = vi.spyOn(directories, "claimTaskspaceDirectory");
    vi.spyOn(console, "error").mockImplementation(() => {});
    return {
      get id() {
        return (capture.groups[0]?.result as { id: string } | undefined)?.id;
      },
      path,
      history: capture,
      disk,
    };
  }
  it("captures HTTP identity and pending intent before disk work, then confirms the attachment", async () => {
    const f = await capturedCreation(),
      response = await POST(
        event(
          db,
          namespaceId,
          jsonRequest({
            name: " draft ",
            scopeId: " " + scopeId + " ",
            ignored: "compatibility",
            recording: { id: "untrusted" },
            clock: 0,
          }),
        ),
      );
    const reply = await response.json();
    expect(reply).toEqual({ id: f.id, path: f.path, pathKind: "workspace_relative" });
    expect(f.id).toMatch(/^[0-9a-f-]{14}7/);
    expect(f.disk).toHaveBeenCalledTimes(1);
    expect(f.history.groups).toHaveLength(1);
    const group = f.history.groups[0];
    expect(group.invocation).toEqual({
      id: group.invocation.id,
      kind: "taskspaces.create",
      contractVersion: 1,
      input: { args: { namespaceId }, body: { name: " draft ", scopeId } },
    });
    expect(Object.values(group.generated)).toEqual(
      expect.arrayContaining([
        { type: "entity-id", value: f.id },
        { type: "clock", value: 1700000000 },
      ]),
    );
    expect(Object.values(group.generated)).toHaveLength(2);
    expect(await readActionHistoryRoot(db, group.invocation.id)).not.toBeNull();
    expect(
      JSON.parse(readFileSync(join(tmpRoot, f.path, TASKSPACE_MARKER_FILE), "utf8")).taskspaceId,
    ).toBe(f.id);
    const journal = (await db.values(sql`SELECT taskspace_id,state FROM local_file_operation`))[0];
    expect([journal[0], journal[1]]).toEqual([f.id, "confirmed"]);
    const timestamps = (
      await db.values(sql`SELECT created_at,updated_at FROM taskspace WHERE id=${f.id!}`)
    )[0];
    expect([timestamps[0], timestamps[1]]).toEqual([1700000000, 1700000000]);
    await f.history.verify();
  });
  it.each(["publication", "commit", "intent", "clock"] as const)(
    "touches no disk when HTTP shared creation fails at %s",
    async (stage) => {
      const f = await capturedCreation(stage);
      await expect(
        POST(event(db, namespaceId, jsonRequest({ name: "draft", scopeId }))),
      ).rejects.toBeDefined();
      expect(f.disk).not.toHaveBeenCalled();
      expect(existsSync(join(tmpRoot, f.path))).toBe(false);
      expect(await db.values(sql`SELECT id FROM taskspace`)).toEqual([]);
      expect(await db.values(sql`SELECT id FROM local_file_operation`)).toEqual([]);
      expect(await db.values(sql`SELECT 1 FROM action`)).toEqual([]);
      expect(f.history.groups).toEqual([]);
      expect(await f.history.marker()).toEqual([]);
      await f.history.verify();
    },
  );
  it.each(["success", "publication"] as const)(
    "captures guarded HTTP compensation with %s",
    async (stage) => {
      const f = await capturedCreation(),
        creationPublication = f.history.publication.run!;
      f.history.publication.run = async (tx) => {
        await creationPublication(tx);
        const kind = (
          await tx.values(
            sql`SELECT kind FROM action WHERE parent_id IS NULL ORDER BY seq DESC LIMIT 1`,
          )
        )[0][0];
        if (kind !== "taskspaces.remove") return;
        expect((await tx.values(sql`SELECT error FROM local_file_operation`))[0][0]).not.toBeNull();
        if (stage === "publication") throw Error("Refused compensation publication");
      };
      f.disk.mockImplementation((request) => {
        mkdirSync(request.targetDir, { recursive: true });
        writeFileSync(join(request.targetDir, "retained.txt"), "Retained bytes");
        throw new TaskspaceFilesError("exists", "Directory already exists");
      });
      await expect(
        POST(event(db, namespaceId, jsonRequest({ name: "draft", scopeId }))),
      ).rejects.toMatchObject({ status: stage === "success" ? 409 : 500 });
      expect(f.history.groups).toHaveLength(stage === "success" ? 2 : 1);
      if (stage === "success") {
        const compensation = f.history.groups[1];
        expect(compensation.invocation).toMatchObject({
          kind: "taskspaces.remove",
          input: { args: { namespaceId, taskspaceId: f.id } },
        });
        expect(compensation.generated).toEqual({});
        expect(await readActionHistoryRoot(db, compensation.invocation.id)).not.toBeNull();
      }
      expect(await db.values(sql`SELECT id FROM taskspace`)).toHaveLength(
        stage === "success" ? 0 : 1,
      );
      const journal = (await db.values(sql`SELECT state,error FROM local_file_operation`))[0];
      expect(journal[0]).toBe("pending");
      if (stage === "success") expect(journal[1]).toContain("Directory already exists");
      else expect(journal[1]).toBeNull();
      expect(readFileSync(join(tmpRoot, f.path, "retained.txt"), "utf8")).toBe("Retained bytes");
      expect(await f.history.marker()).toEqual([]);
      await f.history.verify();
    },
  );
});
