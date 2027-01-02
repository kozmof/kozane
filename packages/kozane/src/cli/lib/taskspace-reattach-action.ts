/** Own the host's discovery decision and keep its local attachment update before publication. */
import { runActionGroup, type ActionGroupResult } from "@kozane/core/actions";
import { prepareInput, type TaskspaceReattachInput } from "@kozane/core/services";
import { type DB, type Tx, type ServiceContext } from "../../db/database.js";
import { runHostedCliAction, prepareCliReferenceAction } from "./reference-action.js";

export async function reattachTaskspaceWithActions(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly taskspaceId: string;
  readonly input: TaskspaceReattachInput;
  readonly completeLocal?: (tx: Tx) => Promise<void>;
}): Promise<ActionGroupResult> {
  const { db, context, taskspaceId, input, completeLocal } = options;
  if (typeof taskspaceId !== "string" || taskspaceId.length === 0)
    throw Error("Taskspace ID is required");
  const body = prepareInput(input);
  const runtime = prepareCliReferenceAction(context, completeLocal);
  return runHostedCliAction(db, runtime, (persistence) =>
    runActionGroup({
      db,
      ...runtime,
      ...persistence,
      invocation: {
        id: runtime.id,
        kind: "taskspaces.reattach",
        contractVersion: 1,
        input: { args: { taskspaceId }, body },
      },
      createContext: (actions, db) => ({ actions, db, value: runtime.value }),
    }),
  );
}
