/** Record an explicit workspace-wide repair without allocating entities or clocks. */
import { runActionGroup, type ActionGroupResult } from "@kozane/core/actions";
import type { InventoryRepair } from "../../db/api/inventory.js";
import type { DB, ServiceContext } from "../../db/database.js";
import { runHostedCliAction, prepareCliReferenceAction } from "./reference-action.js";

export async function repairInventoriesWithActions(options: {
  readonly db: DB;
  readonly context: ServiceContext;
}): Promise<{ readonly repair: InventoryRepair; readonly group: ActionGroupResult }> {
  const { db, context } = options;
  const runtime = prepareCliReferenceAction(context);
  const { id, registry, schemaVersion, bindings, value } = runtime;
  const group = await runHostedCliAction(db, runtime, (persistence) =>
    runActionGroup({
      db,
      registry,
      schemaVersion,
      bindings,
      invocation: {
        id,
        kind: "system.repair",
        contractVersion: 1,
        input: { args: {}, body: { target: "inventories" } },
      },
      createContext: (actions, db) => ({ actions, db, value }),
      ...persistence,
    }),
  );
  return { repair: group.result as InventoryRepair, group };
}
