import { recoveryTestTimeouts } from "../../test-utils/recovery-test-timeouts.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  parseRecoveryBundleSources,
  requireRecoveryBundleCheckpoint,
} from "../../../../core/src/actions/recovery-bundle-index.js";
import { actionHistoryBundleFixture as fixture } from "../../test-utils/action-history-bundle.js";

vi.setConfig(recoveryTestTimeouts);
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("assembles all eight canonical sources into the existing complete bundle index", async () => {
  const f = await fixture(),
    contents = parseRecoveryBundleSources(f.contents);
  expect(f.bundle.index.payloads.map(({ kind }) => kind)).toEqual([
    "local-snapshot",
    "shared-history",
    "executions",
    "original-actions",
    "action-archive",
    "run-archive",
    "current-assets",
    "run-assets",
  ]);
  expect(f.bundle.index.manifest).toEqual(f.assets.runAssets.payload.manifest);
  expect(f.bundle.index.manifest.entries).toHaveLength(10);
  for (const index of [4, 9, 10])
    expect(f.bundle.index.manifest.entries).toContainEqual(f.catalog.entries[index]);
  expect(contents.actionArchive.actions.map((action) => action.seq)).toEqual([
    "9007199254740993",
    "9007199254740994",
    "9007199254740995",
    "9007199254740996",
  ]);
  expect(
    await requireRecoveryBundleCheckpoint(
      f.bundle.index,
      f.bundle.checkpoint,
      f.captured.local.snapshot.identity,
      contents,
    ),
  ).toEqual(f.bundle.index);
});
it("owns and freezes every source before a caller changes its original contents", async () => {
  const f = await fixture(),
    input = structuredClone(f.contents) as any,
    parsed = parseRecoveryBundleSources(input),
    before = JSON.stringify(parsed);
  input.actionArchive.actions.length = 0;
  input.runArchive.effectSets.length = 0;
  input.localSnapshot.tables.length = 0;
  expect(JSON.stringify(parsed)).toBe(before);
  expect(Object.isFrozen(parsed)).toBe(true);
  expect(Object.isFrozen(parsed.runAssets.manifest.entries)).toBe(true);
  await requireRecoveryBundleCheckpoint(
    f.bundle.index,
    f.bundle.checkpoint,
    f.captured.local.snapshot.identity,
    parsed,
  );
});
it.each([
  "localSnapshot",
  "sharedHistory",
  "executions",
  "originalActions",
  "actionArchive",
  "runArchive",
  "currentAssets",
  "runAssets",
] as const)("refuses a getter for %s without invoking it", async (kind) => {
  const f = await fixture(),
    getter = vi.fn(() => f.contents[kind]);
  expect(() =>
    parseRecoveryBundleSources(
      Object.defineProperty({ ...f.contents }, kind, { enumerable: true, get: getter }),
    ),
  ).toThrow("plain data");
  expect(getter).not.toHaveBeenCalled();
});
it("keeps structural parsing separate from independently trusted source authentication", async () => {
  const f = await fixture(),
    input = structuredClone(f.contents) as any;
  input.originalActions.actions[0].hlc = "Changed clock";
  const parsed = parseRecoveryBundleSources(input);
  await expect(
    requireRecoveryBundleCheckpoint(
      f.bundle.index,
      f.bundle.checkpoint,
      f.captured.local.snapshot.identity,
      parsed,
    ),
  ).rejects.toThrow();
});
