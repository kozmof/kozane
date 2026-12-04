/** Remove shared identity after a host has decided to keep or skip its directory. */
import { eq } from "drizzle-orm";
import { ConflictError } from "@kozane/core/services";
import { prepareServiceAction, type ServiceActionRecording } from "./service-actions.js";
import { taskspaceTable, cardTable } from "./schema.js";
import type { DB, ServiceContext } from "./database.js";
import {
  ownTaskspaceHostTarget,
  readTaskspaceHostTarget,
  readTaskspaceHostAttachment as attachment,
  sameTaskspaceHostValue as same,
  type TaskspaceHostTarget,
} from "./taskspace-host-target.js";
export type TaskspaceRemovalRecording = ServiceActionRecording;
export type TaskspaceRemovalTarget = TaskspaceHostTarget;
export function prepareTaskspaceRemovalAction(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly namespaceId: string;
  readonly taskspaceId: string;
  readonly expected: TaskspaceRemovalTarget;
  readonly recording?: TaskspaceRemovalRecording;
}): ReturnType<typeof prepareServiceAction<"taskspaces.remove">> {
  const { db, context, namespaceId, taskspaceId, expected, recording } = options;
  const target = ownTaskspaceHostTarget(expected, "removal");
  let local: Awaited<ReturnType<typeof attachment>>;
  return prepareServiceAction({
    db,
    context,
    kind: "taskspaces.remove",
    input: { args: { namespaceId, taskspaceId } },
    recording,
    beforeLocal: async (tx) => {
      const current = await readTaskspaceHostTarget(tx, namespaceId, taskspaceId);
      if (!same(current, target))
        throw new ConflictError("Taskspace changed before shared removal");
      local = await attachment(tx, taskspaceId);
    },
    completeLocal: async (tx) => {
      if (
        (await tx
          .select({ id: taskspaceTable.id })
          .from(taskspaceTable)
          .where(eq(taskspaceTable.id, taskspaceId))
          .get()) ||
        (await tx
          .select({ id: cardTable.id })
          .from(cardTable)
          .where(eq(cardTable.taskspaceId, taskspaceId))
          .get())
      )
        throw Error("Taskspace removal did not clear shared identity and card links");
      if (!same(await attachment(tx, taskspaceId), local))
        throw Error("Taskspace attachment changed during shared removal");
    },
  });
}
