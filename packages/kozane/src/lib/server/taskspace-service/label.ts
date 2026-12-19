import type { DB } from "../../../db/database.js";
import {
  prepareTaskspaceLabelAction,
  type TaskspaceLabelRecording,
} from "../../../db/taskspace-label-action.js";
import { readTaskspaceAttachment } from "./attachment.js";
import { createServiceContext } from "../../../services/context.js";
import { NotFoundError } from "../../../services/errors.js";
import { oneAtATime } from "./queue.js";

const context = createServiceContext();

/** Change the shared label and read this device's attachment for the existing client reply. */
export async function renameTaskspaceLabel(
  locals: { db: DB },
  params: { namespaceId: string; taskspaceId: string },
  body: Record<string, unknown>,
  recording?: TaskspaceLabelRecording,
) {
  const { db } = locals;
  const { namespaceId, taskspaceId } = params;
  const execute = prepareTaskspaceLabelAction({
    db,
    namespaceId,
    taskspaceId,
    body,
    context,
    recording,
    readReply: async (db, shared) => {
      // Keep response assembly in the same transaction so a failed read cannot publish
      // an error after the label has already committed.
      const host = await readTaskspaceAttachment(db, shared.id);
      if (!host) throw new NotFoundError("Taskspace");
      return { id: shared.id, name: shared.name, path: host.path, pathKind: host.pathKind };
    },
  });
  return oneAtATime(taskspaceId, async () => (await execute()).reply);
}
