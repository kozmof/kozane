import * as managedRename from "../../../../../db/managed-taskspace-rename-action.js";
import * as managedRemoval from "../../../../../db/managed-taskspace-removal-action.js";
import { recoverDirectoryOperation } from "../../../../../lib/server/taskspace-service/recover-directory.js";
import * as keptLabels from "../../../../../db/taskspace-kept-label-action.js";
import { createActionBindings } from "@kozane/core/actions";
import * as removalActions from "../../../../../db/taskspace-removal-action.js";
import { installCapturePrototype } from "../../../../../test-utils/action-capture.js";
import type { DB as SourceDB, Tx as SourceTx } from "../../../../../../../core/src/database.js";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import { DELETE, PATCH } from "./+server.js";
import { POST as createFile } from "./file/+server.js";
import { addNamespace } from "$db/api/namespace.js";
import { addScope } from "$db/api/scope.js";
import { addTaskspace, getTaskspace } from "$db/api/taskspace.js";
import { createTestDB } from "../../../../../test-utils/db.js";
import type { DB } from "$db/tx.js";
import { _resetWorkspaceRootForTest } from "$db/internal/config.js";
import {
  TASKSPACE_MARKER_FILE,
  TASKSPACE_MARKER_KIND,
  TASKSPACE_MARKER_VERSION,
} from "../../../../../lib/taskspace-marker.js";

/**
 * Set `next` to fail local path publication after a directory move. Set `hold` to
 * pause publication while checking that queued file work waits for the move.
 */
const failUpdate = vi.hoisted(() => ({ next: false, hold: null as Promise<void> | null }));
vi.mock("$db/api/taskspace", async (importOriginal) => {
  const real = await importOriginal<typeof import("$db/api/taskspace")>();
  return {
    ...real,
    updateTaskspaceLocationInTx: async (
      args: Parameters<typeof real.updateTaskspaceLocationInTx>[0],
    ) => {
      if (failUpdate.hold) await failUpdate.hold;
      if (failUpdate.next) {
        failUpdate.next = false;
        throw new Error("database is down");
      }
      return real.updateTaskspaceLocationInTx(args);
    },
  };
});

function event(db: DB, namespaceId: string, taskspaceId: string, method: string, body?: unknown) {
  const request = new Request(`http://localhost/${namespaceId}/api/taskspaces/${taskspaceId}`, {
    method,
    ...(body !== undefined && {
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  return { locals: { db }, params: { namespaceId, taskspaceId }, request } as never;
}

async function expectHttpRejection(value: unknown, status: number, message: string) {
  await expect(Promise.resolve(value)).rejects.toMatchObject({ status, body: { message } });
}

function writeMarker(dir: string, taskspaceId: string, namespaceId: string, owns = true) {
  writeFileSync(
    join(dir, TASKSPACE_MARKER_FILE),
    JSON.stringify({
      kind: TASKSPACE_MARKER_KIND,
      version: TASKSPACE_MARKER_VERSION,
      taskspaceId,
      namespaceId,
      ...(owns && { ownsDirectory: true }),
    }),
  );
}

describe("/[namespaceId]/api/taskspaces/[taskspaceId]", () => {
  let db: DB;
  let namespaceId: string;
  let taskspaceId: string;
  let tmpRoot: string;
  let prevEnv: string | undefined;

  /** Points the workspace's `taskspace.defaultDir` at `dir` and makes the folder. */
  function useDefaultDir(dir: string) {
    writeFileSync(
      join(tmpRoot, ".kozane", "config.json"),
      JSON.stringify({ name: "test", taskspace: { defaultDir: dir } }),
    );
    mkdirSync(join(tmpRoot, dir), { recursive: true });
    _resetWorkspaceRootForTest();
  }

  beforeEach(async () => {
    db = await createTestDB();
    namespaceId = await addNamespace({ db, name: "Test Namespace" });
    const scopeId = await addScope({ db, name: "Scope" });

    tmpRoot = join(tmpdir(), `kozane-taskspace-item-test-${randomUUID()}`);
    mkdirSync(join(tmpRoot, ".kozane"), { recursive: true });
    prevEnv = process.env.KOZANE_WORKSPACE_ROOT;
    process.env.KOZANE_WORKSPACE_ROOT = tmpRoot;
    useDefaultDir("tasks");

    taskspaceId = await addTaskspace({
      db,
      namespaceId,
      scopeId,
      name: "draft",
      path: join("tasks", "draft"),
    });
    mkdirSync(join(tmpRoot, "tasks", "draft", "notes"), { recursive: true });
    writeFileSync(join(tmpRoot, "tasks", "draft", "notes", "a.md"), "a");
    writeMarker(join(tmpRoot, "tasks", "draft"), taskspaceId, namespaceId);
  });

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.KOZANE_WORKSPACE_ROOT;
    else process.env.KOZANE_WORKSPACE_ROOT = prevEnv;
    _resetWorkspaceRootForTest();
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  async function observations() {
    return (
      await db.values(sql`SELECT taskspace_id,typeof(last_seen_at),hex(last_seen_at),
      CASE WHEN typeof(last_seen_at)='real' THEN last_seen_at ELSE NULL END
      FROM taskspace_local ORDER BY taskspace_id`)
    ).map((row) => Array.from(row));
  }

  describe.each(["PATCH", "DELETE"] as const)("%s observation isolation", (method) => {
    async function mutate() {
      return method === "PATCH"
        ? PATCH(event(db, namespaceId, taskspaceId, method, { name: "final" }))
        : DELETE(event(db, namespaceId, taskspaceId, method));
    }

    it.each([
      "9007199254740993",
      "-9007199254740995",
      "1.0000000000000002",
      "CAST(x'610062' AS TEXT)",
      "x'80ff00'",
      "NULL",
    ])("preserves the target's exact local observation %s", async (value) => {
      await db.run(sql.raw(`UPDATE taskspace_local SET last_seen_at=${value}`));
      const before = await observations();
      const marker = readFileSync(join(tmpRoot, "tasks", "draft", TASKSPACE_MARKER_FILE));
      const response = await mutate();
      expect(await response.json()).toEqual(
        method === "PATCH"
          ? { id: taskspaceId, name: "final", path: "tasks/final", pathKind: "workspace_relative" }
          : { ok: true, directory: "deleted" },
      );
      expect(await observations()).toEqual(before);
      expect(existsSync(join(tmpRoot, "tasks", "draft"))).toBe(false);
      if (method === "PATCH") {
        expect(readFileSync(join(tmpRoot, "tasks", "final", TASKSPACE_MARKER_FILE))).toEqual(
          marker,
        );
        expect(readFileSync(join(tmpRoot, "tasks", "final", "notes", "a.md"), "utf8")).toBe("a");
      }
      expect(
        (await db.values(sql`SELECT state,error FROM local_file_operation`)).map((row) =>
          Array.from(row),
        ),
      ).toEqual([["confirmed", null]]);
    });

    it("does not decode unrelated shared or local timestamps during the nesting check", async () => {
      const other = await addTaskspace({ db, namespaceId, name: "other", path: "tasks/other" });
      await db.run(sql`UPDATE taskspace SET created_at=9007199254740993,
      updated_at=-9007199254740995 WHERE id=${other}`);
      await db.run(sql`UPDATE taskspace_local SET last_seen_at=9007199254740993
      WHERE taskspace_id=${other}`);
      const before = await observations();
      const shared = await db.values(sql`SELECT CAST(created_at AS TEXT),CAST(updated_at AS TEXT)
      FROM taskspace WHERE id=${other}`);
      await mutate();
      expect(await observations()).toEqual(before);
      expect(
        await db.values(sql`SELECT CAST(created_at AS TEXT),CAST(updated_at AS TEXT)
        FROM taskspace WHERE id=${other}`),
      ).toEqual(shared);
      expect(existsSync(join(tmpRoot, "tasks", "draft"))).toBe(false);
    });

    it("still protects a nested taskspace with unsafe observation and shared timestamps", async () => {
      const inner = await addTaskspace({
        db,
        namespaceId,
        name: "inner",
        path: "tasks/draft/inner",
      });
      mkdirSync(join(tmpRoot, "tasks", "draft", "inner"));
      writeFileSync(join(tmpRoot, "tasks", "draft", "inner", "keep.md"), "Retained");
      await db.run(sql`UPDATE taskspace SET created_at=9007199254740993 WHERE id=${inner}`);
      await db.run(sql`UPDATE taskspace_local SET last_seen_at=-9007199254740995
      WHERE taskspace_id=${inner}`);
      const before = await observations();
      const response = await mutate();
      expect(await response.json()).toEqual(
        method === "PATCH"
          ? { id: taskspaceId, name: "final", path: "tasks/draft", pathKind: "workspace_relative" }
          : { ok: true, directory: "kept" },
      );
      expect(await observations()).toEqual(before);
      expect(readFileSync(join(tmpRoot, "tasks", "draft", "inner", "keep.md"), "utf8")).toBe(
        "Retained",
      );
      expect(await db.values(sql`SELECT id FROM local_file_operation`)).toEqual([]);
    });

    it("rejects hidden taskspaces before decoding their shared timestamps", async () => {
      const otherNamespace = await addNamespace({ db, name: "Other namespace" });
      await db.run(sql`UPDATE taskspace SET created_at=9007199254740993
      WHERE id=${taskspaceId}`);
      await expectHttpRejection(
        method === "PATCH"
          ? PATCH(event(db, otherNamespace, taskspaceId, method, { name: "final" }))
          : DELETE(event(db, otherNamespace, taskspaceId, method)),
        404,
        "Taskspace not found",
      );
      expect(readFileSync(join(tmpRoot, "tasks", "draft", "notes", "a.md"), "utf8")).toBe("a");
      expect(await db.values(sql`SELECT id FROM local_file_operation`)).toEqual([]);
    });
  });

  describe("PATCH", () => {
    it("renames the record and moves its directory", async () => {
      const res = await PATCH(event(db, namespaceId, taskspaceId, "PATCH", { name: "final" }));

      expect(await res.json()).toMatchObject({ id: taskspaceId, name: "final" });
      expect(existsSync(join(tmpRoot, "tasks", "final", "notes", "a.md"))).toBe(true);
      expect(existsSync(join(tmpRoot, "tasks", "draft"))).toBe(false);
      const row = await getTaskspace({ db, taskspaceId });
      expect(row?.name).toBe("final");
      expect(row?.path).toBe(join("tasks", "final"));
    });

    it.each(["tasks/", "./tasks", "ABSOLUTE"])(
      "moves the directory when defaultDir is written as %s",
      async (spelling) => {
        useDefaultDir(spelling === "ABSOLUTE" ? join(tmpRoot, "tasks") : spelling);

        await PATCH(event(db, namespaceId, taskspaceId, "PATCH", { name: "final" }));

        expect(existsSync(join(tmpRoot, "tasks", "final", "notes", "a.md"))).toBe(true);
        expect((await getTaskspace({ db, taskspaceId }))?.path).toBe(join("tasks", "final"));
      },
    );

    it("refuses a name whose directory exists, leaving everything as it was", async () => {
      mkdirSync(join(tmpRoot, "tasks", "taken"));

      await expectHttpRejection(
        PATCH(event(db, namespaceId, taskspaceId, "PATCH", { name: "taken" })),
        409,
        "A directory with that name already exists",
      );
      expect((await getTaskspace({ db, taskspaceId }))?.name).toBe("draft");
      expect(existsSync(join(tmpRoot, "tasks", "draft", "notes"))).toBe(true);
    });

    it("refuses a name that is not one path segment", async () => {
      await expectHttpRejection(
        PATCH(event(db, namespaceId, taskspaceId, "PATCH", { name: "../up" })),
        400,
        "Taskspace name cannot contain a path separator",
      );
    });

    it("preserves the moved directory and pending journal when the record cannot be updated", async () => {
      failUpdate.next = true;

      await expect(
        PATCH(event(db, namespaceId, taskspaceId, "PATCH", { name: "final" })),
      ).rejects.toBeDefined();

      expect(existsSync(join(tmpRoot, "tasks", "final", "notes", "a.md"))).toBe(true);
      expect(existsSync(join(tmpRoot, "tasks", "draft"))).toBe(false);
      expect(await getTaskspace({ db, taskspaceId })).toMatchObject({
        name: "draft",
        path: join("tasks", "draft"),
      });
    });

    it("keeps the name and the directory together when two renames arrive at once", async () => {
      const results = await Promise.allSettled([
        PATCH(event(db, namespaceId, taskspaceId, "PATCH", { name: "one" })),
        PATCH(event(db, namespaceId, taskspaceId, "PATCH", { name: "two" })),
      ]);

      expect(results.map(({ status }) => status)).toEqual(["fulfilled", "fulfilled"]);
      expect(await getTaskspace({ db, taskspaceId })).toMatchObject({
        name: "two",
        path: join("tasks", "two"),
      });
      expect(existsSync(join(tmpRoot, "tasks", "two", "notes", "a.md"))).toBe(true);
    });

    it("runs a file change sent during a rename against the moved directory", async () => {
      const save = new Request(
        `http://localhost/${namespaceId}/api/taskspaces/${taskspaceId}/file`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ path: "new.md" }),
        },
      );
      let release = () => {};
      failUpdate.hold = new Promise((resolve) => (release = resolve));
      try {
        // The directory has moved, but the record still names the old path.
        const renaming = PATCH(event(db, namespaceId, taskspaceId, "PATCH", { name: "final" }));
        await vi.waitFor(() => expect(existsSync(join(tmpRoot, "tasks", "final"))).toBe(true));
        const creating = createFile({
          locals: { db },
          params: { namespaceId, taskspaceId },
          request: save,
        } as never);
        // Give a create that did not wait time to read the old path and fail.
        await new Promise((resolve) => setTimeout(resolve, 50));
        release();
        await renaming;
        expect((await creating).status).toBe(201);
      } finally {
        failUpdate.hold = null;
        release();
      }

      expect(existsSync(join(tmpRoot, "tasks", "final", "new.md"))).toBe(true);
      expect(existsSync(join(tmpRoot, "tasks", "draft"))).toBe(false);
    });

    it("changes only the label of a directory outside the default folder", async () => {
      const elsewhere = join(tmpRoot, "mine");
      mkdirSync(elsewhere);
      const id = await addTaskspace({ db, namespaceId, name: "mine", path: "mine" });

      await PATCH(event(db, namespaceId, id, "PATCH", { name: "Renamed label" }));

      expect(existsSync(elsewhere)).toBe(true);
      const row = await getTaskspace({ db, taskspaceId: id });
      expect(row).toMatchObject({ name: "Renamed label", path: "mine" });
    });

    it("moves a directory created with an empty defaultDir", async () => {
      // Create puts it at `<root>/<namespace>/<name>`, so rename must treat it as managed.
      useDefaultDir("");
      const dir = join(tmpRoot, "Test-Namespace", "solo");
      mkdirSync(dir, { recursive: true });
      const id = await addTaskspace({
        db,
        namespaceId,
        name: "solo",
        path: join("Test-Namespace", "solo"),
      });
      writeMarker(dir, id, namespaceId);

      await PATCH(event(db, namespaceId, id, "PATCH", { name: "final" }));

      expect(existsSync(join(tmpRoot, "Test-Namespace", "final"))).toBe(true);
      expect((await getTaskspace({ db, taskspaceId: id }))?.path).toBe(
        join("Test-Namespace", "final"),
      );
    });

    it("changes only the label when the placement config is invalid", async () => {
      writeFileSync(
        join(tmpRoot, ".kozane", "config.json"),
        JSON.stringify({ name: "test", taskspace: { defaultDir: "tasks", namespaceDirs: "no" } }),
      );
      _resetWorkspaceRootForTest();

      await PATCH(event(db, namespaceId, taskspaceId, "PATCH", { name: "final" }));

      expect(existsSync(join(tmpRoot, "tasks", "draft", "notes", "a.md"))).toBe(true);
      expect(await getTaskspace({ db, taskspaceId })).toMatchObject({
        name: "final",
        path: join("tasks", "draft"),
      });
    });

    it("changes only the label of a directory that holds another taskspace", async () => {
      await addTaskspace({ db, namespaceId, name: "inner", path: join("tasks", "draft", "inner") });

      await PATCH(event(db, namespaceId, taskspaceId, "PATCH", { name: "final" }));

      expect(existsSync(join(tmpRoot, "tasks", "draft"))).toBe(true);
      expect(await getTaskspace({ db, taskspaceId })).toMatchObject({
        name: "final",
        path: join("tasks", "draft"),
      });
    });

    it("changes only the label of a directory Kozane did not create", async () => {
      // `kozane taskspace create mine --dir src` with `defaultDir` set to `.`.
      useDefaultDir(".");
      mkdirSync(join(tmpRoot, "src"));
      const id = await addTaskspace({ db, namespaceId, name: "mine", path: "src" });
      writeMarker(join(tmpRoot, "src"), id, namespaceId, false);

      const res = await PATCH(event(db, namespaceId, id, "PATCH", { name: "a/b label" }));

      expect(await res.json()).toMatchObject({ name: "a/b label", path: "src" });
      expect(existsSync(join(tmpRoot, "src", TASKSPACE_MARKER_FILE))).toBe(true);
    });

    it("changes only the label when an owned directory is gone", async () => {
      rmSync(join(tmpRoot, "tasks", "draft"), { recursive: true });

      const res = await PATCH(event(db, namespaceId, taskspaceId, "PATCH", { name: "final" }));

      expect(await res.json()).toMatchObject({ name: "final", path: "tasks/draft" });
      expect((await getTaskspace({ db, taskspaceId }))?.name).toBe("final");
      expect(existsSync(join(tmpRoot, "tasks", "final"))).toBe(false);
    });

    it("changes only the label of a symlink at a managed path", async () => {
      mkdirSync(join(tmpRoot, "mine"));
      symlinkSync(join(tmpRoot, "mine"), join(tmpRoot, "tasks", "linked"));
      const id = await addTaskspace({ db, namespaceId, name: "linked", path: "tasks/linked" });

      const res = await PATCH(event(db, namespaceId, id, "PATCH", { name: "renamed" }));

      expect(await res.json()).toMatchObject({ name: "renamed", path: "tasks/linked" });
      expect(lstatSync(join(tmpRoot, "tasks", "linked")).isSymbolicLink()).toBe(true);
      expect(existsSync(join(tmpRoot, "tasks", "renamed"))).toBe(false);
    });
  });

  it.each(["missing", "kept"] as const)(
    "captures the actual HTTP shared deletion with directory %s",
    async (outcome) => {
      if (outcome === "missing") rmSync(join(tmpRoot, "tasks", "draft"), { recursive: true });
      else useDefaultDir("elsewhere");
      const history = await installCapturePrototype(db as unknown as SourceDB),
        hooks = history.hooks("http-remove"),
        original = removalActions.prepareTaskspaceRemovalAction;
      const allocate = vi.fn(() => {
          throw Error("Unexpected allocation");
        }),
        now = vi.fn(() => {
          throw Error("Unexpected clock");
        });
      const recording = {
        id: "http-taskspace-remove",
        bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
        persistence: {
          enter: (tx: SourceTx, entry: Parameters<typeof hooks.enter>[1]) => hooks.enter(tx, entry),
          leave: hooks.leave,
          complete: hooks.complete,
        },
      };
      const spy = vi
        .spyOn(removalActions, "prepareTaskspaceRemovalAction")
        .mockImplementation((options) =>
          original({
            ...options,
            recording: recording as unknown as removalActions.TaskspaceRemovalRecording,
          }),
        );
      try {
        const response = await DELETE(event(db, namespaceId, taskspaceId, "DELETE"));
        expect(await response.json()).toEqual({ ok: true, directory: outcome });
        const runs = await history.runs();
        expect(runs).toHaveLength(1);
        expect(JSON.parse(runs[0].invocation!)).toEqual({
          id: "http-taskspace-remove",
          kind: "taskspaces.remove",
          contractVersion: 3,
          input: { args: { namespaceId, taskspaceId } },
        });
        expect(
          await db.values(
            sql`SELECT taskspace_id FROM taskspace_local WHERE taskspace_id=${taskspaceId}`,
          ),
        ).toHaveLength(1);
        expect(allocate).not.toHaveBeenCalled();
        expect(now).not.toHaveBeenCalled();
        expect(existsSync(join(tmpRoot, "tasks", "draft", "notes", "a.md"))).toBe(
          outcome === "kept",
        );
        await history.verify();
      } finally {
        spy.mockRestore();
      }
    },
  );

  it.each(["kept", "missing", "unchanged"] as const)(
    "captures a label-only HTTP rename with directory %s",
    async (outcome) => {
      if (outcome === "missing") rmSync(join(tmpRoot, "tasks", "draft"), { recursive: true });
      else if (outcome === "kept") useDefaultDir("elsewhere");
      await db.run(
        sql`UPDATE taskspace_local SET last_seen_at=9007199254740993 WHERE taskspace_id=${taskspaceId}`,
      );
      const history = await installCapturePrototype(db as unknown as SourceDB),
        hooks = history.hooks("http-kept-label"),
        original = keptLabels.prepareKeptTaskspaceLabelAction;
      const allocate = vi.fn(() => {
          throw Error("Unexpected allocation");
        }),
        now = vi.fn(() => 1700000000);
      const recording = {
        id: "http-kept-label",
        bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
        persistence: { enter: hooks.enter, leave: hooks.leave, complete: hooks.complete },
      };
      const spy = vi
        .spyOn(keptLabels, "prepareKeptTaskspaceLabelAction")
        .mockImplementation((options) =>
          original({
            ...options,
            recording: recording as unknown as keptLabels.KeptTaskspaceLabelRecording,
          }),
        );
      const name = outcome === "unchanged" ? " draft " : " final ";
      try {
        const response = await PATCH(
          event(db, namespaceId, taskspaceId, "PATCH", { name, ignored: "compatibility" }),
        );
        expect(await response.json()).toEqual({
          id: taskspaceId,
          name: name.trim(),
          path: "tasks/draft",
          pathKind: "workspace_relative",
        });
        const runs = await history.runs();
        expect(runs).toHaveLength(1);
        expect(JSON.parse(runs[0].invocation!)).toEqual({
          id: "http-kept-label",
          kind: "taskspaces.rename",
          contractVersion: 3,
          input: { args: { namespaceId, taskspaceId }, body: { name } },
        });
        expect(
          (
            await db.values(
              sql`SELECT CAST(last_seen_at AS TEXT) FROM taskspace_local WHERE taskspace_id=${taskspaceId}`,
            )
          )[0][0],
        ).toBe("9007199254740993");
        expect(allocate).not.toHaveBeenCalled();
        expect(now).toHaveBeenCalledTimes(1);
        expect(existsSync(join(tmpRoot, "tasks", "draft", "notes", "a.md"))).toBe(
          outcome !== "missing",
        );
        expect(existsSync(join(tmpRoot, "tasks", "final"))).toBe(false);
        await history.verify();
      } finally {
        spy.mockRestore();
      }
    },
  );

  it.each(["success", "publication", "commit"] as const)(
    "captures managed HTTP deletion after disk work with %s",
    async (stage) => {
      await db.run(
        sql`UPDATE taskspace_local SET last_seen_at=9007199254740993 WHERE taskspace_id=${taskspaceId}`,
      );
      if (stage === "commit") {
        await db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
        await db.run(
          sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
        );
      }
      const history = await installCapturePrototype(db as unknown as SourceDB),
        hooks = history.hooks("http-managed-remove"),
        original = managedRemoval.prepareManagedTaskspaceRemovalAction;
      const allocate = vi.fn(() => {
          throw Error("Unexpected allocation");
        }),
        now = vi.fn(() => {
          throw Error("Unexpected clock");
        });
      const recording = {
        id: "http-managed-remove",
        bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
        persistence: {
          enter: async (tx: SourceTx, entry: Parameters<typeof hooks.enter>[1]) => {
            expect(existsSync(join(tmpRoot, "tasks", "draft"))).toBe(false);
            expect((await tx.values(sql`SELECT state FROM local_file_operation`))[0][0]).toBe(
              "pending",
            );
            await hooks.enter(tx, entry);
          },
          leave: hooks.leave,
          complete: async (tx: SourceTx, group: Parameters<typeof hooks.complete>[1]) => {
            expect((await tx.values(sql`SELECT state FROM local_file_operation`))[0][0]).toBe(
              "confirmed",
            );
            await hooks.complete(tx, group);
            if (stage === "publication") throw Error("Refused publication");
            if (stage === "commit") await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
          },
        },
      };
      const spy = vi
        .spyOn(managedRemoval, "prepareManagedTaskspaceRemovalAction")
        .mockImplementation((options) =>
          original({
            ...options,
            recording: recording as unknown as managedRemoval.ManagedTaskspaceRemovalRecording,
          }),
        );
      try {
        const response = DELETE(event(db, namespaceId, taskspaceId, "DELETE"));
        if (stage === "success") {
          expect(await (await response).json()).toEqual({ ok: true, directory: "deleted" });
          const runs = await history.runs();
          expect(runs).toHaveLength(1);
          expect(JSON.parse(runs[0].invocation!)).toEqual({
            id: "http-managed-remove",
            kind: "taskspaces.remove",
            contractVersion: 3,
            input: { args: { namespaceId, taskspaceId } },
          });
          expect(await getTaskspace({ db, taskspaceId })).toBeUndefined();
        } else {
          await expect(response).rejects.toMatchObject({ status: 500 });
          expect(
            await db.values(sql`SELECT id FROM taskspace WHERE id=${taskspaceId}`),
          ).toHaveLength(1);
          expect(await history.runs()).toEqual([]);
        }
        const journal = (
          await db.values(sql`SELECT id,state,confirmed_at FROM local_file_operation`)
        )[0];
        expect(journal[1]).toBe(stage === "success" ? "confirmed" : "pending");
        if (stage !== "success") {
          expect(journal[2]).toBeNull();
          expect((await recoverDirectoryOperation(db, tmpRoot, String(journal[0]))).status).toBe(
            "confirmable",
          );
        }
        expect(existsSync(join(tmpRoot, "tasks", "draft"))).toBe(false);
        expect(
          (
            await db.values(
              sql`SELECT CAST(last_seen_at AS TEXT) FROM taskspace_local WHERE taskspace_id=${taskspaceId}`,
            )
          )[0][0],
        ).toBe("9007199254740993");
        expect(allocate).not.toHaveBeenCalled();
        expect(now).not.toHaveBeenCalled();
        await history.verify();
      } finally {
        spy.mockRestore();
      }
    },
  );

  it.each(["success", "publication", "commit"] as const)(
    "captures managed HTTP rename after disk work with %s",
    async (stage) => {
      await db.run(
        sql`UPDATE taskspace_local SET last_seen_at=9007199254740993 WHERE taskspace_id=${taskspaceId}`,
      );
      if (stage === "commit") {
        await db.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
        await db.run(
          sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
        );
      }
      const history = await installCapturePrototype(db as unknown as SourceDB),
        hooks = history.hooks("http-managed-rename"),
        original = managedRename.prepareManagedTaskspaceRenameAction;
      const allocate = vi.fn(() => {
          throw Error("Unexpected allocation");
        }),
        now = vi.fn(() => 1700000000);
      const recording = {
        id: "http-managed-rename",
        bindings: createActionBindings({ mode: "record", allocateId: allocate, now }),
        persistence: {
          enter: async (tx: SourceTx, entry: Parameters<typeof hooks.enter>[1]) => {
            expect(existsSync(join(tmpRoot, "tasks", "draft"))).toBe(false);
            expect(readFileSync(join(tmpRoot, "tasks", "final", "notes", "a.md"), "utf8")).toBe(
              "a",
            );
            expect((await tx.values(sql`SELECT state FROM local_file_operation`))[0][0]).toBe(
              "pending",
            );
            await hooks.enter(tx, entry);
          },
          leave: hooks.leave,
          complete: async (tx: SourceTx, group: Parameters<typeof hooks.complete>[1]) => {
            expect((await tx.values(sql`SELECT state FROM local_file_operation`))[0][0]).toBe(
              "confirmed",
            );
            expect(
              (
                await tx.values(
                  sql`SELECT path FROM taskspace_local WHERE taskspace_id=${taskspaceId}`,
                )
              )[0][0],
            ).toBe("tasks/final");
            await hooks.complete(tx, group);
            if (stage === "publication") throw Error("Refused rename publication");
            if (stage === "commit") await tx.run(sql`INSERT INTO deferred_child VALUES('absent')`);
          },
        },
      };
      const spy = vi
        .spyOn(managedRename, "prepareManagedTaskspaceRenameAction")
        .mockImplementation((options) =>
          original({
            ...options,
            recording: recording as unknown as managedRename.ManagedTaskspaceRenameRecording,
          }),
        );
      try {
        const response = PATCH(
          event(db, namespaceId, taskspaceId, "PATCH", {
            name: " final ",
            ignored: "compatibility",
          }),
        );
        if (stage === "success") {
          expect(await (await response).json()).toEqual({
            id: taskspaceId,
            name: "final",
            path: "tasks/final",
            pathKind: "workspace_relative",
          });
          const runs = await history.runs();
          expect(runs).toHaveLength(1);
          expect(JSON.parse(runs[0].invocation!)).toEqual({
            id: "http-managed-rename",
            kind: "taskspaces.rename",
            contractVersion: 3,
            input: { args: { namespaceId, taskspaceId }, body: { name: " final " } },
          });
          expect(
            (await db.values(sql`SELECT updated_at FROM taskspace WHERE id=${taskspaceId}`))[0][0],
          ).toBe(1700000000);
        } else {
          await expect(response).rejects.toMatchObject({ status: 500 });
          expect(
            (await db.values(sql`SELECT name FROM taskspace WHERE id=${taskspaceId}`))[0][0],
          ).toBe("draft");
          expect(
            (
              await db.values(
                sql`SELECT path FROM taskspace_local WHERE taskspace_id=${taskspaceId}`,
              )
            )[0][0],
          ).toBe("tasks/draft");
          expect(await history.runs()).toEqual([]);
        }
        const journal = (
          await db.values(sql`SELECT id,state,confirmed_at FROM local_file_operation`)
        )[0];
        expect(journal[1]).toBe(stage === "success" ? "confirmed" : "pending");
        if (stage !== "success") {
          expect(journal[2]).toBeNull();
          expect((await recoverDirectoryOperation(db, tmpRoot, String(journal[0]))).status).toBe(
            "confirmable",
          );
        }
        expect(existsSync(join(tmpRoot, "tasks", "draft"))).toBe(false);
        expect(readFileSync(join(tmpRoot, "tasks", "final", "notes", "a.md"), "utf8")).toBe("a");
        expect(
          (
            await db.values(
              sql`SELECT CAST(last_seen_at AS TEXT) FROM taskspace_local WHERE taskspace_id=${taskspaceId}`,
            )
          )[0][0],
        ).toBe("9007199254740993");
        expect(allocate).not.toHaveBeenCalled();
        expect(now).toHaveBeenCalledTimes(1);
        await history.verify();
      } finally {
        spy.mockRestore();
      }
    },
  );

  describe("DELETE", () => {
    it("deletes the record and its directory", async () => {
      const res = await DELETE(event(db, namespaceId, taskspaceId, "DELETE"));

      expect(await res.json()).toEqual({ ok: true, directory: "deleted" });
      expect(existsSync(join(tmpRoot, "tasks", "draft"))).toBe(false);
      expect(existsSync(join(tmpRoot, "tasks"))).toBe(true);
      expect(await getTaskspace({ db, taskspaceId })).toBeUndefined();
    });

    it("keeps a directory that holds another taskspace", async () => {
      const inner = await addTaskspace({
        db,
        namespaceId,
        name: "inner",
        path: join("tasks", "draft", "inner"),
      });
      mkdirSync(join(tmpRoot, "tasks", "draft", "inner"));
      writeMarker(join(tmpRoot, "tasks", "draft", "inner"), inner, namespaceId);

      const res = await DELETE(event(db, namespaceId, taskspaceId, "DELETE"));

      expect(await res.json()).toEqual({ ok: true, directory: "kept" });
      expect(existsSync(join(tmpRoot, "tasks", "draft", "inner", TASKSPACE_MARKER_FILE))).toBe(
        true,
      );
      expect(await getTaskspace({ db, taskspaceId })).toBeUndefined();
      expect(await getTaskspace({ db, taskspaceId: inner })).toBeDefined();
    });

    it("deletes the record when the directory is already gone", async () => {
      rmSync(join(tmpRoot, "tasks", "draft"), { recursive: true });

      const res = await DELETE(event(db, namespaceId, taskspaceId, "DELETE"));

      expect(await res.json()).toEqual({ ok: true, directory: "missing" });
      expect(await getTaskspace({ db, taskspaceId })).toBeUndefined();
    });

    it("keeps everything when the marker names another taskspace", async () => {
      writeMarker(join(tmpRoot, "tasks", "draft"), "someone-else", namespaceId);

      await expectHttpRejection(
        DELETE(event(db, namespaceId, taskspaceId, "DELETE")),
        409,
        `The directory's .taskspace.json does not name this taskspace, so it was not deleted. Move the directory aside or restore its .taskspace.json (taskspace ID ${taskspaceId}), then delete again.`,
      );
      expect(existsSync(join(tmpRoot, "tasks", "draft", "notes", "a.md"))).toBe(true);
      expect(await getTaskspace({ db, taskspaceId })).toBeDefined();
    });

    it("keeps a directory Kozane did not create, even in the default folder", async () => {
      // `kozane taskspace create mine --dir src` with `defaultDir` set to `.`.
      useDefaultDir(".");
      mkdirSync(join(tmpRoot, "src"));
      writeFileSync(join(tmpRoot, "src", "main.ts"), "code");
      const id = await addTaskspace({ db, namespaceId, name: "mine", path: "src" });
      writeMarker(join(tmpRoot, "src"), id, namespaceId, false);

      const res = await DELETE(event(db, namespaceId, id, "DELETE"));

      expect(await res.json()).toEqual({ ok: true, directory: "kept" });
      expect(readFileSync(join(tmpRoot, "src", "main.ts"), "utf-8")).toBe("code");
      expect(await getTaskspace({ db, taskspaceId: id })).toBeUndefined();
    });

    it("keeps a symlink at a managed path and the directory it points to", async () => {
      mkdirSync(join(tmpRoot, "mine"));
      writeFileSync(join(tmpRoot, "mine", "keep.md"), "keep");
      symlinkSync(join(tmpRoot, "mine"), join(tmpRoot, "tasks", "linked"));
      const id = await addTaskspace({ db, namespaceId, name: "linked", path: "tasks/linked" });

      const res = await DELETE(event(db, namespaceId, id, "DELETE"));

      expect(await res.json()).toEqual({ ok: true, directory: "kept" });
      expect(lstatSync(join(tmpRoot, "tasks", "linked")).isSymbolicLink()).toBe(true);
      expect(readFileSync(join(tmpRoot, "mine", "keep.md"), "utf-8")).toBe("keep");
      expect(await getTaskspace({ db, taskspaceId: id })).toBeUndefined();
    });

    it.skipIf(process.getuid?.() === 0)(
      "keeps the marker when a delete stops partway, so it can be retried",
      async () => {
        const locked = join(tmpRoot, "tasks", "draft", "notes");
        chmodSync(locked, 0o500);
        try {
          await expect(DELETE(event(db, namespaceId, taskspaceId, "DELETE"))).rejects.toThrow();
          expect(existsSync(join(tmpRoot, "tasks", "draft", TASKSPACE_MARKER_FILE))).toBe(true);
          expect(await getTaskspace({ db, taskspaceId })).toBeDefined();
        } finally {
          chmodSync(locked, 0o700);
        }

        const res = await DELETE(event(db, namespaceId, taskspaceId, "DELETE"));
        expect(await res.json()).toEqual({ ok: true, directory: "deleted" });
        expect(existsSync(join(tmpRoot, "tasks", "draft"))).toBe(false);
      },
    );

    it("keeps everything when a managed path has no marker", async () => {
      rmSync(join(tmpRoot, "tasks", "draft", TASKSPACE_MARKER_FILE));

      await expectHttpRejection(
        DELETE(event(db, namespaceId, taskspaceId, "DELETE")),
        409,
        `The directory's .taskspace.json does not name this taskspace, so it was not deleted. Move the directory aside or restore its .taskspace.json (taskspace ID ${taskspaceId}), then delete again.`,
      );
      expect(existsSync(join(tmpRoot, "tasks", "draft", "notes", "a.md"))).toBe(true);
    });

    it("keeps a directory outside the default folder", async () => {
      mkdirSync(join(tmpRoot, "mine"));
      const id = await addTaskspace({ db, namespaceId, name: "mine", path: "mine" });
      writeMarker(join(tmpRoot, "mine"), id, namespaceId);

      const res = await DELETE(event(db, namespaceId, id, "DELETE"));

      expect(await res.json()).toEqual({ ok: true, directory: "kept" });
      expect(existsSync(join(tmpRoot, "mine", TASKSPACE_MARKER_FILE))).toBe(true);
    });

    it("keeps an absolute-path directory", async () => {
      const elsewhere = join(tmpdir(), `kozane-elsewhere-${randomUUID()}`);
      mkdirSync(elsewhere);
      try {
        const id = await addTaskspace({
          db,
          namespaceId,
          name: "away",
          path: elsewhere,
          pathKind: "absolute",
        });
        writeMarker(elsewhere, id, namespaceId);

        const res = await DELETE(event(db, namespaceId, id, "DELETE"));

        expect(await res.json()).toEqual({ ok: true, directory: "kept" });
        expect(readFileSync(join(elsewhere, TASKSPACE_MARKER_FILE), "utf-8")).toContain(id);
      } finally {
        rmSync(elsewhere, { recursive: true, force: true });
      }
    });

    it("404s a taskspace from another namespace", async () => {
      const otherId = await addNamespace({ db, name: "Other" });

      await expectHttpRejection(
        DELETE(event(db, otherId, taskspaceId, "DELETE")),
        404,
        "Taskspace not found",
      );
      expect(existsSync(join(tmpRoot, "tasks", "draft"))).toBe(true);
    });
  });
});
