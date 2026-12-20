import { recoverDirectoryOperation } from "../../../../../lib/server/taskspace-service/recover-directory.js";
import { readActionHistoryRoot } from "@kozane/core/actions";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
} from "@kozane/core/database";
import { bindCapturedServiceFixture } from "../../../../../test-utils/service-action-capture.js";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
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
import { DELETE } from "./+server.js";
import * as taskspaceRoute from "./+server.js";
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
  let capture: ReturnType<typeof bindCapturedServiceFixture>;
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
    capture = bindCapturedServiceFixture(db);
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

  describe.each(["DELETE"] as const)("%s observation isolation", (method) => {
    async function mutate() {
      return DELETE(event(db, namespaceId, taskspaceId, method));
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
      const response = await mutate();
      expect(await response.json()).toEqual({ ok: true, directory: "deleted" });
      expect(await observations()).toEqual(before);
      expect(existsSync(join(tmpRoot, "tasks", "draft"))).toBe(false);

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
      expect(await response.json()).toEqual({ ok: true, directory: "kept" });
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
        DELETE(event(db, otherNamespace, taskspaceId, method)),
        404,
        "Taskspace not found",
      );
      expect(readFileSync(join(tmpRoot, "tasks", "draft", "notes", "a.md"), "utf8")).toBe("a");
      expect(await db.values(sql`SELECT id FROM local_file_operation`)).toEqual([]);
    });
  });

  it.each(["missing", "kept"] as const)(
    "captures the actual HTTP shared deletion with directory %s",
    async (outcome) => {
      if (outcome === "missing") rmSync(join(tmpRoot, "tasks", "draft"), { recursive: true });
      else useDefaultDir("elsewhere");
      const response = await DELETE(event(db, namespaceId, taskspaceId, "DELETE"));
      expect(await response.json()).toEqual({ ok: true, directory: outcome });
      expect(capture.groups).toHaveLength(1);
      const group = capture.groups[0];
      expect(group.invocation).toEqual({
        id: group.invocation.id,
        kind: "taskspaces.remove",
        contractVersion: 3,
        input: { args: { namespaceId, taskspaceId } },
      });
      expect(group.generated).toEqual({});
      expect(await readActionHistoryRoot(db, group.invocation.id)).not.toBeNull();
      expect(
        await db.values(
          sql`SELECT taskspace_id FROM taskspace_local WHERE taskspace_id=${taskspaceId}`,
        ),
      ).toHaveLength(1);
      expect(existsSync(join(tmpRoot, "tasks", "draft", "notes", "a.md"))).toBe(outcome === "kept");
      await capture.verify();
    },
  );

  it.each(["success", "publication", "commit"] as const)(
    "captures managed HTTP deletion after disk work with %s",
    async (stage) => {
      await db.run(
        sql`UPDATE taskspace_local SET last_seen_at=9007199254740993 WHERE taskspace_id=${taskspaceId}`,
      );
      let connection = db,
        history = capture;
      if (stage === "commit") {
        connection = createDatabaseAdapter(Object.create(db), {
          read: (operation) => withReadTx(db, (tx) => operation(tx as unknown as DatabaseHandle)),
          write: (operation) =>
            withTx(db, async (tx) => {
              const result = await operation(tx);
              if ((await tx.values(sql`SELECT 1 FROM action_effect_set LIMIT 1`)).length)
                throw Error("Refused root commit");
              return result;
            }),
        });
        history = bindCapturedServiceFixture(connection);
      }
      await history.initialize();
      history.after.enter = async (tx) => {
        expect(existsSync(join(tmpRoot, "tasks", "draft"))).toBe(false);
        expect((await tx.values(sql`SELECT state FROM local_file_operation`))[0][0]).toBe(
          "pending",
        );
      };
      history.publication.run = async (tx) => {
        expect((await tx.values(sql`SELECT state FROM local_file_operation`))[0][0]).toBe(
          "confirmed",
        );
        if (stage === "publication") throw Error("Refused publication");
      };
      const response = DELETE(event(connection, namespaceId, taskspaceId, "DELETE"));
      if (stage === "success") {
        expect(await (await response).json()).toEqual({ ok: true, directory: "deleted" });
        expect(history.groups).toHaveLength(1);
        const group = history.groups[0];
        expect(group.invocation).toEqual({
          id: group.invocation.id,
          kind: "taskspaces.remove",
          contractVersion: 3,
          input: { args: { namespaceId, taskspaceId } },
        });
        expect(group.generated).toEqual({});
        expect(await readActionHistoryRoot(db, group.invocation.id)).not.toBeNull();
        expect(await getTaskspace({ db, taskspaceId })).toBeUndefined();
      } else {
        await expect(response).rejects.toMatchObject({ status: 500 });
        expect(await db.values(sql`SELECT id FROM taskspace WHERE id=${taskspaceId}`)).toHaveLength(
          1,
        );
        expect(await db.values(sql`SELECT 1 FROM action`)).toEqual([]);
        expect(history.groups).toEqual([]);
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
      expect(await history.marker()).toEqual([]);
      await history.verify();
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

it("does not expose the combined label and directory rename endpoint", () => {
  expect(taskspaceRoute).not.toHaveProperty("PATCH");
});
