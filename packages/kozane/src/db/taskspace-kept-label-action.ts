/** Change a shared label while retaining this host's selected directory attachment. */
import { prepareInput, ConflictError, validation } from "@kozane/core/services";
import { prepareServiceAction, type ServiceActionRecording } from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";
import {
  ownTaskspaceHostTarget,
  readTaskspaceHostTarget,
  readTaskspaceHostAttachment,
  sameTaskspaceHostValue,
  type TaskspaceHostTarget,
} from "./taskspace-host-target.js";
export type KeptTaskspaceLabelRecording = ServiceActionRecording;
type Execution = Awaited<ReturnType<ReturnType<typeof prepareServiceAction<"taskspaces.rename">>>>;
type Reply = {
  id: string;
  name: string;
  path: string | null;
  pathKind: TaskspaceHostTarget["pathKind"];
};
export function prepareKeptTaskspaceLabelAction(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly namespaceId: string;
  readonly taskspaceId: string;
  readonly body: Record<string, unknown>;
  readonly expected: TaskspaceHostTarget;
  readonly recording?: KeptTaskspaceLabelRecording;
}): () => Promise<Execution & { reply: Reply }> {
  const { db, context, namespaceId, taskspaceId, body, expected, recording } = options;
  const request = prepareInput(body),
    name = validation.requireBoundedName(request),
    target = ownTaskspaceHostTarget(expected, "label");
  let local: Awaited<ReturnType<typeof readTaskspaceHostAttachment>>, reply: Reply | undefined;
  const execute = prepareServiceAction({
    db,
    context,
    kind: "taskspaces.rename",
    input: { args: { namespaceId, taskspaceId }, body: request },
    recording,
    beforeLocal: async (tx) => {
      if (
        !sameTaskspaceHostValue(await readTaskspaceHostTarget(tx, namespaceId, taskspaceId), target)
      )
        throw new ConflictError("Taskspace changed before shared label update");
      local = await readTaskspaceHostAttachment(tx, taskspaceId);
    },
    completeLocal: async (tx) => {
      const current = await readTaskspaceHostTarget(tx, namespaceId, taskspaceId);
      if (!sameTaskspaceHostValue(current, { ...target, name }))
        throw Error("Taskspace changed during shared label update");
      if (!sameTaskspaceHostValue(await readTaskspaceHostAttachment(tx, taskspaceId), local))
        throw Error("Taskspace attachment changed during shared label update");
      reply = {
        id: taskspaceId,
        name: current!.name,
        path: current!.path,
        pathKind: current!.pathKind,
      };
    },
  });
  return async () => ({ ...(await execute()), reply: reply! });
}
