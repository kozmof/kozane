import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { describeActionHistoryCheckpointAssets } from "../../../../core/src/actions/action-history-checkpoint-assets.js";
import {
  describeRecoveryAssets,
  requireRecoveryAssetCheckpoint,
} from "../../../../core/src/actions/recovery-asset-checkpoint.js";
import {
  describeSharedRecoveryActions,
  sharedRecoveryActionAssetManifest,
} from "../../../../core/src/actions/shared-recovery-actions.js";
import { sharedRecoveryExecutionAssetManifest } from "../../../../core/src/actions/shared-recovery-executions.js";
import {
  actionHistoryCheckpointImageFixture as fixture,
  checkpointImageCatalog as catalog,
  checkpointImageReferences as images,
} from "../../test-utils/action-history-checkpoint-images.js";
import { actionHistoryCheckpointFixture } from "../../test-utils/action-history-checkpoint.js";
import { captureHistoryWriterState as state } from "../../test-utils/action-history-writer.js";

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const names = (entries: readonly { name: string }[]) => entries.map((entry) => entry.name);
it("derives exact baseline, intermediate, invocation and local requirements with existing asset bytes", async () => {
  const f = await fixture(),
    before = await state(f.db),
    result = await describeActionHistoryCheckpointAssets(f.sources, catalog);
  expect(result.payload.history.baseline.manifest.entries).toEqual([catalog.entries[0]]);
  expect(names(result.payload.history.effectSets[0].manifest.entries)).toEqual(
    names(catalog.entries.slice(0, 5)),
  );
  expect(names(result.payload.manifest.entries)).toEqual(
    names([...catalog.entries.slice(0, 5), catalog.entries[7]]),
  );
  expect(result.payload.manifest.entries).not.toContainEqual(catalog.entries[8]);
  expect(
    await describeRecoveryAssets({
      ...f.sources,
      binding: result.payload.binding,
      history: result.payload.history,
    }),
  ).toEqual(result);
  await requireRecoveryAssetCheckpoint(
    result.payload,
    result.checkpoint,
    f.checkpoints.local.identity,
    { localSnapshot: f.sources.localSnapshot, sharedHistory: f.sources.sharedHistory },
  );
  sharedRecoveryExecutionAssetManifest(f.sources.executions, result.payload.history);
  sharedRecoveryActionAssetManifest(f.sources.actions, result.payload.manifest);
  expect(await state(f.db)).toEqual(before);
});
it.each(["rebase", "authoritative"] as const)(
  "retains skipped original and changed actual %s inputs separately from unselected effects",
  async (later) => {
    const f = await fixture({ later }),
      result = await describeActionHistoryCheckpointAssets(f.sources, catalog);
    expect(f.sources.executions.effectSets[0].executions).toHaveLength(2);
    expect(f.sources.actions.actions).toHaveLength(3);
    expect(result.payload.history.effectSets[0].id).toBe("later");
    expect(names(result.payload.history.effectSets[0].manifest.entries)).toEqual(
      names([
        catalog.entries[1],
        catalog.entries[2],
        catalog.entries[3],
        catalog.entries[5],
        catalog.entries[6],
      ]),
    );
    expect(names(result.payload.manifest.entries)).toEqual(
      names([
        catalog.entries[0],
        catalog.entries[1],
        catalog.entries[2],
        catalog.entries[3],
        catalog.entries[5],
        catalog.entries[6],
        catalog.entries[7],
      ]),
    );
    expect(result.payload.manifest.entries).not.toContainEqual(catalog.entries[4]);
  },
);
it.each([0, 2, 3, 4, 7])(
  "refuses a missing required image descriptor at index %i",
  async (index) => {
    const f = await fixture(),
      before = await state(f.db);
    await expect(
      describeActionHistoryCheckpointAssets(f.sources, {
        version: 1,
        entries: catalog.entries.filter((_, n) => n !== index),
      }),
    ).rejects.toThrow("Required asset is missing");
    expect(await state(f.db)).toEqual(before);
  },
);
it("refuses a descriptor that conflicts with a released local identity even when it is unused", async () => {
  const f = await fixture(),
    entries = catalog.entries.map((entry, n) =>
      n === 8 ? { ...entry, sha256: "a".repeat(64) } : entry,
    );
  await expect(
    describeActionHistoryCheckpointAssets(f.sources, { version: 1, entries }),
  ).rejects.toThrow();
});
it.each(["localSnapshot", "sharedHistory", "executions", "actions"] as const)(
  "refuses changed %s contents against independently retained descriptors",
  async (kind) => {
    const f = await fixture(),
      input = structuredClone(f.sources) as any;
    if (kind === "localSnapshot")
      input.localSnapshot.tables.find(
        (table: any) => table.name === "taskspace_local",
      ).rows[0].path = ["text", "Changed"];
    if (kind === "sharedHistory")
      input.sharedHistory.history.baseline.projection.tables.find(
        (table: any) => table.name === "card",
      ).rows[0].content = ["text", "Changed"];
    if (kind === "executions")
      input.executions.effectSets[0].executions[1].input.reference = images[8];
    if (kind === "actions") input.actions.actions[1].input.reference = images[8];
    await expect(describeActionHistoryCheckpointAssets(input, catalog)).rejects.toThrow();
  },
);
it("does not interpret opaque original clock metadata as invocation image references", async () => {
  const f = await fixture(),
    originals = f.sources.actions.actions.map((entry) => ({ ...entry, hlc: images[8] }));
  const actions = await describeSharedRecoveryActions({
    actions: originals,
    selection: f.sources.actions.selection,
    checkpoint: f.checkpoints.executions,
    executions: f.sources.executions,
    sharedHistory: f.sources.sharedHistory,
  });
  const result = await describeActionHistoryCheckpointAssets(
    {
      ...f.sources,
      actions: actions.payload,
      checkpoints: { ...f.checkpoints, actions: actions.checkpoint },
    },
    { version: 1, entries: catalog.entries.slice(0, 8) },
  );
  expect(result.payload.manifest.entries).not.toContainEqual(catalog.entries[8]);
});
it("owns every source and catalog entry before hashing yields", async () => {
  const f = await fixture(),
    input = structuredClone(f.sources) as any,
    available = structuredClone(catalog) as any;
  const digest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
  let changed = false;
  vi.spyOn(globalThis.crypto.subtle, "digest").mockImplementation(async (algorithm, bytes) => {
    if (!changed) {
      changed = true;
      available.entries.length = 0;
      input.actions.actions[1].input.reference = images[8];
      input.checkpoints.local.sha256 = "a".repeat(64);
    }
    return digest(algorithm, bytes);
  });
  const result = await describeActionHistoryCheckpointAssets(input, available);
  expect(names(result.payload.manifest.entries)).toEqual(
    names([...catalog.entries.slice(0, 5), catalog.entries[7]]),
  );
});
it("refuses catalog getters without invoking them", async () => {
  const f = await fixture(),
    getter = vi.fn(() => catalog.entries);
  await expect(
    describeActionHistoryCheckpointAssets(
      f.sources,
      Object.defineProperty({ version: 1 }, "entries", { enumerable: true, get: getter }),
    ),
  ).rejects.toThrow("plain data");
  expect(getter).not.toHaveBeenCalled();
});
it("returns an empty existing asset format when all verified sources require no images", async () => {
  const f = await actionHistoryCheckpointFixture();
  const result = await describeActionHistoryCheckpointAssets(
    {
      localSnapshot: f.captured.local.snapshot,
      sharedHistory: f.captured.shared.payload,
      executions: f.captured.executions.payload,
      actions: f.captured.actions.payload,
      checkpoints: f.checkpoints,
    },
    { version: 1, entries: [] },
  );
  expect(result.payload.manifest.entries).toEqual([]);
  expect(result.payload.history.effectSets[0].manifest.entries).toEqual([]);
});
