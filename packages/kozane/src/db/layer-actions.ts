/** Prepare HTTP layer writes through the shared structure action boundary. */
import {
  prepareStructureAction,
  type StructureActionRecording,
  type StructureActionResults,
} from "./structure-actions.js";
import type { DB, ServiceContext } from "./database.js";

export type LayerActionRecording = StructureActionRecording;
type LayerActionKind = Extract<keyof StructureActionResults, `layers.${string}`>;

export function prepareLayerAction<K extends LayerActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: LayerActionRecording;
}): ReturnType<typeof prepareStructureAction<K>> {
  const { db, context, kind, input, recording } = options;
  if (!["layers.create", "layers.rename", "layers.remove", "layers.reorder"].includes(kind))
    throw Error("Invalid layer action kind");
  return prepareStructureAction({ db, context, kind, input, recording });
}
