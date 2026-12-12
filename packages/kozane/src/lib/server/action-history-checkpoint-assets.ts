/** Derive canonical image requirements from saved, registered checkpoint files. */
import { parseAssetManifest } from "@kozane/core";
import { describeActionHistoryCheckpointAssets } from "@kozane/core/recovery";
import { loadRegisteredActionHistoryCheckpointPayloads } from "./action-history-checkpoint-payloads.js";

/** Own the catalog before loading sources. Registration, image reads and retention remain separate. */
export async function describeRegisteredActionHistoryCheckpointAssets(
  options: Parameters<typeof loadRegisteredActionHistoryCheckpointPayloads>[0],
  catalog: unknown,
) {
  const available = parseAssetManifest(catalog);
  const loaded = await loadRegisteredActionHistoryCheckpointPayloads(options);
  return describeActionHistoryCheckpointAssets(
    {
      localSnapshot: loaded.payloads.local,
      sharedHistory: loaded.payloads.shared,
      executions: loaded.payloads.executions,
      actions: loaded.payloads.actions,
      checkpoints: loaded.checkpoints,
    },
    available,
  );
}
