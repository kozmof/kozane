/** Record an explicit workspace-wide repair without allocating entities or clocks. */
import { runActionGroup, type ActionGroupResult } from "@kozane/core/actions";
import type { InventoryRepair } from "../../db/api/inventory.js";
import type { DB, ServiceContext } from "../../db/database.js";
import { prepareCliReferenceAction, type CliActionRecording } from "./reference-action.js";

export async function repairInventoriesWithActions(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly recording?: CliActionRecording;
}): Promise<{ readonly repair: InventoryRepair; readonly group: ActionGroupResult }> {
  const { db, context, recording } = options;
  const { id, registry, schemaVersion, bindings, value, enter, leave, complete } =
    prepareCliReferenceAction(context, recording);
  const group = await runActionGroup({
    db,
    registry,
    schemaVersion,
    bindings,
    invocation: {
      id,
      kind: "system.repair",
      contractVersion: 3,
      input: { args: {}, body: { target: "inventories" } },
    },
    createContext: (actions, db) => ({ actions, db, value }),
    enter,
    leave,
    complete,
  });
  return { repair: group.result as InventoryRepair, group };
}
