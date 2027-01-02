import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { withReadTx, withTx, type DB, type ReadTx, type Tx } from "../../../db/database.js";
import { localFileOperationTable } from "../../../db/schema.js";
import { leftDiskUnchanged } from "../disk-unchanged.js";

type Intent = Pick<
  typeof localFileOperationTable.$inferInsert,
  "taskspaceId" | "namespaceId" | "path" | "pathKind" | "intent"
> & {
  kind: "taskspace.file" | "taskspace.directory" | "taskspace.claim";
};
export class LocalOperationError extends Error {
  constructor(
    cause: unknown,
    readonly operationId: string,
    readonly phase: "change" | "confirm",
    /** The disk is unchanged and the record is closed, so there is nothing to recover. */
    readonly settled = false,
  ) {
    super("Local filesystem operation failed", { cause });
  }
}

const REASON_MAX = 1000;

/**
 * How to record failed disk work. A failure that left the disk unchanged closes the record, since
 * inspecting it could find nothing to recover. Every other failure stays pending.
 */
export function failedOperation(error: unknown) {
  const message = String(error);
  if (!leftDiskUnchanged(error))
    return { state: "pending", error: message, abandonedAt: null, abandonReason: null } as const;
  return {
    state: "abandoned",
    error: message,
    abandonedAt: new Date(),
    abandonReason: `Refused without changing the disk: ${message}`
      .replaceAll("\0", "")
      .slice(0, REASON_MAX),
  } as const;
}

/** Match a record that {@link failedOperation} was written to. */
export function failedOperationReceipt(failure: ReturnType<typeof failedOperation>) {
  return and(
    eq(localFileOperationTable.state, failure.state),
    eq(localFileOperationTable.error, failure.error),
    failure.abandonedAt === null
      ? isNull(localFileOperationTable.abandonedAt)
      : eq(localFileOperationTable.abandonedAt, failure.abandonedAt),
    failure.abandonReason === null
      ? isNull(localFileOperationTable.abandonReason)
      : eq(localFileOperationTable.abandonReason, failure.abandonReason),
  );
}

/**
 * The caller owns its taskspace queue. Disk work runs once between database transactions.
 * Verify published results after confirmation triggers, then recheck the receipt before commit.
 */
export async function journalLocalOperation<T, R>(
  db: DB,
  intent: Intent,
  change: (operationId: string) => T | Promise<T>,
  commit: (tx: Tx, result: T, operationId: string) => R | Promise<R>,
  beforeRecord?: (tx: Tx) => Promise<void>,
  verify?: (tx: Tx, response: R) => void | Promise<void>,
  /** A trusted action runner awaits preparation and publication in the same transaction. */
  confirm?: (prepare: (tx: Tx) => Promise<void>, publish: (tx: Tx) => Promise<R>) => Promise<R>,
): Promise<R> {
  if (confirm !== undefined && typeof confirm !== "function")
    throw Error("Invalid local confirmation runner");
  const owned = Object.freeze({
    kind: intent.kind,
    taskspaceId: intent.taskspaceId,
    namespaceId: intent.namespaceId,
    path: intent.path,
    pathKind: intent.pathKind,
    intent: intent.intent,
  });
  const id = randomUUID();
  const createdAt = new Date();
  const identity = and(
    eq(localFileOperationTable.id, id),
    eq(localFileOperationTable.kind, owned.kind),
    eq(localFileOperationTable.taskspaceId, owned.taskspaceId),
    eq(localFileOperationTable.namespaceId, owned.namespaceId),
    eq(localFileOperationTable.path, owned.path),
    eq(localFileOperationTable.pathKind, owned.pathKind),
    eq(localFileOperationTable.intent, owned.intent),
    eq(localFileOperationTable.version, 1),
    eq(localFileOperationTable.createdAt, createdAt),
  );
  const pending = and(
    identity,
    eq(localFileOperationTable.state, "pending"),
    isNull(localFileOperationTable.error),
  );
  async function requirePending(tx: ReadTx | Tx) {
    const row = await tx
      .select({ id: localFileOperationTable.id })
      .from(localFileOperationTable)
      .where(pending)
      .get();
    if (!row) throw new Error("Local filesystem intent changed or is missing");
  }
  await withTx(db, async (tx) => {
    await beforeRecord?.(tx);
    await tx
      .insert(localFileOperationTable)
      .values({ ...owned, id, version: 1, state: "pending", createdAt });
    await requirePending(tx);
  });
  let result: T;
  try {
    await withReadTx(db, requirePending);
    result = await change(id);
  } catch (error) {
    const failure = failedOperation(error);
    try {
      await withTx(db, async (tx) => {
        const recorded = await tx
          .update(localFileOperationTable)
          .set(failure)
          .where(pending)
          .returning({ id: localFileOperationTable.id });
        if (recorded.length !== 1)
          throw new Error("Local filesystem intent changed or is missing", { cause: error });
        const receipt = await tx
          .select({ id: localFileOperationTable.id })
          .from(localFileOperationTable)
          .where(and(identity, failedOperationReceipt(failure)))
          .get();
        if (!receipt)
          throw new Error("Local filesystem error record changed or is missing", { cause: error });
      });
    } catch (recordError) {
      throw new LocalOperationError(
        new AggregateError([error, recordError], "Filesystem operation and error recording failed"),
        id,
        "change",
      );
    }
    throw new LocalOperationError(error, id, "change", failure.state === "abandoned");
  }
  try {
    const publish = async (tx: Tx) => {
      await requirePending(tx);
      const response = await commit(tx, result, id);
      const confirmedAt = new Date();
      const confirmed = await tx
        .update(localFileOperationTable)
        .set({ state: "confirmed", confirmedAt, error: null })
        .where(pending)
        .returning({ id: localFileOperationTable.id });
      if (confirmed.length !== 1) throw new Error("Local filesystem intent changed or is missing");
      await verify?.(tx, response);
      // RETURNING precedes AFTER triggers. Read back the durable confirmation before success.
      const receipt = await tx
        .select({ id: localFileOperationTable.id })
        .from(localFileOperationTable)
        .where(
          and(
            identity,
            eq(localFileOperationTable.state, "confirmed"),
            eq(localFileOperationTable.confirmedAt, confirmedAt),
            isNull(localFileOperationTable.error),
          ),
        )
        .get();
      if (!receipt) throw new Error("Local filesystem confirmation changed or is missing");
      return response;
    };
    return await (confirm ? confirm(requirePending, publish) : withTx(db, publish));
  } catch (error) {
    throw new LocalOperationError(error, id, "confirm");
  }
}
