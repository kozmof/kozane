/** Complete canonical contents and independently prepared index, without file publication. */
import { actionHistoryArchiveImageFixture } from "./action-history-archive-images.js";
import { describeActionHistoryArchiveAssets } from "../../../core/src/actions/action-history-archive-assets.js";
import { describeRecoveryBundleIndex } from "../../../core/src/actions/recovery-bundle-index.js";
import type { AssetManifest } from "../../../core/src/actions/asset-manifest.js";

export async function actionHistoryBundleFixture(
  options: { catalog?: AssetManifest; baselineOnly?: boolean; noRuns?: boolean } = {},
) {
  const source = await actionHistoryArchiveImageFixture(options),
    assets = await describeActionHistoryArchiveAssets(source.sources, source.catalog),
    contents = {
      localSnapshot: source.sources.localSnapshot,
      sharedHistory: source.sources.sharedHistory,
      executions: source.sources.executions,
      originalActions: source.sources.actions,
      actionArchive: source.sources.actionArchive,
      runArchive: source.sources.runArchive,
      currentAssets: assets.currentAssets.payload,
      runAssets: assets.runAssets.payload,
    },
    bundle = await describeRecoveryBundleIndex(assets.runAssets.checkpoint, contents);
  return { ...source, assets, contents, bundle };
}
