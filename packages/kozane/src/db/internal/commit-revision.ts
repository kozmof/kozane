import { randomUUID } from "node:crypto";
import type { Client, InStatement, Transaction } from "@libsql/client";
import { configureActionConnection } from "../database.js";
import { WriteQueue } from "./write-queue.js";
import { classifyLibsqlFailure } from "./classify-failure.js";
export interface CommitRevision {
  readonly nonce: string;
  revision: number;
}
const identities = new Map<string, WeakRef<CommitRevision>>();
export function commitRevision(identity?: string): CommitRevision {
  const known = identity ? identities.get(identity)?.deref() : undefined;
  if (known) return known;
  const state = { nonce: randomUUID(), revision: 0 };
  if (identity) identities.set(identity, new WeakRef(state));
  return state;
}
const text = (statement: InStatement) =>
  typeof statement === "string" ? statement : statement.sql;
const firstWord = (statement: InStatement) =>
  text(statement)
    .replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/g, "")
    .match(/^[A-Za-z]+/)?.[0]
    .toUpperCase();
function writes(statement: InStatement): boolean {
  const first = firstWord(statement);
  return first !== undefined && !["SELECT", "EXPLAIN", "VALUES", "PRAGMA"].includes(first);
}
/** A read that starts with WITH must stay outside the queue, because a write may contain it. */
const locks = (statement: InStatement) =>
  writes(statement) &&
  (firstWord(statement) !== "WITH" ||
    /\b(?:INSERT|UPDATE|DELETE|REPLACE)\b(?!\s*\()/i.test(text(statement)));

/**
 * Track standalone statements and outer driver commits without counting transaction queries.
 * Standalone writes take their turn in the queue. The caller queues its own transactions.
 */
export function trackedClient(
  client: Client,
  state: CommitRevision,
  queue: WriteQueue = new WriteQueue(),
): Client {
  const inTurn = <T>(write: boolean, operation: () => Promise<T>) =>
    write ? queue.run(operation) : operation();
  return new Proxy(client, {
    get(target, key) {
      if (key === "execute")
        return async (statement: InStatement) => {
          const result = await inTurn(locks(statement), () => target.execute(statement));
          if (writes(statement)) state.revision++;
          return result;
        };
      if (key === "batch" || key === "migrate")
        return async (statements: InStatement[], mode?: "write" | "read" | "deferred") => {
          const result = await inTurn(key === "migrate" || statements.some(locks), () =>
            key === "migrate" ? target.migrate(statements) : target.batch(statements, mode),
          );
          if (statements.some(writes)) state.revision++;
          return result;
        };
      if (key === "transaction")
        return async (mode?: "write" | "read" | "deferred") => {
          let transaction: Transaction;
          try {
            transaction = await target.transaction(mode);
          } catch (cause) {
            if (target.protocol === "file" && classifyLibsqlFailure(cause).kind === "transient") {
              // A failed prepared BEGIN can leave a busy VM on the idle libsql connection.
              // Replace that connection, without entering or retrying the application callback.
              try {
                await target.reconnect();
                await configureActionConnection(
                  async (statement) => (await target.execute(statement)).rows,
                );
              } catch (reconnectError) {
                target.close();
                throw new AggregateError(
                  [cause, reconnectError],
                  "Transaction start and connection recovery failed",
                  { cause: reconnectError },
                );
              }
            }
            throw cause;
          }
          let committed = false;
          return new Proxy(transaction, {
            get(tx, prop) {
              if (prop === "commit")
                return async () => {
                  // Local libsql's prepared COMMIT retains a lock after a deferred
                  // constraint failure, even after rollback. Its exec path releases
                  // the failed statement so the next transaction can commit.
                  if (target.protocol === "file") await tx.executeMultiple("COMMIT");
                  else await tx.commit();
                  if (!committed && mode !== "read" && mode !== "deferred") {
                    committed = true;
                    state.revision++;
                  }
                };
              const value = Reflect.get(tx, prop, tx);
              return typeof value === "function" ? value.bind(tx) : value;
            },
          }) as Transaction;
        };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
