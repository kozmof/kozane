/** Resolve namespaces before recording warp and inventory creation with bound entity IDs. */
import {
  composeActionsV3,
  defineCompositionReader,
  type ActionGroupResult,
} from "@kozane/core/actions";
import type { DB, ServiceContext } from "../../db/database.js";
import type { Warp, Inventory } from "../../db/api/types.js";
import { namespaceTable } from "../../db/schema.js";
import { checkedInventoryName } from "./inventory-action.js";
import { pickNamespaceId } from "./namespace-selection.js";
import {
  runCliAction,
  prepareCliReferenceAction,
  type CliActionRecording,
} from "./reference-action.js";

type Request = { namespace?: string; x: number; y: number };
type Options = Request & {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly recording?: CliActionRecording;
};

function ownRequest(input: unknown): Request {
  const value = input as Request;
  if (
    !value ||
    (value.namespace !== undefined && typeof value.namespace !== "string") ||
    typeof value.x !== "number" ||
    !Number.isFinite(value.x) ||
    typeof value.y !== "number" ||
    !Number.isFinite(value.y)
  )
    throw Error("Invalid resource creation request");
  return {
    x: value.x,
    y: value.y,
    ...(value.namespace === undefined ? {} : { namespace: value.namespace }),
  };
}

const readers = {
  namespaceTarget: defineCompositionReader({
    prepare: ownRequest,
    async read(db, request: Request): Promise<string> {
      const namespaces = await db
        .select({ id: namespaceTable.id, isDefault: namespaceTable.isDefault })
        .from(namespaceTable);
      return pickNamespaceId(namespaces, request.namespace);
    },
  }),
};

export async function createWarpWithActions(options: Options): Promise<{
  readonly namespaceId: string;
  readonly warp: Warp;
  readonly group: ActionGroupResult;
}> {
  const { db, context, recording } = options;
  const request = ownRequest(options);
  const runtime = prepareCliReferenceAction(context, recording);
  let namespaceId: string | undefined, warp: Warp | undefined;
  const group = await runCliAction(db, runtime, (persistence) =>
    composeActionsV3({
      db,
      ...runtime,
      ...persistence,
      readers,
      operation: async (actions) => {
        namespaceId = await actions.read("namespaceTarget", request);
        warp = (await actions.dispatch(["create"], "warps.create", {
          args: { namespaceId },
          body: { posX: request.x, posY: request.y },
        })) as Warp;
      },
    }),
  );
  return { namespaceId: namespaceId!, warp: warp!, group };
}

export async function createInventoryWithActions(
  options: Options & { readonly name?: string },
): Promise<{
  readonly namespaceId: string;
  readonly inventory: Inventory;
  readonly group: ActionGroupResult;
}> {
  const { db, context, name, recording } = options;
  const request = ownRequest(options);
  if (name !== undefined && typeof name !== "string") throw Error("Invalid inventory name");
  const runtime = prepareCliReferenceAction(context, recording);
  let namespaceId: string | undefined, inventory: Inventory | undefined;
  const group = await runCliAction(db, runtime, (persistence) =>
    composeActionsV3({
      db,
      ...runtime,
      ...persistence,
      readers,
      operation: async (actions) => {
        namespaceId = await actions.read("namespaceTarget", request);
        inventory = (await actions.dispatch(["create"], "inventories.create", {
          args: { namespaceId },
          body: {
            posX: request.x,
            posY: request.y,
            ...(name === undefined ? {} : { name: checkedInventoryName(name) }),
          },
        })) as Inventory;
      },
    }),
  );
  return { namespaceId: namespaceId!, inventory: inventory!, group };
}
