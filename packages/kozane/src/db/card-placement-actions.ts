/** Prepare HTTP card position, assignment, stacking and namespace moves. */
import { prepareHostedServiceAction, type ServiceActionResults } from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

type CardPlacementActionKind = Extract<
  keyof ServiceActionResults,
  | "cards.move"
  | "cards.updatePositions"
  | "cards.setLayer"
  | "cards.setPartition"
  | "cards.setStacking"
>;

export function prepareCardPlacementAction<K extends CardPlacementActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
}): ReturnType<typeof prepareHostedServiceAction<K>> {
  const { db, context, kind, input } = options;
  if (
    ![
      "cards.move",
      "cards.updatePositions",
      "cards.setLayer",
      "cards.setPartition",
      "cards.setStacking",
    ].includes(kind)
  )
    throw Error("Invalid card placement action kind");
  return prepareHostedServiceAction({ db, context, kind, input });
}
