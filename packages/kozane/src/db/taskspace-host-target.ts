/** Portable host target checks without decoding local observations. */
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { prepareInput } from "@kozane/core/services";
import type { Tx } from "./database.js";
import { taskspaceTable, taskspaceLocalTable } from "./schema.js";
import type { PathKind } from "../lib/constants.js";
export type TaskspaceHostAttachment = {
  path: string | null;
  pathKind: PathKind;
  observationType: string;
  observationBytes: string;
  observationReal: number | null;
};
export type TaskspaceHostTarget = Readonly<{
  namespaceId: string | null;
  scopeId: string | null;
  name: string;
  path: string | null;
  pathKind: PathKind;
}>;
export function readTaskspaceHostAttachment(
  tx: Tx,
  id: string,
): Promise<TaskspaceHostAttachment | undefined> {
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
export function sameTaskspaceHostValue<T extends object>(
  actual: T | undefined,
  expected: T | undefined,
) {
  return actual === undefined || expected === undefined
    ? actual === expected
    : Object.keys(expected).every((key) =>
        Object.is(actual[key as keyof T], expected[key as keyof T]),
      );
}

export function ownTaskspaceHostTarget(
  expected: TaskspaceHostTarget,
  operation: string,
): TaskspaceHostTarget {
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
    throw Error(`Invalid taskspace ${operation} target`);
  return target;
}
export async function readTaskspaceHostTarget(
  tx: Tx,
  namespaceId: string,
  taskspaceId: string,
): Promise<TaskspaceHostTarget | undefined> {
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
  return current;
}
