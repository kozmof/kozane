/** Remove shared identity after a host has decided to keep or skip its directory. */
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { prepareInput, ConflictError } from "@kozane/core/services";
import { prepareServiceAction, type ServiceActionRecording } from "./service-actions.js";
import { taskspaceTable, taskspaceLocalTable, cardTable } from "./schema.js";
import type { DB, Tx, ServiceContext } from "./database.js";
import type { PathKind } from "../lib/constants.js";
export type TaskspaceRemovalRecording = ServiceActionRecording;
export type TaskspaceRemovalTarget = Readonly<{
  namespaceId: string | null;
  scopeId: string | null;
  name: string;
  path: string | null;
  pathKind: PathKind;
}>;
function attachment(tx: Tx, id: string) {
  return tx
    .select({
      path: taskspaceLocalTable.path,
      pathKind: taskspaceLocalTable.pathKind,
      observationType: sql<string>`typeof(${taskspaceLocalTable.lastSeenAt})`,
      observationBytes: sql<string>`hex(${taskspaceLocalTable.lastSeenAt})`,
      observationReal: sql<
        number | null
      >`CASE WHEN typeof(${taskspaceLocalTable.lastSeenAt})='real' THEN ${taskspaceLocalTable.lastSeenAt} ELSE NULL END`,
    })
    .from(taskspaceLocalTable)
    .where(eq(taskspaceLocalTable.taskspaceId, id))
    .get();
}
function same<T extends object>(actual: T | undefined, expected: T | undefined) {
  return actual === undefined || expected === undefined
    ? actual === expected
    : Object.keys(expected).every((key) =>
        Object.is(actual[key as keyof T], expected[key as keyof T]),
      );
}
export function prepareTaskspaceRemovalAction(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly namespaceId: string;
  readonly taskspaceId: string;
  readonly expected: TaskspaceRemovalTarget;
  readonly recording?: TaskspaceRemovalRecording;
}): ReturnType<typeof prepareServiceAction<"taskspaces.remove">> {
  const { db, context, namespaceId, taskspaceId, expected, recording } = options;
  const target = prepareInput(expected);
  if (
    !target ||
    Object.keys(target).length !== 5 ||
    !["namespaceId", "scopeId", "name", "path", "pathKind"].every((key) =>
      Object.hasOwn(target, key),
    ) ||
    typeof target.name !== "string" ||
    !["workspace_relative", "absolute"].includes(target.pathKind) ||
    [target.namespaceId, target.scopeId, target.path].some(
      (value) => value !== null && typeof value !== "string",
    )
  )
    throw Error("Invalid taskspace removal target");
  let local: Awaited<ReturnType<typeof attachment>>;
  return prepareServiceAction({
    db,
    context,
    kind: "taskspaces.remove",
    input: { args: { namespaceId, taskspaceId } },
    recording,
    beforeLocal: async (tx) => {
      const current = await tx
        .select({
          namespaceId: taskspaceTable.namespaceId,
          scopeId: taskspaceTable.scopeId,
          name: taskspaceTable.name,
          path: taskspaceLocalTable.path,
          pathKind: sql<PathKind>`coalesce(${taskspaceLocalTable.pathKind},'workspace_relative')`,
        })
        .from(taskspaceTable)
        .leftJoin(taskspaceLocalTable, eq(taskspaceLocalTable.taskspaceId, taskspaceTable.id))
        .where(
          and(
            eq(taskspaceTable.id, taskspaceId),
            or(eq(taskspaceTable.namespaceId, namespaceId), isNull(taskspaceTable.namespaceId)),
          ),
        )
        .get();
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
