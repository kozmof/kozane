import * as exactActions from "../../../db/taskspace-exact-creation-action.js";
import { readActionHistoryRoot } from "@kozane/core/actions";
import {
  createDatabaseAdapter,
  withReadTx,
  withTx,
  type DatabaseHandle,
  type Tx,
} from "@kozane/core/database";
import { bindCapturedServiceFixture } from "../../../test-utils/service-action-capture.js";
import * as removalActions from "../../../db/managed-taskspace-removal-action.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  existsSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { sql, type SQL } from "drizzle-orm";
import { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core";
import { createTestDB } from "../../../test-utils/db.js";
import type { DB } from "../../../db/database.js";
import { addNamespace } from "../../../db/api/namespace.js";
import { addScope } from "../../../db/api/scope.js";
import { getAllTaskspaces } from "../../../db/api/taskspace.js";
import {
  cardTable,
  partitionTable,
  layerTable,
  localFileOperationTable,
  taskspaceLocalTable,
} from "../../../db/schema.js";
import { TASKSPACE_MARKER_FILE } from "../../taskspace-marker.js";
import { contentHash, inspectLocalClaim, pendingLocalClaims } from "../local-file-operations.js";
import * as evidence from "../local-file-operations.js";
import * as directories from "../taskspace-directory.js";
import { claimRecordedTaskspace } from "./claim.js";

let db: DB;
let root: string;
let namespaceId: string;
let scopeId: string;
let capture: ReturnType<typeof bindCapturedServiceFixture>;
let edits: string[];
let rejectCommit: ((tx: Tx) => Promise<boolean>) | undefined;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "kozane-claim-journal-"));
  db = await createTestDB(join(root, "database.sqlite"));
  namespaceId = await addNamespace({ db, name: "Namespace" });
  scopeId = await addScope({ db, name: "Scope" });
  edits = [];
  rejectCommit = undefined;
  const base = db;
  db = createDatabaseAdapter(Object.create(base), {
    read: (operation) => withReadTx(base, (tx) => operation(tx as unknown as DatabaseHandle)),
    write: async (operation) => {
      const pending = edits.splice(0);
      if (pending.length)
        await capture.record(async (tx) => {
          for (const statement of pending) await tx.run(sql.raw(statement));
        });
      return withTx(base, async (tx) => {
        const result = await operation(tx);
        if (await rejectCommit?.(tx)) throw Error("Commit refused");
        return result;
      });
    },
  });
  capture = bindCapturedServiceFixture(db);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});
function claim(adoptExisting = false, ownIfCreated = true, shared = false) {
  return claimRecordedTaskspace(
    {
      db,
      namespaceId,
      scopeId,
      name: "Label",
      path: "target",
      pathKind: "workspace_relative",
      lastSeenAt: new Date(123000),
    },
    {
      workspaceRoot: root,
      targetDir: join(root, "target"),
      adoptExisting,
      parentsInside: true,
      ownIfCreated,
    },
    shared ? { name: "Label", scopeId } : undefined,
  );
}
async function operation() {
  const rows = await db.select().from(localFileOperationTable);
  expect(rows).toHaveLength(1);
  return rows[0];
}

it.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true],
])("confirms creation and exact marker hash atomically (adopt=%s, own=%s)", async (adopt, own) => {
  if (adopt) mkdirSync(join(root, "target"));
  const original = directories.claimTaskspaceDirectory;
  let touched = false;
  vi.spyOn(directories, "claimTaskspaceDirectory").mockImplementation((request) => {
    const reader = new DatabaseSync(join(root, "database.sqlite"), { readOnly: true });
    try {
      expect(reader.prepare("SELECT state FROM local_file_operation").get()).toMatchObject({
        state: "pending",
      });
      expect(reader.prepare("SELECT id FROM taskspace").get()).toMatchObject({
        id: request.taskspaceId,
      });
      expect(reader.prepare("SELECT count(*) AS total FROM taskspace_local").get()).toMatchObject({
        total: 0,
      });
    } finally {
      reader.close();
    }
    touched = true;
    return original(request);
  });
  const id = await claim(adopt, own);
  expect(touched).toBe(true);
  const row = await operation();
  expect(row).toMatchObject({ taskspaceId: id, namespaceId, state: "confirmed", error: null });
  expect(row.confirmedAt).toBeInstanceOf(Date);
  expect(JSON.parse(row.intent).markerHashes).toContain(
    contentHash(readFileSync(join(root, "target", TASKSPACE_MARKER_FILE))),
  );
  expect(inspectLocalClaim(row, root)).toBe("matching-marker");
  expect((await getAllTaskspaces({ db }))[0]).toMatchObject({
    id,
    path: "target",
    lastSeenAt: new Date(123000),
  });
  expect(await pendingLocalClaims(db, root)).toEqual({ total: 0, named: [] });
  await capture.record((tx) => tx.run(sql`DELETE FROM taskspace WHERE id=${id}`));
  expect(await operation()).toEqual(row);
});

it("rolls back shared creation and touches no disk when intent cannot commit", async () => {
  beforeIntent(
    sql`CREATE TRIGGER reject_intent BEFORE INSERT ON local_file_operation BEGIN SELECT RAISE(ABORT,'intent failure'); END`,
  );
  await expect(claim()).rejects.toThrow();
  expect(await getAllTaskspaces({ db })).toEqual([]);
  expect(await db.select().from(localFileOperationTable)).toEqual([]);
  expect(existsSync(join(root, "target"))).toBe(false);
});

it.each(["intent", "confirmation"])(
  "retains the correct durable boundary after %s commit failure",
  async (phase) => {
    rejectCommit = async (tx) =>
      (
        await tx.values(
          sql`SELECT 1 FROM local_file_operation WHERE state=${phase === "intent" ? "pending" : "confirmed"} LIMIT 1`,
        )
      ).length > 0;
    await expect(claim()).rejects.toThrow();
    if (phase === "intent") {
      expect(await getAllTaskspaces({ db })).toEqual([]);
      expect(await db.select().from(localFileOperationTable)).toEqual([]);
      expect(existsSync(join(root, "target"))).toBe(false);
    } else {
      expect(await getAllTaskspaces({ db })).toMatchObject([{ path: null }]);
      expect(await operation()).toMatchObject({ state: "pending", confirmedAt: null });
      expect(inspectLocalClaim(await operation(), root)).toBe("matching-marker");
    }
    expect(await capture.marker()).toEqual([]);
  },
);

it("closes a refused claim after compensating shared creation", async () => {
  mkdirSync(join(root, "target"));
  writeFileSync(join(root, "target", "user.txt"), "Keep");
  await expect(claim()).rejects.toMatchObject({ phase: "claim" });
  expect(await getAllTaskspaces({ db })).toEqual([]);
  expect(await operation()).toMatchObject({
    state: "abandoned",
    confirmedAt: null,
    error: expect.any(String),
    abandonReason: expect.stringContaining("already exists"),
  });
  expect((await pendingLocalClaims(db, root)).total).toBe(0);
  expect(readFileSync(join(root, "target", "user.txt"), "utf8")).toBe("Keep");
});

it("retains both errors and pending intent if compensation fails", async () => {
  const prepare = removalActions.prepareManagedTaskspaceRemovalAction;
  vi.spyOn(removalActions, "prepareManagedTaskspaceRemovalAction").mockImplementation((options) =>
    prepare({
      ...options,
      complete: async (tx) => {
        await options.complete(tx);
        throw Error("Compensation refused");
      },
    }),
  );
  mkdirSync(join(root, "target"));
  await expect(claim()).rejects.toMatchObject({
    phase: "claim",
    cause: expect.any(AggregateError),
  });
  expect(await getAllTaskspaces({ db })).toMatchObject([{ path: null }]);
  expect(await operation()).toMatchObject({ state: "pending", confirmedAt: null });
});

it("keeps disk and rolls back attachment when confirmation fails, and inspection never retries", async () => {
  afterDisk(
    sql`CREATE TRIGGER reject_confirmation BEFORE UPDATE ON local_file_operation BEGIN SELECT RAISE(ABORT,'confirmation failure'); END`,
  );
  const spy = vi.spyOn(directories, "claimTaskspaceDirectory");
  await expect(claim()).rejects.toMatchObject({ phase: "attach" });
  const row = await operation();
  expect(row).toMatchObject({ state: "pending", confirmedAt: null });
  expect(await getAllTaskspaces({ db })).toMatchObject([
    { id: row.taskspaceId, path: null, lastSeenAt: null },
  ]);
  const marker = readFileSync(join(root, "target", TASKSPACE_MARKER_FILE));
  for (let i = 0; i < 2; i++)
    expect(await pendingLocalClaims(db, root)).toMatchObject({
      total: 1,
      named: [{ id: row.id, observation: "matching-marker" }],
    });
  expect(spy).toHaveBeenCalledTimes(1);
  expect(readFileSync(join(root, "target", TASKSPACE_MARKER_FILE))).toEqual(marker);
  expect(await operation()).toEqual(row);
});

it("classifies missing, partial, changed and unsafe evidence without modifying disk", async () => {
  await claim();
  const row = await operation();
  const target = join(root, "target");
  const marker = join(target, TASKSPACE_MARKER_FILE);
  writeFileSync(marker, "unrelated");
  expect(inspectLocalClaim(row, root)).toBe("different-marker");
  rmSync(marker);
  expect(inspectLocalClaim(row, root)).toBe("directory-without-marker");
  symlinkSync(join(root, "unrelated"), marker);
  expect(inspectLocalClaim(row, root)).toBe("different-marker");
  rmSync(target, { recursive: true });
  expect(inspectLocalClaim(row, root)).toBe("absent");
  mkdirSync(join(root, "unrelated"));
  symlinkSync(join(root, "unrelated"), target);
  expect(inspectLocalClaim(row, root)).toBe("unsafe-path");
  expect(inspectLocalClaim({ ...row, path: "../escape" }, root)).toBe("unsafe-path");
  expect(inspectLocalClaim({ ...row, intent: "{}" }, root)).toBe("invalid-intent");
  expect(inspectLocalClaim({ ...row, intent: "invalid" }, root)).toBe("invalid-intent");
});

function rawEdit(statement: string) {
  const writer = new DatabaseSync(join(root, "database.sqlite"));
  try {
    writer.exec("PRAGMA foreign_keys=ON");
    writer.exec(statement);
  } finally {
    writer.close();
  }
}

// Commit intervening edits before the next claim or compensation transaction begins.
function edit(statement: string) {
  edits.push(statement);
}
function beforeIntent(statement: SQL) {
  const prepare = exactActions.prepareExactTaskspaceCreationAction;
  vi.spyOn(exactActions, "prepareExactTaskspaceCreationAction").mockImplementation((options) =>
    prepare({
      ...options,
      complete: async (tx, shared) => {
        await tx.run(statement);
        await options.complete(tx, shared);
      },
    }),
  );
}
function beforeErrorRecord(statement: SQL) {
  const prepare = removalActions.prepareManagedTaskspaceRemovalAction;
  vi.spyOn(removalActions, "prepareManagedTaskspaceRemovalAction").mockImplementation((options) =>
    prepare({
      ...options,
      complete: async (tx) => {
        await tx.run(statement);
        await options.complete(tx);
      },
    }),
  );
}
function afterDisk(statement: SQL) {
  const original = directories.claimTaskspaceDirectory;
  vi.spyOn(directories, "claimTaskspaceDirectory").mockImplementation((request) => {
    const result = original(request);
    const query = new SQLiteAsyncDialect().sqlToQuery(statement);
    if (query.params.length) throw Error("Schema probes require literal SQL");
    rawEdit(query.sql);
    return result;
  });
}

it.each(["intent", "created", "error", "deleted"] as const)(
  "rejects changed initial %s evidence before disk work",
  async (field) => {
    const statements = {
      intent: "UPDATE local_file_operation SET intent='{}' WHERE id=NEW.id",
      created: "UPDATE local_file_operation SET created_at=created_at+1 WHERE id=NEW.id",
      error: "UPDATE local_file_operation SET error='Changed' WHERE id=NEW.id",
      deleted: "DELETE FROM local_file_operation WHERE id=NEW.id",
    };
    beforeIntent(
      sql.raw(
        `CREATE TRIGGER change_intent AFTER INSERT ON local_file_operation BEGIN ${statements[field]}; END`,
      ),
    );
    const callback = vi.spyOn(directories, "claimTaskspaceDirectory");
    await expect(claim()).rejects.toThrow("Directory claim intent changed or is missing");
    expect(callback).not.toHaveBeenCalled();
    expect(await getAllTaskspaces({ db })).toEqual([]);
    expect(await db.select().from(localFileOperationTable)).toEqual([]);
    expect(existsSync(join(root, "target"))).toBe(false);
  },
);

it.each(["intent", "created", "path", "state", "time", "deleted"] as const)(
  "rolls back creation attachment when confirmation changes %s evidence",
  async (field) => {
    const statements = {
      intent: "UPDATE local_file_operation SET intent='{}' WHERE id=NEW.id",
      created: "UPDATE local_file_operation SET created_at=created_at+1 WHERE id=NEW.id",
      path: "UPDATE local_file_operation SET path='different' WHERE id=NEW.id",
      state: "UPDATE local_file_operation SET state='pending',confirmed_at=NULL WHERE id=NEW.id",
      time: "UPDATE local_file_operation SET confirmed_at=confirmed_at+1 WHERE id=NEW.id",
      deleted: "DELETE FROM local_file_operation WHERE id=NEW.id",
    };
    afterDisk(
      sql.raw(`CREATE TRIGGER change_confirmation AFTER UPDATE ON local_file_operation
    WHEN NEW.state='confirmed' AND OLD.state='pending' BEGIN ${statements[field]}; END`),
    );
    const callback = vi.spyOn(directories, "claimTaskspaceDirectory");
    await expect(claim()).rejects.toMatchObject({ phase: "attach" });
    expect(callback).toHaveBeenCalledTimes(1);
    expect(await getAllTaskspaces({ db })).toMatchObject([{ name: "Label", path: null }]);
    expect(await db.select().from(taskspaceLocalTable)).toEqual([]);
    const row = await operation();
    expect(row).toMatchObject({ state: "pending", confirmedAt: null, error: null });
    expect(inspectLocalClaim(row, root)).toBe("matching-marker");
  },
);

it.each(["label", "namespace", "attachment", "journal-error", "marker"] as const)(
  "preserves changed %s after disk success instead of publishing attachment",
  async (field) => {
    const original = directories.claimTaskspaceDirectory;
    vi.spyOn(directories, "claimTaskspaceDirectory").mockImplementation((request) => {
      const result = original(request);
      if (field === "label") edit("UPDATE taskspace SET name='Later label'");
      if (field === "namespace") edit("UPDATE taskspace SET namespace_id=NULL");
      if (field === "attachment")
        edit(
          `INSERT INTO taskspace_local(taskspace_id,path,path_kind) VALUES('${request.taskspaceId}','other','workspace_relative')`,
        );
      if (field === "journal-error")
        edit("UPDATE local_file_operation SET error='Separate failure'");
      if (field === "marker")
        writeFileSync(join(root, "target", TASKSPACE_MARKER_FILE), "Newer marker");
      return result;
    });
    await expect(claim()).rejects.toMatchObject({ phase: "attach" });
    expect(await getAllTaskspaces({ db })).toMatchObject([
      {
        name: field === "label" ? "Later label" : "Label",
        namespaceId: field === "namespace" ? null : namespaceId,
        path: field === "attachment" ? "other" : null,
      },
    ]);
    expect(await operation()).toMatchObject({
      state: "pending",
      error: field === "journal-error" ? "Separate failure" : null,
    });
    if (field === "marker")
      expect(readFileSync(join(root, "target", TASKSPACE_MARKER_FILE), "utf8")).toBe(
        "Newer marker",
      );
  },
);

it.each(["label", "attachment", "intent", "error", "timestamp"] as const)(
  "retains changed %s instead of compensating a failed directory claim",
  async (field) => {
    vi.spyOn(directories, "claimTaskspaceDirectory").mockImplementation((request) => {
      if (field === "label") edit("UPDATE taskspace SET name='Later label'");
      if (field === "attachment")
        edit(
          `INSERT INTO taskspace_local(taskspace_id,path,path_kind) VALUES('${request.taskspaceId}','other','workspace_relative')`,
        );
      if (field === "intent") edit("UPDATE local_file_operation SET intent='{}'");
      if (field === "error") edit("UPDATE local_file_operation SET error='Separate failure'");
      if (field === "timestamp") edit("UPDATE taskspace SET updated_at=9007199254740993");
      throw Error("Disk failure");
    });
    await expect(claim()).rejects.toMatchObject({
      phase: "claim",
      cause: expect.any(AggregateError),
    });
    expect((await db.values(sql`SELECT count(*) FROM taskspace`))[0][0]).toBe(1);
    expect(await operation()).toMatchObject({
      state: "pending",
      error: field === "error" ? "Separate failure" : null,
    });
    if (field === "timestamp")
      expect((await db.values(sql`SELECT CAST(updated_at AS TEXT) FROM taskspace`))[0][0]).toBe(
        "9007199254740993",
      );
  },
);

it.each(["intent", "error", "state", "deleted"] as const)(
  "rolls back compensation when error recording changes %s evidence",
  async (field) => {
    const statements = {
      intent: "UPDATE local_file_operation SET intent='{}' WHERE id=NEW.id",
      error: "UPDATE local_file_operation SET error='Different failure' WHERE id=NEW.id",
      state:
        "UPDATE local_file_operation SET state='abandoned',abandoned_at=123,abandon_reason='Reviewed' WHERE id=NEW.id",
      deleted: "DELETE FROM local_file_operation WHERE id=NEW.id",
    };
    beforeErrorRecord(
      sql.raw(`CREATE TRIGGER change_error AFTER UPDATE ON local_file_operation
    WHEN OLD.error IS NULL AND NEW.error IS NOT NULL BEGIN ${statements[field]}; END`),
    );
    mkdirSync(join(root, "target"));
    await expect(claim()).rejects.toMatchObject({
      phase: "claim",
      cause: expect.any(AggregateError),
    });
    expect(await getAllTaskspaces({ db })).toMatchObject([{ name: "Label", path: null }]);
    expect(await operation()).toMatchObject({
      state: "pending",
      intent: expect.not.stringMatching(/^\{\}$/),
      error: null,
    });
  },
);

it("owns creation inputs before its first transaction awaits", async () => {
  const record = {
    db,
    namespaceId,
    scopeId,
    name: "Label",
    path: "target",
    pathKind: "workspace_relative" as const,
    lastSeenAt: new Date(123000),
  };
  const directory = {
    workspaceRoot: root,
    targetDir: join(root, "target"),
    adoptExisting: false,
    parentsInside: true,
    ownIfCreated: true,
  };
  const result = claimRecordedTaskspace(record, directory);
  record.name = "Changed";
  record.lastSeenAt.setTime(999000);
  directory.targetDir = join(root, "changed");
  directory.ownIfCreated = false;
  await result;
  expect(await getAllTaskspaces({ db })).toMatchObject([
    { name: "Label", path: "target", lastSeenAt: new Date(123000) },
  ]);
  expect(inspectLocalClaim(await operation(), root)).toBe("matching-marker");
  expect(existsSync(join(root, "changed"))).toBe(false);
});

it("retains a card linked during a failed directory claim", async () => {
  await db.insert(partitionTable).values({ id: "p", namespaceId, name: "Inbox", isDefault: true });
  await db.insert(layerTable).values({ id: "l", namespaceId, name: "Base", isDefault: true });
  await db
    .insert(cardTable)
    .values({ id: "card", partitionId: "p", layerId: "l", content: "Linked later" });
  vi.spyOn(directories, "claimTaskspaceDirectory").mockImplementation((request) => {
    edit(`UPDATE card SET taskspace_id='${request.taskspaceId}' WHERE id='card'`);
    throw Error("Disk failure");
  });
  await expect(claim()).rejects.toMatchObject({
    phase: "claim",
    cause: expect.any(AggregateError),
  });
  const row = await operation();
  expect(await getAllTaskspaces({ db })).toMatchObject([{ id: row.taskspaceId, path: null }]);
  expect((await db.select().from(cardTable))[0].taskspaceId).toBe(row.taskspaceId);
  expect(row.error).toBeNull();
});

it("records the failure when namespace deletion already removed the new shared identity", async () => {
  const failure = Error("Disk failure");
  vi.spyOn(directories, "claimTaskspaceDirectory").mockImplementation(() => {
    edit(`DELETE FROM namespace WHERE id='${namespaceId}'`);
    throw failure;
  });
  await expect(claim()).rejects.toMatchObject({ phase: "claim", cause: failure });
  expect(await getAllTaskspaces({ db })).toEqual([]);
  expect(await operation()).toMatchObject({ state: "pending", error: String(failure) });
});

it.each(["label", "path", "observation"] as const)(
  "rolls back attachment if a confirmation trigger changes final %s state",
  async (field) => {
    const statement = {
      label: "UPDATE taskspace SET name='Changed'",
      path: "UPDATE taskspace_local SET path='different'",
      observation: "UPDATE taskspace_local SET last_seen_at=NULL",
    };
    afterDisk(
      sql.raw(`CREATE TRIGGER change_confirmation AFTER UPDATE ON local_file_operation
    WHEN NEW.state='confirmed' AND OLD.state='pending' BEGIN ${statement[field]}; END`),
    );
    await expect(claim()).rejects.toMatchObject({ phase: "attach" });
    expect(await getAllTaskspaces({ db })).toMatchObject([
      { name: "Label", path: null, lastSeenAt: null },
    ]);
    expect(await operation()).toMatchObject({ state: "pending", error: null });
  },
);

it("rolls back compensation if error recording recreates the shared identity", async () => {
  beforeErrorRecord(sql`CREATE TRIGGER recreate_claim AFTER UPDATE ON local_file_operation
    WHEN OLD.error IS NULL AND NEW.error IS NOT NULL BEGIN
      INSERT INTO taskspace(id,namespace_id,name,created_at,updated_at) VALUES(NEW.taskspace_id,NEW.namespace_id,'Recreated',1,2);
    END`);
  mkdirSync(join(root, "target"));
  await expect(claim()).rejects.toMatchObject({
    phase: "claim",
    cause: expect.any(AggregateError),
  });
  expect(await getAllTaskspaces({ db })).toMatchObject([{ name: "Label", path: null }]);
  expect(await operation()).toMatchObject({ state: "pending", error: null });
});

it("preserves a marker changed during database confirmation without publishing the attachment", async () => {
  const observe = evidence.inspectLocalClaim;
  let observations = 0;
  vi.spyOn(evidence, "inspectLocalClaim").mockImplementation((...args) => {
    const result = observe(...args);
    if (++observations === 1)
      writeFileSync(join(root, "target", TASKSPACE_MARKER_FILE), "Newer marker");
    return result;
  });
  await expect(claim()).rejects.toMatchObject({ phase: "attach" });
  expect(await getAllTaskspaces({ db })).toMatchObject([{ path: null }]);
  expect(await operation()).toMatchObject({ state: "pending", error: null });
  expect(readFileSync(join(root, "target", TASKSPACE_MARKER_FILE), "utf8")).toBe("Newer marker");
});

it("refuses invalid observation dates before shared creation or disk work", async () => {
  await expect(
    claimRecordedTaskspace(
      {
        db,
        namespaceId,
        name: "Label",
        path: "target",
        pathKind: "workspace_relative",
        lastSeenAt: new Date(NaN),
      },
      {
        workspaceRoot: root,
        targetDir: join(root, "target"),
        adoptExisting: false,
        parentsInside: true,
        ownIfCreated: true,
      },
    ),
  ).rejects.toThrow("timestamp");
  expect(await getAllTaskspaces({ db })).toEqual([]);
  expect(await db.select().from(localFileOperationTable)).toEqual([]);
  expect(existsSync(join(root, "target"))).toBe(false);
});
it.each(["linked", "renamed", "namespace"] as const)(
  "preserves concurrent %s state during action-based claim compensation",
  async (changed) => {
    await db
      .insert(partitionTable)
      .values({ id: "p", namespaceId, name: "Inbox", isDefault: true });
    await db.insert(layerTable).values({ id: "l", namespaceId, name: "Base", isDefault: true });
    const compensation = vi.spyOn(removalActions, "prepareManagedTaskspaceRemovalAction");
    vi.spyOn(directories, "claimTaskspaceDirectory").mockImplementation((request) => {
      if (changed === "linked")
        edit(
          `INSERT INTO card(id,partition_id,layer_id,content,taskspace_id,created_at,updated_at) VALUES('linked','p','l','Linked','${request.taskspaceId}',123,123)`,
        );
      else if (changed === "renamed")
        edit(`UPDATE taskspace SET name='Later label' WHERE id='${request.taskspaceId}'`);
      else edit(`DELETE FROM namespace WHERE id='${namespaceId}'`);
      throw Error("Simulated claim failure");
    });
    await expect(claim(false, true, true)).rejects.toMatchObject({ phase: "claim" });
    const journal = await operation();
    expect(journal.state).toBe("pending");
    expect(await db.select().from(taskspaceLocalTable)).toEqual([]);
    if (changed === "namespace") {
      expect(await db.values(sql`SELECT id FROM taskspace`)).toEqual([]);
      expect(journal.error).toContain("Simulated claim failure");
      expect(compensation).not.toHaveBeenCalled();
    } else {
      expect(await db.values(sql`SELECT id FROM taskspace`)).toHaveLength(1);
      expect(journal.error).toBeNull();
      if (changed === "linked")
        expect((await db.select().from(cardTable))[0].taskspaceId).toBe(journal.taskspaceId);
      else expect((await db.values(sql`SELECT name FROM taskspace`))[0][0]).toBe("Later label");
    }
    await capture.verify();
  },
);
it("records local failure evidence if the identity disappears before its compensation action", async () => {
  const original = removalActions.prepareManagedTaskspaceRemovalAction;
  vi.spyOn(removalActions, "prepareManagedTaskspaceRemovalAction").mockImplementation((options) => {
    const execute = original(options);
    return async () => {
      await capture.record((tx) =>
        tx.run(sql`DELETE FROM taskspace WHERE id=${options.taskspaceId}`),
      );
      return execute();
    };
  });
  vi.spyOn(directories, "claimTaskspaceDirectory").mockImplementation(() => {
    throw Error("Simulated claim failure");
  });
  await expect(claim(false, true, true)).rejects.toMatchObject({ phase: "claim" });
  expect(await db.values(sql`SELECT id FROM taskspace`)).toEqual([]);
  expect((await operation()).error).toContain("Simulated claim failure");
  await capture.verify();
});
it.each(
  [" Exact label ", "", "label/only"].flatMap((name) =>
    [false, true].flatMap((implicit) =>
      [false, true].map((scoped) => ({ name, implicit, scoped })),
    ),
  ),
)("captures exact claim %j before disk work", async ({ name, implicit, scoped }) => {
  await capture.initialize();
  vi.spyOn(Date, "now").mockReturnValue(0);
  const selectedScope = scoped ? scopeId : null;
  capture.publication.run = async (tx) => {
    expect(existsSync(join(root, "target"))).toBe(false);
    expect((await tx.values(sql`SELECT state FROM local_file_operation`))[0][0]).toBe("pending");
  };
  const id = await claimRecordedTaskspace(
    {
      db,
      namespaceId,
      ...(scoped ? { scopeId } : {}),
      name,
      path: "target",
      pathKind: "workspace_relative",
      lastSeenAt: new Date(123000),
    },
    {
      workspaceRoot: root,
      targetDir: join(root, "target"),
      adoptExisting: true,
      parentsInside: true,
      ownIfCreated: false,
    },
    implicit ? undefined : { name, scopeId: selectedScope, exact: true },
  );
  expect(id).toMatch(/^[0-9a-f-]{14}7/);
  const shared = (
    await db.values(sql`SELECT name,scope_id,created_at,updated_at FROM taskspace WHERE id=${id}`)
  )[0];
  expect([shared[0], shared[1], shared[2], shared[3]]).toEqual([name, selectedScope, 0, 0]);
  expect(capture.groups).toHaveLength(1);
  const group = capture.groups[0];
  expect(group.invocation).toEqual({
    id: group.invocation.id,
    kind: "taskspaces.createExact",
    contractVersion: 1,
    input: { args: { namespaceId }, body: { name, scopeId: selectedScope } },
  });
  expect(Object.values(group.generated)).toEqual(
    expect.arrayContaining([
      { type: "entity-id", value: id },
      { type: "clock", value: 0 },
    ]),
  );
  expect(Object.values(group.generated)).toHaveLength(2);
  expect(await readActionHistoryRoot(db, group.invocation.id)).not.toBeNull();
  expect((await operation()).state).toBe("confirmed");
  expect(
    JSON.parse(readFileSync(join(root, "target", TASKSPACE_MARKER_FILE), "utf8")).taskspaceId,
  ).toBe(id);
  await capture.verify();
});
it.each([false, true])(
  "captures exact creation and guarded compensation (implicit=%s)",
  async (implicit) => {
    const name = " Exact ";
    vi.spyOn(directories, "claimTaskspaceDirectory").mockImplementation(() => {
      throw Error("Simulated exact claim failure");
    });
    await expect(
      claimRecordedTaskspace(
        { db, namespaceId, name, path: "target", pathKind: "workspace_relative" },
        {
          workspaceRoot: root,
          targetDir: join(root, "target"),
          adoptExisting: true,
          parentsInside: true,
          ownIfCreated: false,
        },
        implicit ? undefined : { name, scopeId: null, exact: true },
      ),
    ).rejects.toMatchObject({ phase: "claim" });
    expect(await db.values(sql`SELECT id FROM taskspace`)).toEqual([]);
    expect((await operation()).error).toContain("Simulated exact claim failure");
    expect(capture.groups.map(({ invocation }) => invocation.contractVersion)).toEqual([1, 1]);
    expect(capture.groups[1].generated).toEqual({});
    await capture.verify();
  },
);
it.each(["creation", "compensation"] as const)(
  "rolls back %s publication for claims without creation options",
  async (stage) => {
    capture.publication.run = async (tx) => {
      const kind = (
        await tx.values(
          sql`SELECT kind FROM action WHERE parent_id IS NULL ORDER BY seq DESC LIMIT 1`,
        )
      )[0][0];
      if ((kind === "taskspaces.createExact" ? "creation" : "compensation") === stage)
        throw Error("Capture publication refused");
    };
    const disk = vi.spyOn(directories, "claimTaskspaceDirectory").mockImplementation(() => {
      throw Error("Directory refused");
    });
    await expect(claim()).rejects.toThrow();
    if (stage === "creation") {
      expect(capture.groups).toEqual([]);
      expect(await db.values(sql`SELECT id FROM taskspace`)).toEqual([]);
      expect(await db.values(sql`SELECT id FROM local_file_operation`)).toEqual([]);
      expect(disk).not.toHaveBeenCalled();
    } else {
      expect(capture.groups).toHaveLength(1);
      expect(capture.groups[0].invocation.contractVersion).toBe(1);
      const id = (capture.groups[0].result as { id: string }).id;
      expect((await db.values(sql`SELECT id FROM taskspace`))[0][0]).toBe(id);
      expect(await operation()).toMatchObject({ taskspaceId: id, state: "pending", error: null });
      expect(disk).toHaveBeenCalledTimes(1);
    }
    expect(await db.values(sql`SELECT taskspace_id FROM taskspace_local`)).toEqual([]);
    expect(existsSync(join(root, "target"))).toBe(false);
    await capture.verify();
  },
);

it("refuses a path through a symlink before recording or creating anything", async () => {
  mkdirSync(join(root, "real"));
  symlinkSync(join(root, "real"), join(root, "link"));
  await expect(
    claimRecordedTaskspace(
      { db, namespaceId, name: "Label", path: "link/target", pathKind: "workspace_relative" },
      {
        workspaceRoot: root,
        targetDir: join(root, "link", "target"),
        adoptExisting: false,
        parentsInside: true,
        ownIfCreated: true,
      },
    ),
  ).rejects.toThrow("must not pass through a symlink");
  expect(await getAllTaskspaces({ db })).toEqual([]);
  expect(await db.select().from(localFileOperationTable)).toEqual([]);
  expect(existsSync(join(root, "real", "target"))).toBe(false);
});
