import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { describeActionHistoryArchiveAssets } from "../../../../core/src/actions/action-history-archive-assets.js";
import { describeActionHistoryCheckpointAssets } from "../../../../core/src/actions/action-history-checkpoint-assets.js";
import {
  describeRunArchiveAssets,
  requireRunArchiveAssetCheckpoint,
} from "../../../../core/src/actions/run-archive-asset-checkpoint.js";
import {
  sharedRecoveryRunArchiveAssetManifest,
  describeSharedRecoveryRunArchive,
} from "../../../../core/src/actions/shared-recovery-run-archive.js";
import {
  sharedRecoveryActionArchiveAssetManifest,
  describeSharedRecoveryActionArchive,
} from "../../../../core/src/actions/shared-recovery-action-archive.js";
import {
  actionHistoryArchiveImageFixture as fixture,
  archiveImageCatalog as catalog,
  archiveImageReferences,
} from "../../test-utils/action-history-archive-images.js";
import { captureHistoryWriterState as state } from "../../test-utils/action-history-writer.js";
import { actionHistoryArchivesFixture } from "../../test-utils/action-history-archives.js";
import { captureActionHistoryArchives } from "../../../../core/src/actions/action-history-archives.js";

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const names = (entries: readonly { name: string }[]) => entries.map(({ name }) => name);
function currentSources(source: Awaited<ReturnType<typeof fixture>>["sources"]) {
  return {
    localSnapshot: source.localSnapshot,
    sharedHistory: source.sharedHistory,
    executions: source.executions,
    actions: source.actions,
    checkpoints: source.checkpoints,
  };
}
function runSources(
  source: Awaited<ReturnType<typeof fixture>>["sources"],
  currentAssets: unknown,
) {
  return {
    localSnapshot: source.localSnapshot,
    sharedHistory: source.sharedHistory,
    executions: source.executions,
    originalActions: source.actions,
    actionArchive: source.actionArchive,
    runArchive: source.runArchive,
    currentAssets,
  };
}
const expectedUnion = [0, 1, 2, 3, 4, 5, 6, 7, 9, 10].map((index) => catalog.entries[index]);
it("derives exact current, per-run and original-input manifests using existing formats without writes", async () => {
  const f = await fixture(),
    before = await state(f.db),
    result = await describeActionHistoryArchiveAssets(f.sources, catalog);
  expect(result.currentAssets).toEqual(
    await describeActionHistoryCheckpointAssets(currentSources(f.sources), catalog),
  );
  expect(result.runAssets.payload.manifest.entries).toEqual(expectedUnion);
  expect(result.runAssets.payload.originalImages.entries).toEqual(
    [2, 3, 9].map((index) => catalog.entries[index]),
  );
  const histories = result.runAssets.payload.history.effectSets;
  expect(histories.map(({ id }) => id)).toEqual(["unselected-origin", "origin", "later"]);
  expect(histories.map(({ history }) => history.baseline.manifest.entries)).toEqual([
    [catalog.entries[0]],
    [catalog.entries[0]],
    [catalog.entries[0]],
  ]);
  expect(histories.map(({ history }) => names(history.effectSets[0].manifest.entries))).toEqual([
    names([catalog.entries[9], catalog.entries[10]]),
    names(catalog.entries.slice(0, 5)),
    names([catalog.entries[1], catalog.entries[5], catalog.entries[6]]),
  ]);
  expect(result.currentAssets.payload.manifest.entries).not.toContainEqual(catalog.entries[4]);
  expect(result.currentAssets.payload.manifest.entries).not.toContainEqual(catalog.entries[9]);
  expect(result.currentAssets.payload.manifest.entries).not.toContainEqual(catalog.entries[10]);
  const sources = runSources(f.sources, result.currentAssets.payload);
  expect(
    await describeRunArchiveAssets({
      ...sources,
      binding: result.runAssets.payload.binding,
      assetCheckpoint: result.currentAssets.checkpoint,
      history: result.runAssets.payload.history,
      originalImages: result.runAssets.payload.originalImages,
    }),
  ).toEqual(result.runAssets);
  await requireRunArchiveAssetCheckpoint(
    result.runAssets.payload,
    result.runAssets.checkpoint,
    f.sources.checkpoints.local.identity,
    sources,
  );
  sharedRecoveryRunArchiveAssetManifest(f.sources.runArchive, result.runAssets.payload.history);
  sharedRecoveryActionArchiveAssetManifest(
    f.sources.actionArchive,
    result.runAssets.payload.originalImages,
  );
  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(result.runAssets.payload.history.effectSets)).toBe(true);
  expect(await state(f.db)).toEqual(before);
});
it.each([0, 2, 4, 5, 7, 9, 10])(
  "refuses required catalog entry %i including archived-only requirements",
  async (index) => {
    const f = await fixture();
    await expect(
      describeActionHistoryArchiveAssets(f.sources, {
        version: 1,
        entries: catalog.entries.filter((_, n) => n !== index),
      }),
    ).rejects.toThrow("Required asset is missing");
  },
);
it.each([
  "localSnapshot",
  "sharedHistory",
  "executions",
  "actions",
  "actionArchive",
  "runArchive",
] as const)(
  "refuses changed %s contents against independently retained expectations",
  async (kind) => {
    const f = await fixture(),
      source = structuredClone(f.sources) as any;
    if (kind === "localSnapshot")
      source.localSnapshot.tables.find((t: any) => t.name === "taskspace_local").rows[0].path = [
        "text",
        "Changed",
      ];
    if (kind === "sharedHistory")
      source.sharedHistory.history.baseline.projection.tables.find(
        (t: any) => t.name === "card",
      ).rows[0].content = ["text", "Changed"];
    if (kind === "executions")
      source.executions.effectSets[0].executions[1].input.reference = "Changed";
    if (kind === "actions") source.actions.actions[1].input.reference = "Changed";
    if (kind === "actionArchive") source.actionArchive.actions.at(-1).input.reference = "Changed";
    if (kind === "runArchive")
      source.runArchive.effectSets[0].executions.effectSets[0].invocation.input.reference =
        "Changed";
    await expect(describeActionHistoryArchiveAssets(source, catalog)).rejects.toThrow();
  },
);
it("refuses incoherent separately trusted archive descriptor chains before hashing", async () => {
  const f = await fixture(),
    source = structuredClone(f.sources) as any,
    digest = vi.spyOn(globalThis.crypto.subtle, "digest");
  source.actionArchiveCheckpoint.sha256 = "f".repeat(64);
  await expect(describeActionHistoryArchiveAssets(source, catalog)).rejects.toThrow(
    "same source chain",
  );
  expect(digest).not.toHaveBeenCalled();
});
it("refuses changed archive contents even when their transported inventory is changed with them", async () => {
  const f = await fixture(),
    source = structuredClone(f.sources) as any;
  source.runArchive.effectSets[0].source = "rebase";
  source.runArchive.selection.effectSets[0].source = "rebase";
  // The separately retained runArchiveCheckpoint remains authoritative.
  await expect(describeActionHistoryArchiveAssets(source, catalog)).rejects.toThrow();
});
it("refuses unused catalog bytes that collide with a released local identity", async () => {
  const f = await fixture();
  await expect(
    describeActionHistoryArchiveAssets(f.sources, {
      version: 1,
      entries: catalog.entries.map((entry, n) =>
        n === 8 ? { ...entry, sha256: "f".repeat(64) } : entry,
      ),
    }),
  ).rejects.toThrow("Conflicting asset bytes");
});
it("owns archive contents, trusted descriptors and the complete catalog before the first digest", async () => {
  const f = await fixture(),
    source = structuredClone(f.sources) as any,
    available = structuredClone(catalog) as any,
    digest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
  let changed = false;
  vi.spyOn(globalThis.crypto.subtle, "digest").mockImplementation(async (algorithm, bytes) => {
    if (!changed) {
      changed = true;
      source.actionArchive.actions.length = 0;
      source.runArchive.effectSets.length = 0;
      source.runArchiveCheckpoint.sha256 = "f".repeat(64);
      source.checkpoints.local.sha256 = "f".repeat(64);
      available.entries.length = 0;
    }
    return digest(algorithm, bytes);
  });
  const result = await describeActionHistoryArchiveAssets(source, available);
  expect(changed).toBe(true);
  expect(result.runAssets.payload.manifest.entries).toEqual(expectedUnion);
});
it("rejects accessor source fields without invoking them", async () => {
  const f = await fixture(),
    getter = vi.fn(() => f.sources.runArchive);
  await expect(
    describeActionHistoryArchiveAssets(
      Object.defineProperty({ ...f.sources }, "runArchive", { enumerable: true, get: getter }),
      catalog,
    ),
  ).rejects.toThrow("plain data");
  expect(getter).not.toHaveBeenCalled();
});
it("does not interpret opaque archived clock metadata as original input image references", async () => {
  const f = await fixture(),
    sources = {
      originals: f.sources.actions,
      executions: f.sources.executions,
      sharedHistory: f.sources.sharedHistory,
    };
  const actionArchive = await describeSharedRecoveryActionArchive({
    ...sources,
    checkpoint: f.sources.checkpoints.actions,
    selection: f.sources.actionArchive.selection,
    actions: f.sources.actionArchive.actions.map((action) =>
      action.rootId === "unselected-image-root"
        ? { ...action, hlc: archiveImageReferences[11] }
        : action,
    ),
  });
  const runArchive = await describeSharedRecoveryRunArchive({
    ...sources,
    actionArchive: actionArchive.payload,
    checkpoint: actionArchive.checkpoint,
    selection: f.sources.runArchive.selection,
    effectSets: f.sources.runArchive.effectSets,
  });
  const result = await describeActionHistoryArchiveAssets(
    {
      ...f.sources,
      actionArchive: actionArchive.payload,
      runArchive: runArchive.payload,
      actionArchiveCheckpoint: actionArchive.checkpoint,
      runArchiveCheckpoint: runArchive.checkpoint,
    },
    catalog,
  );
  expect(result.runAssets.payload.originalImages.entries).toEqual(
    [2, 3, 9].map((index) => catalog.entries[index]),
  );
  expect(result.runAssets.payload.manifest.entries).toEqual(expectedUnion);
});
it("keeps archived-only originals when no runs are requested and current history is baseline-only", async () => {
  const f = await fixture({ baselineOnly: true, noRuns: true }),
    result = await describeActionHistoryArchiveAssets(f.sources, catalog);
  expect(result.runAssets.payload.history.effectSets).toEqual([]);
  expect(result.currentAssets.payload.manifest.entries).toEqual([
    catalog.entries[0],
    catalog.entries[7],
  ]);
  expect(result.runAssets.payload.manifest.entries).toEqual(
    [0, 2, 3, 7, 9].map((index) => catalog.entries[index]),
  );
});
it("preserves broader run requirements beside a baseline-only current checkpoint", async () => {
  const f = await fixture({ baselineOnly: true }),
    result = await describeActionHistoryArchiveAssets(f.sources, catalog);
  expect(result.currentAssets.payload.history.effectSets).toEqual([]);
  expect(result.runAssets.payload.manifest.entries).toEqual(expectedUnion);
});
it("returns empty existing manifests for image-free canonical archives", async () => {
  const f = await actionHistoryArchivesFixture(),
    captured = await captureActionHistoryArchives(f.db, f.identity, f.read);
  const result = await describeActionHistoryArchiveAssets(
    {
      localSnapshot: captured.local.snapshot,
      sharedHistory: captured.shared.payload,
      executions: captured.executions.payload,
      actions: captured.actions.payload,
      checkpoints: {
        local: captured.local.checkpoint,
        shared: captured.shared.checkpoint,
        executions: captured.executions.checkpoint,
        actions: captured.actions.checkpoint,
      },
      actionArchive: captured.actionArchive.payload,
      runArchive: captured.runArchive.payload,
      actionArchiveCheckpoint: captured.actionArchive.checkpoint,
      runArchiveCheckpoint: captured.runArchive.checkpoint,
    },
    { version: 1, entries: [] },
  );
  expect(result.currentAssets.payload.manifest.entries).toEqual([]);
  expect(result.runAssets.payload.manifest.entries).toEqual([]);
});
