/** Record parsed batch creation as one version 4 child with shared ID and clock bindings. */
import { composeActionsV4, type ActionGroupResult } from "@kozane/core/actions";
import type { DB, ServiceContext } from "../../db/database.js";
import type { Inventory } from "../../db/api/types.js";
import {
  cardCreationReaders,
  ownCardCreationReferences,
  type CardCreationReferences,
  type CardCreationTargets,
} from "./card-create-action.js";
import { ownStringArray } from "./string-array-input.js";
import {
  runCliAction,
  prepareCliReferenceActionV4,
  type CliActionRecording,
} from "./reference-action.js";

export async function createCardBatchWithActions(
  options: CardCreationReferences & {
    readonly db: DB;
    readonly context: ServiceContext;
    readonly contents: readonly string[];
    readonly x?: number;
    readonly y?: number;
    readonly recording?: CliActionRecording;
  },
): Promise<
  CardCreationTargets & {
    readonly inventory: Inventory;
    readonly ids: string[];
    readonly group: ActionGroupResult;
  }
> {
  const { db, context, contents: supplied, x = 0, y = 0, recording } = options;
  const references = ownCardCreationReferences(options),
    contents = ownStringArray(supplied, "Invalid batch card contents");
  if (![x, y].every((value) => typeof value === "number" && Number.isFinite(value)))
    throw Error("Invalid card position");
  const runtime = prepareCliReferenceActionV4(context, recording);
  let resolved: CardCreationTargets | undefined,
    created: { inventory: Inventory; ids: string[] } | undefined;
  const group = await runCliAction(db, runtime, (persistence) =>
    composeActionsV4({
      db,
      ...runtime,
      ...persistence,
      readers: cardCreationReaders,
      operation: async (actions) => {
        resolved = await actions.read("creationTargets", references);
        created = (await actions.dispatch(["create"], "cards.createBatch", {
          args: { namespaceId: resolved.namespaceId },
          body: {
            partitionId: resolved.partitionId,
            layerId: resolved.layerId,
            ...(resolved.scopeId === undefined ? {} : { scopeId: resolved.scopeId }),
            contents,
            posX: x,
            posY: y,
          },
        })) as { inventory: Inventory; ids: string[] };
      },
    }),
  );
  return { ...resolved!, ...created!, group };
}
