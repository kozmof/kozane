/** Prepare HTTP layer writes through the shared service action boundary. */
import {
  prepareServiceAction,
  type ServiceActionRecording,
  type ServiceActionResults,
} from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

export type LayerActionRecording = ServiceActionRecording;
type LayerActionKind = Extract<keyof ServiceActionResults, `layers.${string}`>;

export function prepareLayerAction<K extends LayerActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: LayerActionRecording;
}): ReturnType<typeof prepareServiceAction<K>> {
  const { db, context, kind, input, recording } = options;
  if (!["layers.create", "layers.rename", "layers.remove", "layers.reorder"].includes(kind))
    throw Error("Invalid layer action kind");
  return prepareServiceAction({ db, context, kind, input, recording });
}
