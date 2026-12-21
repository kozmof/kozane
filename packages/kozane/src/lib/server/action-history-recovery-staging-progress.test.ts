import {
  root,
  fixture,
  recoveryState,
  recoveryFiles,
} from "../../test-utils/action-history-recovery-staging.js";
import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createClient } from "@libsql/client";
import { sql } from "drizzle-orm";
import { createDatabaseAdapter, withReadTx, type DatabaseHandle } from "@kozane/core/database";
import * as artifacts from "./staged-recovery-bundle.js";
import * as payloadFiles from "./recovery-payload-files.js";
import { stageRegisteredActionHistoryRecoveryBundle as stage } from "./action-history-recovery-staging.js";
import {
  installStagedRecoveryActionHistory,
  installStagedRecoveryMaterialization,
  blockStagedRecoveryWrites,
  activateStagedRecoveryEpoch,
} from "./recovery-action-history-installation.js";

it.each(["complete", "shared-only"] as const)(
  "inspects staged %s activation progress from files without writers or validation allocation",
  async (mode) => {
    const f = await fixture(mode);
    const staged = await stage(f.options);
    await fs.rename(join(f.sourceRoot, ".kozane"), join(f.sourceRoot, "offline"));
    const entry = staged.bundle.index.manifest.entries[0];
    const archive = join(f.destinationRoot, ".kozane/assets/images/.retained");
    await fs.mkdir(archive);
    await fs.rename(
      join(f.destinationRoot, entry.name),
      join(archive, entry.name.split("/").pop()!),
    );
    const files = await recoveryFiles(f.destinationRoot);
    const options = { ...f.options, db: f.destination, root: f.destinationRoot };
    let reads = 0;
    const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
      read: (work) => {
        reads++;
        return withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle));
      },
      write: async () => {
        throw Error("Staged progress inspection attempted a write");
      },
    });
    const check = async (phase: string) => {
      const before = await recoveryState(f.destinationRoot);
      const allocations = f.validate.mock.calls.length;
      const previousReads = reads;
      const progress = await artifacts.inspectStagedRecoveryActivationProgress({ ...options, db });
      expect(progress.phase).toBe(phase);
      expect(progress.destinationIdentity).toEqual(options.destinationExpected);
      expect(progress.selection.effectSets.map((set) => set.id)).toEqual(["later"]);
      expect(Object.isFrozen(progress)).toBe(true);
      expect(reads).toBe(previousReads + 1);
      expect(f.validate).toHaveBeenCalledTimes(allocations);
      expect(await recoveryState(f.destinationRoot)).toEqual(before);
      expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
    };
    await check("staged");
    await installStagedRecoveryActionHistory(options);
    await check("history");
    await installStagedRecoveryMaterialization(options);
    await check("materialization");
    await blockStagedRecoveryWrites(options);
    await check("blocked");
    await activateStagedRecoveryEpoch(options);
    await check("active");
  },
  120_000,
);
it("owns staged progress options before asynchronous file and SQL reads", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  const before = await recoveryState(f.destinationRoot);
  const files = await recoveryFiles(f.destinationRoot);
  const options = {
    ...f.options,
    db: f.destination,
    root: f.destinationRoot,
    expected: { ...f.options.expected },
    destinationExpected: { ...f.options.destinationExpected },
  };
  let reads = 0;
  const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
    read: (work) => {
      reads++;
      options.root = join(root, "redirected");
      options.mode = "complete";
      options.maxBytes = 1;
      options.expected.deviceId = "changed";
      options.destinationExpected.deviceId = "changed";
      options.checkpoint = { ...options.checkpoint, sha256: "f".repeat(64) };
      return withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle));
    },
    write: async () => {
      throw Error("Staged progress inspection attempted a write");
    },
  });
  const allocations = f.validate.mock.calls.length;
  options.db = db;
  expect((await artifacts.inspectStagedRecoveryActivationProgress(options)).phase).toBe("staged");
  expect(reads).toBe(1);
  expect(f.validate).toHaveBeenCalledTimes(allocations);
  expect(await recoveryState(f.destinationRoot)).toEqual(before);
  expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
}, 120_000);
it("refuses every staged progress artifact and read limit before SQL without consuming temporary evidence", async () => {
  const f = await fixture("shared-only");
  await stage(f.options);
  const before = await recoveryState(f.destinationRoot);
  const read = vi.fn(async () => {
    throw Error("Unexpected SQL read");
  });
  const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
    read,
    write: async () => {
      throw Error("Unexpected SQL write");
    },
  });
  const options = { ...f.options, db, root: f.destinationRoot };
  for (const name of [
    "localMaxBytes",
    "sharedMaxBytes",
    "executionMaxBytes",
    "actionMaxBytes",
    "actionArchiveMaxBytes",
    "runArchiveMaxBytes",
    "assetMaxBytes",
    "runAssetMaxBytes",
    "maxBytes",
  ])
    await expect(
      artifacts.inspectStagedRecoveryActivationProgress({ ...options, [name]: 1 }),
    ).rejects.toThrow("read limit");
  const directory = join(f.destinationRoot, ".kozane/recovery/staged-bundles");
  const names = await fs.readdir(directory);
  expect(names).toHaveLength(9);
  for (const name of names) {
    const path = join(directory, name);
    await fs.rename(path, `${path}.prior`);
    await expect(artifacts.inspectStagedRecoveryActivationProgress(options)).rejects.toThrow(
      "absent",
    );
    await fs.writeFile(path, "Changed bytes");
    await expect(artifacts.inspectStagedRecoveryActivationProgress(options)).rejects.toThrow(
      "different-content",
    );
    await fs.unlink(path);
    await fs.rename(`${path}.prior`, path);
  }
  const alias = join(root, "inspection-alias");
  await fs.symlink(f.destinationRoot, alias);
  await expect(
    artifacts.inspectStagedRecoveryActivationProgress({ ...options, root: alias }),
  ).rejects.toThrow("unsafe");
  const pending = join(directory, `.pending-${f.options.checkpoint.sha256}.json`);
  await fs.writeFile(pending, "Interrupted evidence");
  await expect(artifacts.inspectStagedRecoveryActivationProgress(options)).rejects.toThrow(
    "Temporary",
  );
  expect(await fs.readFile(pending, "utf8")).toBe("Interrupted evidence");
  expect(read).not.toHaveBeenCalled();
  expect(await recoveryState(f.destinationRoot)).toEqual(before);
}, 120_000);
it("allows a competing local writer while staged progress image reads hold a read snapshot", async () => {
  const f = await fixture("shared-only");
  const staged = await stage(f.options);
  await f.destination.run(sql`PRAGMA journal_mode=WAL`);
  const before = await recoveryState(f.destinationRoot);
  const files = await recoveryFiles(f.destinationRoot);
  const writer = createClient({ url: `file:${join(f.destinationRoot, "destination.sqlite")}` });
  await writer.execute("PRAGMA busy_timeout=1");
  const path = join(f.destinationRoot, staged.bundle.index.manifest.entries[0].name);
  const read = payloadFiles.readEntry;
  let committed = false;
  vi.spyOn(payloadFiles, "readEntry").mockImplementation(async (...args) => {
    const result = await read(...args);
    if (args[0] === path && !committed) {
      await writer.execute(
        "INSERT INTO taskspace_local VALUES('concurrent-observation','local/later','workspace_relative',9007199254740995)",
      );
      committed = true;
    }
    return result;
  });
  try {
    expect(
      (
        await artifacts.inspectStagedRecoveryActivationProgress({
          ...f.options,
          db: f.destination,
          root: f.destinationRoot,
        })
      ).phase,
    ).toBe("staged");
  } finally {
    writer.close();
  }
  expect(committed).toBe(true);
  const after = await recoveryState(f.destinationRoot);
  expect(after.definitions).toEqual(before.definitions);
  for (const [table, rows] of Object.entries(before.tables))
    if (table !== "taskspace_local") expect(after.tables[table]).toEqual(rows);
  expect(after.tables.taskspace_local).toEqual([
    ...before.tables.taskspace_local,
    {
      taskspace_id: "concurrent-observation",
      path: "local/later",
      path_kind: "workspace_relative",
      last_seen_at: 9007199254740995n,
    },
  ]);
  expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
}, 120_000);
it("refuses conflicting immutable image identities during staged progress inspection", async () => {
  const f = await fixture("shared-only");
  const staged = await stage(f.options);
  const entry = staged.bundle.index.manifest.entries[0];
  await f.destination.run(
    sql`INSERT INTO local_asset_manifest(owner_kind,owner_id,manifest,state,created_at,released_at,release_reason) VALUES('transfer','conflicting-owner',${JSON.stringify({ version: 1, entries: [{ ...entry, sha256: "f".repeat(64) }] })},'released',1,2,'Reviewed release')`,
  );
  const before = await recoveryState(f.destinationRoot);
  const files = await recoveryFiles(f.destinationRoot);
  await expect(
    artifacts.inspectStagedRecoveryActivationProgress({
      ...f.options,
      db: f.destination,
      root: f.destinationRoot,
    }),
  ).rejects.toThrow("Conflicting asset bytes");
  expect(await recoveryState(f.destinationRoot)).toEqual(before);
  expect(await recoveryFiles(f.destinationRoot)).toEqual(files);
}, 120_000);
it.each(["artifact", "directory", "image"] as const)(
  "refuses changed staged progress %s after loading without changing SQL",
  async (change) => {
    const f = await fixture("shared-only");
    const staged = await stage(f.options);
    const before = await recoveryState(f.destinationRoot);
    let changed = false;
    const db = createDatabaseAdapter(new Proxy(f.destination, {}), {
      read: async (work) => {
        changed = true;
        if (change === "artifact") {
          const bytes = await fs.readFile(f.destinationIndex);
          await fs.rename(f.destinationIndex, `${f.destinationIndex}.prior`);
          await fs.writeFile(f.destinationIndex, bytes);
        } else if (change === "directory") {
          const directory = join(f.destinationRoot, ".kozane/recovery/staged-bundles");
          await fs.rename(directory, `${directory}.prior`);
          await fs.symlink(`${directory}.prior`, directory);
        } else
          await fs.writeFile(
            join(f.destinationRoot, staged.bundle.index.manifest.entries[0].name),
            "Changed bytes",
          );
        return withReadTx(f.destination, (tx) => work(tx as unknown as DatabaseHandle));
      },
      write: async () => {
        throw Error("Unexpected SQL write");
      },
    });
    await expect(
      artifacts.inspectStagedRecoveryActivationProgress({
        ...f.options,
        db,
        root: f.destinationRoot,
      }),
    ).rejects.toThrow();
    expect(changed).toBe(true);
    expect(await recoveryState(f.destinationRoot)).toEqual(before);
    if (change === "image")
      expect(
        await fs.readFile(
          join(f.destinationRoot, staged.bundle.index.manifest.entries[0].name),
          "utf8",
        ),
      ).toBe("Changed bytes");
  },
  120_000,
);
it.each(["replacement", "appearing-live"] as const)(
  "refuses a staged progress image %s after reading its exact bytes",
  async (change) => {
    const f = await fixture("shared-only");
    const staged = await stage(f.options);
    const before = await recoveryState(f.destinationRoot);
    const entry = staged.bundle.index.manifest.entries[0];
    const live = join(f.destinationRoot, entry.name);
    let path = live;
    if (change === "appearing-live") {
      const archive = join(f.destinationRoot, ".kozane/assets/images/.retained");
      await fs.mkdir(archive);
      path = join(archive, entry.name.split("/").pop()!);
      await fs.rename(live, path);
    }
    const read = payloadFiles.readEntry;
    let changed = false;
    vi.spyOn(payloadFiles, "readEntry").mockImplementation(async (...args) => {
      const result = await read(...args);
      if (args[0] === path && !changed) {
        changed = true;
        const bytes = await fs.readFile(path);
        if (change === "replacement") await fs.rename(path, `${path}.prior`);
        await fs.writeFile(live, bytes);
      }
      return result;
    });
    await expect(
      artifacts.inspectStagedRecoveryActivationProgress({
        ...f.options,
        db: f.destination,
        root: f.destinationRoot,
      }),
    ).rejects.toThrow();
    expect(changed).toBe(true);
    expect(await recoveryState(f.destinationRoot)).toEqual(before);
    expect(
      createHash("sha256")
        .update(await fs.readFile(live))
        .digest("hex"),
    ).toBe(entry.sha256);
  },
  120_000,
);
