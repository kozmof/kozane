/** Exercise public recording sessions with the production image capture boundary. */
import {
  withActionRecordingTransaction,
  type ActionGroupOptions,
  type ActionRecordingSession,
} from "@kozane/core/actions";
import type { DB } from "../db/database.js";
import { reserveAssetManifestInTx } from "../db/api/asset-manifest.js";
import { retainImageManifestInTx } from "../lib/server/image-manifest-retention.js";
import {
  runWithCapturedActionImages,
  type ActionCaptureFactory,
} from "../lib/server/captured-action-images.js";

export function recordImageActionFixture<Inputs extends object, C>(
  options: {
    readonly root: string;
    readonly effectSetId: string;
    readonly capture: ActionCaptureFactory;
    readonly action: ActionGroupOptions<Inputs, C>;
  } & (
    | { readonly db: DB; readonly session?: never }
    | { readonly session: ActionRecordingSession; readonly db?: never }
  ),
) {
  const { root, effectSetId, capture, action } = options;
  return runWithCapturedActionImages({
    root,
    effectSetId,
    capture,
    commitImages: async (tx, publication) => {
      const owner = { kind: "effect-set" as const, id: publication.id };
      await reserveAssetManifestInTx(tx, owner, publication.manifest);
      return [(await retainImageManifestInTx(tx, root, owner)).record];
    },
    execute: (persistence) => {
      const record = (session: ActionRecordingSession) =>
        session.record({ ...action, ...persistence });
      return options.session
        ? record(options.session)
        : withActionRecordingTransaction(options.db, record);
    },
  });
}
