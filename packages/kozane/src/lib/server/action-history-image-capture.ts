/** Canonical SQL capture connected to the host's serialized image publication boundary. */
import { parseAssetManifest } from "@kozane/core";
import {
  createActionHistoryCaptureHooks,
  effectAssetNames,
  selectAssetManifest,
  type ActionHistoryCaptureOptions,
} from "@kozane/core/actions";
import type { ActionCaptureFactory, ActionImagePublisher } from "./captured-action-images.js";
import type { Tx } from "../../db/database.js";

/** Own metadata and the complete catalog once. Create one factory per root attempt. */
export function createActionHistoryImageCapture(
  metadata: ActionHistoryCaptureOptions,
  input: unknown,
): ActionCaptureFactory {
  const catalog = parseAssetManifest(input);
  return createActionHistoryImageCaptureWithCatalog(metadata, async () => catalog);
}

/** Internal shared publication contract. Filesystem discovery stays in its Node-only module. */
export function createActionHistoryImageCaptureWithCatalog(
  metadata: ActionHistoryCaptureOptions,
  resolveCatalog: (tx: Tx, required: readonly string[]) => Promise<unknown>,
): ActionCaptureFactory {
  if (typeof resolveCatalog !== "function")
    throw Error("History image capture requires a catalog resolver");
  let claimed = false;
  let publisher: ActionImagePublisher | undefined;
  const hooks = createActionHistoryCaptureHooks(metadata, async (tx, publication) => {
    const deliver = publisher;
    if (!deliver) throw new Error("History image capture requires an owning publisher");
    const required = effectAssetNames(
      [publication.invocation, ...publication.executions],
      publication.effects,
    );
    const catalog = await resolveCatalog(tx, required);
    const manifest = selectAssetManifest(catalog, required);
    await deliver(tx, { kind: "effect-set", id: publication.id, manifest });
  });
  return Object.freeze((publish: ActionImagePublisher) => {
    if (claimed) throw new Error("History image capture factory has already been claimed");
    if (typeof publish !== "function")
      throw new Error("History image capture requires a publication callback");
    claimed = true;
    publisher = publish;
    return hooks;
  });
}
