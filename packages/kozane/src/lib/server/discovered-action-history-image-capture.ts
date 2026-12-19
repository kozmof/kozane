/** Discover existing canonical image requirements inside the owning capture transaction. */
import { resolve } from "node:path";
import type { ActionHistoryCaptureOptions } from "@kozane/core/actions";
import { lockImageAssetWork } from "../../db/api/image-upload.js";
import { describeRetainedImage } from "./image-manifest-discovery.js";
import { createActionHistoryImageCaptureWithCatalog } from "./action-history-image-capture.js";

/** Use with runWithCapturedActionImages and retain its manifest in the same transaction. */
export function createDiscoveredActionHistoryImageCapture(
  metadata: ActionHistoryCaptureOptions,
  root: string,
) {
  if (typeof root !== "string" || !root || root.includes("\0"))
    throw Error("Image discovery requires a workspace root");
  const base = resolve(root);
  return createActionHistoryImageCaptureWithCatalog(metadata, async (tx, required) => {
    await lockImageAssetWork(tx);
    const entries = [];
    for (const name of required) entries.push(await describeRetainedImage(base, name));
    return { version: 1, entries };
  });
}
