/** Record an explicit workspace-wide repair without allocating entities or clocks. */
import { runActionGroup, type ActionGroupResult } from "@kozane/core/actions";
import type { InventoryRepair } from "../../db/api/inventory.js";
import type { DB, ServiceContext } from "../../db/database.js";
import {
  runCliAction,
  prepareCliReferenceAction,
  type CliActionRecording,
} from "./reference-action.js";

export async function repairInventoriesWithActions(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly recording?: CliActionRecording;
}): Promise<{ readonly repair: InventoryRepair; readonly group: ActionGroupResult }> {
  const { db, context, recording } = options;
  const runtime = prepareCliReferenceAction(context, recording);
  const { id, registry, schemaVersion, bindings, value } = runtime;
  const group = await runCliAction(db, runtime, (persistence) =>
    runActionGroup({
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
      ...persistence,
    }),
  );
  return { repair: group.result as InventoryRepair, group };
}
