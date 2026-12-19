import { sql } from "drizzle-orm";
import { withTx, type DB, type Tx } from "../database.js";
import { configureActionConnection, verifyActionConnection } from "./connection.js";
import {
  ActionExecutionError,
  runActionGroupAtBoundary,
  type ActionGroupOptions,
  type ActionGroupResult,
} from "./execution.js";

export interface ActionReplaySession {
  /** Trusted orchestration may update reconciliation state between awaited roots. */
  readonly db: Tx;
  replay<Inputs extends object, C>(
    options: ActionGroupOptions<Inputs, C>,
  ): Promise<ActionGroupResult>;
}

export interface ActionRecordingSession {
  /** Trusted preflight and host-local work share the transaction with awaited roots. */
  readonly db: Tx;
  record<Inputs extends object, C>(
    options: ActionGroupOptions<Inputs, C>,
  ): Promise<ActionGroupResult>;
}

interface ActionRootSession {
  readonly db: Tx;
  execute<Inputs extends object, C>(
    options: ActionGroupOptions<Inputs, C>,
  ): Promise<ActionGroupResult>;
}

export class ActionReplayCleanupError extends Error {
  override readonly name = "ActionReplayCleanupError";
  readonly code = "action-replay-cleanup";
  constructor(
    cause: unknown,
    readonly cleanupFailure: unknown,
  ) {
    super("Replay savepoint cleanup failed; the outer transaction must roll back", { cause });
  }
}

export class ActionRecordingCleanupError extends Error {
  override readonly name = "ActionRecordingCleanupError";
  readonly code = "action-recording-cleanup";
  constructor(
    cause: unknown,
    readonly cleanupFailure: unknown,
  ) {
    super("Recording savepoint cleanup failed; the outer transaction must roll back", { cause });
  }
}

/** Opt-in reconciliation boundary. No retries, failure classification or durable outcomes. */
export function withActionReplayTransaction<T>(
  db: DB,
  operation: (session: ActionReplaySession) => Promise<T>,
): Promise<T> {
  return withActionRootTransaction(db, "replay", (session) =>
    operation(Object.freeze({ db: session.db, replay: session.execute })),
  );
}

/** Own one outer commit while recording sequential roots under independent savepoints. */
export function withActionRecordingTransaction<T>(
  db: DB,
  operation: (session: ActionRecordingSession) => Promise<T>,
): Promise<T> {
  return withActionRootTransaction(db, "record", (session) =>
    operation(Object.freeze({ db: session.db, record: session.execute })),
  );
}

function withActionRootTransaction<T>(
  db: DB,
  mode: "record" | "replay",
  operation: (session: ActionRootSession) => Promise<T>,
): Promise<T> {
  const label = mode === "record" ? "Recording" : "Replay";
  return withTx(db, async (tx) => {
    const executeConnection = (statement: string) => tx.values(sql.raw(statement));
    await configureActionConnection(executeConnection);
    let open = true;
    let failed = false;
    let firstFailure: unknown;
    let ordinal = 0;
    let preparing = false;
    let pending: Promise<void> | null = null;
    const fail = (cause: unknown) => {
      if (!failed) {
        failed = true;
        firstFailure = cause;
      }
      return firstFailure;
    };
    const check = () => {
      if (failed) throw firstFailure;
    };
    async function savepoint(
      execute: (tx: Tx) => Promise<ActionGroupResult>,
    ): Promise<ActionGroupResult> {
      check();
      const name = `kozane_action_${mode === "record" ? "record" : "replay"}_${++ordinal}`;
      try {
        await tx.run(sql.raw(`SAVEPOINT ${name}`));
      } catch (cause) {
        throw fail(cause);
      }
      try {
        check();
        const result = await execute(tx);
        check();
        try {
          await tx.run(sql.raw(`RELEASE SAVEPOINT ${name}`));
        } catch (cause) {
          throw fail(cause);
        }
        return result;
      } catch (cause) {
        try {
          await tx.run(sql.raw(`ROLLBACK TO SAVEPOINT ${name}`));
          await tx.run(sql.raw(`RELEASE SAVEPOINT ${name}`));
        } catch (cleanupFailure) {
          throw fail(
            mode === "record"
              ? new ActionRecordingCleanupError(cause, cleanupFailure)
              : new ActionReplayCleanupError(cause, cleanupFailure),
          );
        }
        throw cause;
      }
    }
    const session: ActionRootSession = Object.freeze({
      db: tx,
      execute<Inputs extends object, C>(options: ActionGroupOptions<Inputs, C>) {
        let promise: Promise<ActionGroupResult>;
        let reserved = false;
        try {
          if (!open) throw new ActionExecutionError(`${label} transaction has closed`);
          check();
          if (pending || preparing)
            throw fail(new ActionExecutionError(`${label} roots must run sequentially`));
          // Reserve admission before option getters or input copying can start another root.
          preparing = true;
          reserved = true;
          const {
            schemaVersion,
            registry,
            invocation,
            bindings,
            createContext,
            enter,
            leave,
            complete,
          } = options;
          check();
          const bindingMode = bindings.mode;
          check();
          if (bindingMode !== mode)
            throw new ActionExecutionError(
              mode === "replay"
                ? "Replay savepoints require recorded bindings"
                : "Recording savepoints require recording bindings",
            );
          promise = runActionGroupAtBoundary(
            {
              schemaVersion,
              registry,
              invocation,
              bindings,
              createContext,
              enter,
              leave,
              complete,
            },
            savepoint,
          );
          const settled = promise.then(
            () => {
              pending = null;
            },
            () => {
              pending = null;
            },
          );
          pending = settled;
        } catch (cause) {
          promise = Promise.reject(cause);
        } finally {
          if (reserved) preparing = false;
        }
        // Observe ignored failures while still returning the original rejection to callers.
        void promise.catch(() => {});
        return promise;
      },
    });
    let result: T | undefined;
    try {
      result = await operation(session);
    } catch (cause) {
      fail(cause);
    }
    open = false;
    if (pending) {
      fail(new ActionExecutionError(`${label} transaction returned with an outstanding root`));
      await pending;
    }
    check();
    await verifyActionConnection(executeConnection);
    check();
    return result as T;
  });
}
