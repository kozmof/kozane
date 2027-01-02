import { testValidationDatabaseFactory } from "./recovery-validation-database.js";
import { createTestWorkspace } from "./workspace.js";
import { afterEach, beforeEach, vi } from "vitest";
import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  rememberActionHistoryCheckpoint,
  rememberSharedRecoveryActionArchiveCheckpoint,
  rememberSharedRecoveryRunArchiveCheckpoint,
  rememberRecoveryAssetCheckpoint,
  rememberRunArchiveAssetCheckpoint,
  describeSharedRecoveryHistory,
  describeSharedRecoveryExecutions,
  describeSharedRecoveryRunArchive,
  describeRunArchiveAssets,
  describeRecoveryBundleIndex,
} from "@kozane/core/recovery";
import { createTestDB } from "./db.js";
import { actionHistoryBundleFixture } from "./action-history-bundle.js";
import { archiveImageNames } from "./action-history-archive-images.js";
import { reserveAssetManifest } from "../db/api/asset-manifest.js";
import { registeredLocalRecoveryImageOwner } from "../lib/server/local-recovery-images.js";

vi.mock("../lib/server/shared-recovery-action-archive-payload.js", async (original) => ({
  ...(await original<typeof import("../lib/server/shared-recovery-action-archive-payload.js")>()),
}));
vi.mock("../lib/server/recovery-bundle.js", async (original) => ({
  ...(await original<typeof import("../lib/server/recovery-bundle.js")>()),
}));
export const validationDatabase = testValidationDatabaseFactory();
export let root: string;
beforeEach(async () => {
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", (await import("node:crypto")).webcrypto);
  root = createTestWorkspace("kozane-canonical-bundle-assembly-");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const imageBytes = () => archiveImageNames.map((_, n) => Buffer.from(`<svg>${n + 1}</svg>`));
async function captureSource() {
  const bytes = imageBytes(),
    catalog = {
      version: 1 as const,
      entries: archiveImageNames.map((name, n) => ({
        name: `.kozane/assets/images/${name}`,
        byteLength: bytes[n].length,
        sha256: createHash("sha256").update(bytes[n]).digest("hex"),
      })),
    },
    { captured, sources, assets, contents, bundle } = await actionHistoryBundleFixture({ catalog });
  // Only clone portable evidence. The source connection belongs to the preparing test.
  return { captured, sources, assets, contents, bundle, catalog };
}
let template: Awaited<ReturnType<typeof captureSource>> | undefined;
export async function fixture(invalidSql = false) {
  let source = structuredClone((template ??= await captureSource()));
  const catalog = source.catalog,
    bytes = imageBytes(),
    db = await createTestDB(join(root, "catalog.sqlite"));
  if (invalidSql) {
    const original = source.contents.runArchive.effectSets[0],
      history = structuredClone(original.history.history);
    const row = history.baseline.projection.tables
      .find((table) => table.name === "card")!
      .rows.find((row) => row.id[0] === "text" && row.id[1] === "baseline-only")!;
    (row as Record<string, unknown>).partition_id = ["text", "absent-partition"];
    const shared = await describeSharedRecoveryHistory(
        history,
        source.captured.local.snapshot.identity,
        original.history.selection,
      ),
      executions = await describeSharedRecoveryExecutions({
        checkpoint: shared.checkpoint,
        sharedHistory: shared.payload,
        selection: original.executions.selection,
        effectSets: original.executions.effectSets,
      }),
      sources = {
        originals: source.contents.originalActions,
        executions: source.contents.executions,
        sharedHistory: source.contents.sharedHistory,
        actionArchive: source.contents.actionArchive,
      },
      runArchive = await describeSharedRecoveryRunArchive({
        ...sources,
        checkpoint: source.captured.actionArchive.checkpoint,
        selection: source.contents.runArchive.selection,
        effectSets: source.contents.runArchive.effectSets.map((run, index) =>
          index === 0 ? { ...run, history: shared.payload, executions: executions.payload } : run,
        ),
      }),
      runAssets = await describeRunArchiveAssets({
        localSnapshot: source.contents.localSnapshot,
        sharedHistory: source.contents.sharedHistory,
        executions: source.contents.executions,
        originalActions: source.contents.originalActions,
        actionArchive: source.contents.actionArchive,
        runArchive: runArchive.payload,
        currentAssets: source.contents.currentAssets,
        binding: {
          checkpoint: runArchive.checkpoint,
          localCheckpoint: source.captured.local.checkpoint,
        },
        assetCheckpoint: source.assets.currentAssets.checkpoint,
        history: source.assets.runAssets.payload.history,
        originalImages: source.assets.runAssets.payload.originalImages,
      }),
      contents = {
        ...source.contents,
        runArchive: runArchive.payload,
        runAssets: runAssets.payload,
      },
      bundle = await describeRecoveryBundleIndex(runAssets.checkpoint, contents);
    source = {
      ...source,
      captured: { ...source.captured, runArchive },
      assets: { ...source.assets, runAssets },
      contents,
      bundle,
    };
  }
  await rememberActionHistoryCheckpoint(db, source.sources.checkpoints);
  await rememberSharedRecoveryActionArchiveCheckpoint(db, source.captured.actionArchive.checkpoint);
  await rememberSharedRecoveryRunArchiveCheckpoint(db, source.captured.runArchive.checkpoint);
  await rememberRecoveryAssetCheckpoint(db, source.assets.currentAssets.checkpoint);
  await rememberRunArchiveAssetCheckpoint(db, source.assets.runAssets.checkpoint);
  const prior = { kind: "transfer" as const, id: "before-assembly" };
  await reserveAssetManifest(db, prior, catalog);
  await fs.mkdir(join(root, ".kozane", "assets", "images"), { recursive: true });
  for (const [n, entry] of catalog.entries.entries())
    await fs.writeFile(join(root, entry.name), bytes[n]);
  const validate = vi.fn(validationDatabase),
    cp = source.sources.checkpoints;
  const options = {
    root,
    db,
    expected: cp.local.identity,
    checkpoint: source.bundle.checkpoint,
    input: source.bundle.index,
    contents: source.contents,
    maxBytes: source.bundle.checkpoint.byteLength,
    localMaxBytes: cp.local.byteLength,
    sharedMaxBytes: cp.shared.byteLength,
    executionMaxBytes: cp.executions.byteLength,
    actionMaxBytes: cp.actions.byteLength,
    actionArchiveMaxBytes: source.captured.actionArchive.checkpoint.byteLength,
    runArchiveMaxBytes: source.captured.runArchive.checkpoint.byteLength,
    assetMaxBytes: source.assets.currentAssets.checkpoint.byteLength,
    runAssetMaxBytes: source.assets.runAssets.checkpoint.byteLength,
    createValidationDatabase: validate,
  };
  const indexPath = join(
      root,
      ".kozane",
      "recovery",
      "bundle-indexes",
      `${source.bundle.checkpoint.sha256}.json`,
    ),
    localPath = join(root, ".kozane", "recovery", "checkpoints", `${cp.local.sha256}.json`);
  return {
    source,
    db,
    prior,
    bytes,
    catalog,
    validate,
    options,
    indexPath,
    localPath,
    owner: registeredLocalRecoveryImageOwner(cp.local.identity),
  };
}
