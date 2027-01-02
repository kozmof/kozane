import { afterEach, describe, expect, it, vi } from "vitest";
import { cards } from "@kozane/core/services";
import { enrollEmptyActionWorkspace } from "@kozane/core/actions";
import { stageActionWorkspaceInitialization } from "@kozane/core/recovery";
import type { DB as SourceDB } from "../../../../core/src/database.js";
import * as handlers from "../../../../core/src/services/internal/cards.js";
import type { DB } from "../../db/database.js";
import { createServiceContext } from "../../db/database.js";
import { createNamespace } from "../../db/api/namespace.js";
import { getDefaultPartition } from "../../db/api/partition.js";
import * as uploads from "../../db/api/image-upload.js";
import {
  bindServiceActionHost,
  rememberServiceWorkspaceFile,
} from "../../db/service-action-host.js";
import * as applicationCards from "../../services/cards.js";
import { createTestDB } from "../../test-utils/db.js";
import { seedCard, updateFixtureCard } from "../../test-utils/card-fixture.js";
import {
  captureHistoryWriterState,
  originHistoryWriterFixture,
} from "../../test-utils/action-history-writer.js";

const identity = { workspaceId: "workspace", deviceId: "device", epochId: "epoch" };
const context = createServiceContext();
const state = (db: DB | SourceDB) => captureHistoryWriterState(db as unknown as SourceDB);
const bind = (db: DB) =>
  bindServiceActionHost(db, async () => {
    throw Error("Host must not run");
  });
afterEach(() => vi.restoreAllMocks());

it("exposes no transaction handlers from the public or application card service", () => {
  for (const service of [cards, applicationCards])
    expect(Object.keys(service).filter((name) => name.endsWith("InTx"))).toEqual([]);
});

describe.each(["create", "update"] as const)("%s fixture admission", (operation) => {
  const run = (db: DB) =>
    operation === "create"
      ? seedCard(db, context, "missing", { partitionId: "missing", content: "Fixture" })
      : updateFixtureCard(db, context, "missing", "missing", { content: "Fixture" });
  const handler = () =>
    operation === "create" ? vi.spyOn(handlers, "createInTx") : vi.spyOn(handlers, "updateInTx");

  it.each(["host", "workspace"] as const)(
    "refuses a bound %s before invoking the handler",
    async (binding) => {
      const db = await createTestDB();
      if (binding === "host") bind(db);
      else {
        const fileIdentity = { dev: 1n, ino: 2n, birthtimeNs: 3n };
        rememberServiceWorkspaceFile(db, {
          root: "/unused-fixture",
          managed: "/unused-fixture/.kozane",
          path: "/unused-fixture/.kozane/kozane.db",
          rootIdentity: fileIdentity,
          managedIdentity: fileIdentity,
          fileIdentity,
        });
      }
      const before = await state(db),
        called = handler(),
        completion = vi.spyOn(uploads, "completeImageUploadsInTx");
      await expect(run(db)).rejects.toThrow("unbound database");
      expect(called).not.toHaveBeenCalled();
      expect(completion).not.toHaveBeenCalled();
      expect(await state(db)).toEqual(before);
    },
  );

  it.each(["enrollment", "initialization", "history"] as const)(
    "refuses %s before validation or upload completion",
    async (authority) => {
      let db: DB;
      if (authority === "history") {
        const f = await originHistoryWriterFixture();
        await f.run({ capture: true });
        db = f.db as unknown as DB;
      } else {
        db = await createTestDB();
        if (authority === "enrollment") await enrollEmptyActionWorkspace(db, identity);
        else
          await stageActionWorkspaceInitialization(
            db,
            { id: "initialize", identity },
            { version: 1, entries: [] },
          );
      }
      const before = await state(db),
        called = handler(),
        completion = vi.spyOn(uploads, "completeImageUploadsInTx");
      await expect(run(db)).rejects.toThrow("without recorded history or recovery authority");
      expect(called).not.toHaveBeenCalled();
      expect(completion).not.toHaveBeenCalled();
      expect(await state(db)).toEqual(before);
    },
  );

  it.each(["handler", "completion"] as const)(
    "rolls back when a host appears during %s",
    async (point) => {
      const db = await createTestDB();
      const namespaceId = await createNamespace({ db, name: "Fixture" });
      const partition = await getDefaultPartition({ db, namespaceId });
      const existing = await seedCard(db, context, namespaceId, {
        partitionId: partition!.id,
        content: "Before",
      });
      const before = await state(db);
      const complete = uploads.completeImageUploadsInTx;
      const completion = vi.spyOn(uploads, "completeImageUploadsInTx");
      if (point === "completion")
        completion.mockImplementation(async (tx) => {
          await complete(tx);
          bind(db);
        });
      else if (operation === "create") {
        const create = handlers.createInTx;
        vi.spyOn(handlers, "createInTx").mockImplementation(async (...args) => {
          const result = await create(...args);
          bind(db);
          return result;
        });
      } else {
        const update = handlers.updateInTx;
        vi.spyOn(handlers, "updateInTx").mockImplementation(async (...args) => {
          const result = await update(...args);
          bind(db);
          return result;
        });
      }
      await expect(
        operation === "create"
          ? seedCard(db, context, namespaceId, { partitionId: partition!.id, content: "After" })
          : updateFixtureCard(db, context, namespaceId, existing.id, { content: "After" }),
      ).rejects.toThrow("unbound database");
      expect(completion).toHaveBeenCalledTimes(point === "completion" ? 1 : 0);
      expect(await state(db)).toEqual(before);
    },
  );
});
