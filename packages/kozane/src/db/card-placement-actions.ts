/** Prepare HTTP card position, assignment and stacking writes. */
import {
  prepareServiceAction,
  type ServiceActionRecording,
  type ServiceActionResults,
} from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

export type CardPlacementActionRecording = ServiceActionRecording;
type CardPlacementActionKind = Extract<keyof ServiceActionResults, `cards.${string}`>;

export function prepareCardPlacementAction<K extends CardPlacementActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: CardPlacementActionRecording;
}): ReturnType<typeof prepareServiceAction<K>> {
  const { db, context, kind, input, recording } = options;
  if (
    ![
      "cards.updatePositions",
      "cards.setLayer",
      "cards.setPartition",
      "cards.setStacking",
    ].includes(kind)
  )
    throw Error("Invalid card placement action kind");
  return prepareServiceAction({ db, context, kind, input, recording });
}
