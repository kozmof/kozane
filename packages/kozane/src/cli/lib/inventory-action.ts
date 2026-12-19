/** Resolve inventory references before recording a rename or deletion. */
import { asc, eq } from "drizzle-orm";
import {
  composeActionsV3,
  defineCompositionReader,
  type ActionGroupResult,
} from "@kozane/core/actions";
import type { DB, ServiceContext } from "../../db/database.js";
import type { Inventory } from "../../db/api/types.js";
import { namespaceTable, inventoryTable } from "../../db/schema.js";
import { NAME_MAX } from "../../lib/constants.js";
import { pickNamespaceId } from "./namespace-selection.js";
import { resolveShortId } from "./short-id.js";
import {
  runCliAction,
  prepareCliReferenceAction,
  type CliActionRecording,
} from "./reference-action.js";

type Request = { inventory: string; namespace?: string } & (
  | { operation: "rename"; name: string }
  | { operation: "delete" }
);
type Resolution = { namespaceId: string; inventory: Inventory; ids: string[] };

export function checkedInventoryName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length > NAME_MAX)
    throw Error(`Inventory name must be ${NAME_MAX} characters or fewer.`);
  return trimmed;
}

function ownRequest(input: unknown): Request {
  const value = input as Request;
  if (
    !value ||
    !["rename", "delete"].includes(value.operation) ||
    typeof value.inventory !== "string" ||
    (value.namespace !== undefined && typeof value.namespace !== "string") ||
    (value.operation === "rename" && typeof value.name !== "string")
  )
    throw Error("Invalid inventory action request");
  return {
    inventory: value.inventory,
    ...(value.namespace === undefined ? {} : { namespace: value.namespace }),
    ...(value.operation === "rename"
      ? { operation: "rename", name: value.name }
      : { operation: "delete" }),
  };
}

const readers = {
  inventoryTarget: defineCompositionReader({
    prepare: ownRequest,
    async read(db, request: Request): Promise<Resolution> {
      const namespaces = await db
        .select({ id: namespaceTable.id, isDefault: namespaceTable.isDefault })
        .from(namespaceTable);
      const namespaceId = pickNamespaceId(namespaces, request.namespace);
      const inventories = await db
        .select()
        .from(inventoryTable)
        .where(eq(inventoryTable.namespaceId, namespaceId))
        .orderBy(asc(inventoryTable.id));
      const ids = inventories.map(({ id }) => id);
      const inventoryId = resolveShortId(request.inventory, ids, "Inventory");
      return { namespaceId, ids, inventory: inventories.find(({ id }) => id === inventoryId)! };
    },
  }),
};

export async function changeInventoryWithActions(
  options: Request & {
    readonly db: DB;
    readonly context: ServiceContext;
    readonly recording?: CliActionRecording;
  },
): Promise<Resolution & { readonly releasedCardIds: string[]; readonly group: ActionGroupResult }> {
  const { db, context, recording } = options;
  const request = ownRequest(options);
  const runtime = prepareCliReferenceAction(context, recording);
  let resolved: Resolution | undefined;
  let saved: Inventory | undefined;
  let releasedCardIds: string[] = [];
  const group = await runCliAction(db, runtime, (persistence) =>
    composeActionsV3({
      db,
      ...runtime,
      ...persistence,
      readers,
      operation: async (actions) => {
        resolved = await actions.read("inventoryTarget", request);
        const args = { namespaceId: resolved.namespaceId, inventoryId: resolved.inventory.id };
        if (request.operation === "rename")
          saved = (await actions.dispatch(["rename"], "inventories.update", {
            args,
            body: { name: checkedInventoryName(request.name) },
          })) as Inventory;
        else
          ({ releasedCardIds } = (await actions.dispatch(["delete"], "inventories.remove", {
            args,
          })) as { releasedCardIds: string[] });
      },
    }),
  );
  return { ...resolved!, inventory: saved ?? resolved!.inventory, releasedCardIds, group };
}
