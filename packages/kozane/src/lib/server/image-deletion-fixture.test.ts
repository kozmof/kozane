import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { DB as SourceDB } from "../../../../core/src/database.js";
import type { DB } from "../../db/database.js";
import { enrollEmptyActionWorkspace } from "@kozane/core/actions";
import { stageActionWorkspaceInitialization } from "@kozane/core/recovery";
import { createTestDB } from "../../test-utils/db.js";
import {
  captureHistoryWriterState,
  originHistoryWriterFixture,
} from "../../test-utils/action-history-writer.js";
import { withUnrecordedImageDeletionFixture } from "../../test-utils/image-deletion-fixture.js";
import {
  bindServiceActionHost,
  rememberServiceWorkspaceFile,
} from "../../db/service-action-host.js";
import * as imageAssets from "./image-assets.js";

const identity = { workspaceId: "workspace", deviceId: "device", epochId: "epoch" };
const directories: string[] = [];
// Source fixtures and packaged adapters share the same runtime module in Vitest.
const state = (db: DB | SourceDB) => captureHistoryWriterState(db as unknown as SourceDB);
async function unusedRoot() {
  const directory = await mkdtemp(join(tmpdir(), "kozane-deletion-fixture-"));
  directories.push(directory);
  return join(directory, "untouched");
}
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

it("does not expose the uncaptured deletion wrapper from the production module", () => {
  expect(Object.hasOwn(imageAssets, "withImageDeletion")).toBe(false);
});

it.each(["host", "workspace"])(
  "refuses fixture deletion on a database with a bound %s before invoking its callback",
  async (binding) => {
    const db = await createTestDB(),
      root = await unusedRoot();
    if (binding === "host")
      bindServiceActionHost(db, async () => {
        throw Error("Host must not run");
      });
    else {
      const fileIdentity = { dev: 1n, ino: 2n, birthtimeNs: 3n };
      rememberServiceWorkspaceFile(db, {
        path: join(root, ".kozane", "kozane.db"),
        root,
        managed: join(root, ".kozane"),
        fileIdentity,
        rootIdentity: fileIdentity,
        managedIdentity: fileIdentity,
      });
    }
    const before = await state(db),
      work = vi.fn();
    await expect(withUnrecordedImageDeletionFixture(root, db, work)).rejects.toThrow(
      "unbound database",
    );
    expect(work).not.toHaveBeenCalled();
    expect(await state(db)).toEqual(before);
    expect(existsSync(root)).toBe(false);
  },
);

it.each(["enrollment", "initialization"])(
  "refuses fixture deletion after production %s without touching SQL or files",
  async (authority) => {
    const db = await createTestDB(),
      root = await unusedRoot();
    if (authority === "enrollment") await enrollEmptyActionWorkspace(db, identity);
    else
      await stageActionWorkspaceInitialization(
        db,
        { id: "initialize", identity },
        { version: 1, entries: [] },
      );
    const before = await state(db),
      work = vi.fn();
    await expect(withUnrecordedImageDeletionFixture(root, db, work)).rejects.toThrow(
      "without recorded history or recovery authority",
    );
    expect(work).not.toHaveBeenCalled();
    expect(await state(db)).toEqual(before);
    expect(existsSync(root)).toBe(false);
  },
);

it("refuses fixture deletion on retained action history without enrollment", async () => {
  const f = await originHistoryWriterFixture(),
    root = await unusedRoot();
  await f.run({ capture: true });
  const before = await state(f.db),
    work = vi.fn();
  await expect(
    withUnrecordedImageDeletionFixture(root, f.db as unknown as DB, work),
  ).rejects.toThrow("without recorded history or recovery authority");
  expect(work).not.toHaveBeenCalled();
  expect(await state(f.db)).toEqual(before);
  expect(existsSync(root)).toBe(false);
});

it("rolls back fixture writes when a host is installed during the callback", async () => {
  const db = await createTestDB(),
    root = await unusedRoot();
  const before = await state(db);
  await expect(
    withUnrecordedImageDeletionFixture(root, db, async (tx) => {
      await tx.run(sql`INSERT INTO namespace(id,name) VALUES('uncommitted','Fixture')`);
      bindServiceActionHost(db, async () => {
        throw Error("Host must not run");
      });
    }),
  ).rejects.toThrow("unbound database");
  expect(await state(db)).toEqual(before);
  expect(existsSync(root)).toBe(false);
});
