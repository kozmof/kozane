import { sql } from "drizzle-orm";
import { withTx, withReadTx, type DB, type Tx, type ReadTx } from "../../../core/src/database.js";
import { createServiceContext } from "../../../core/src/services/context.js";
// Both parity configurations identify the database fixture by its test-utils path.
import { createTestDB } from "../test-utils/db.js";
import { defineActionRegistry } from "../../../core/src/actions/registry.js";
import { createActionBindings, actionBindingPath } from "../../../core/src/actions/bindings.js";
import {
  runActionGroupAtBoundary,
  type ActionFrameAccess,
  type ActionExecutionRecord,
  type ActionGroupResult,
} from "../../../core/src/actions/execution.js";
import {
  publishOriginActionHistory,
  publishLaterActionHistory,
  type LaterHistoryPublication,
  type OriginHistoryPublication,
} from "../../../core/src/actions/history-writer.js";
import { sharedRecoveryPlan } from "../../../core/src/actions/shared-recovery.js";
import { canonicalSchemaManifest } from "../../../core/src/generated/schema-manifest.js";
import { migrations } from "../../../core/src/generated/migrations.js";
import { captureRowSql, decodeCapturedRow } from "../../../core/src/actions/sql-codec.js";
import { renameInTx } from "../../../core/src/services/internal/namespaces.js";
import {
  withActionReplayTransaction,
  type ActionReplaySession,
} from "../../../core/src/actions/replay.js";
import type { ProjectionRow } from "../../../core/src/actions/projection.js";
import { createActionHistoryCaptureHooks } from "../../../core/src/actions/history-capture.js";

type Context = { db: Tx; actions: ActionFrameAccess };
type Effect = OriginHistoryPublication["effects"][number];
const metadata = {
  deviceId: "device",
  epochId: "epoch",
  hlc: "1:0",
  schemaVersion: migrations.at(-1)!.idx,
};
export async function captureHistorySharedRows(tx: Tx | ReadTx): Promise<ProjectionRow[]> {
  const rows: ProjectionRow[] = [];
  for (const table of sharedRecoveryPlan.loadOrder) {
    for (const row of await tx.values(
      sql`SELECT ${sql.raw(captureRowSql(table.columns))} FROM ${sql.identifier(table.name)}`,
    ))
      rows.push({ table: table.name, row: decodeCapturedRow(String(row[0])) });
  }
  return rows;
}
export async function captureHistoryWriterState(db: DB) {
  return withReadTx(db, captureHistoryWriterTransactionState);
}
export async function captureHistoryWriterTransactionState(tx: Tx | ReadTx) {
  const result: Record<string, unknown> = {};
  for (const table of canonicalSchemaManifest.filter((entry) => entry.type === "table"))
    result[table.name] = (
      await tx.values(
        sql`SELECT ${sql.raw(captureRowSql(table.columns!.map((column) => String(column[1]))))} FROM ${sql.identifier(table.name)}`,
      )
    )
      .map((row) => row[0])
      .sort();
  result.sequence = (
    await tx.values(
      sql`SELECT name,CAST(seq AS TEXT),typeof(seq) FROM sqlite_sequence ORDER BY name`,
    )
  ).map((row) => [row[0], row[1], row[2]]);
  result.schema = (
    await tx.values(sql`SELECT type,name,sql FROM sqlite_schema ORDER BY type,name`)
  ).map((row) => [row[0], row[1], row[2]]);
  return result;
}
export async function originHistoryWriterFixture() {
  const db = (await createTestDB()) as unknown as DB;
  await db.run(sql`INSERT INTO namespace VALUES('n','Seed'||char(0)||'🪁',1)`);
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','Inbox',1)`,
  );
  await db.run(sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l','n','Base',1)`);
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('retained','p','l','Exact',9223372036854775807,-9223372036854775808)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','opaque'||char(0)||'path','workspace_relative',9007199254740993)`,
  );
  let allocation = 0,
    runNumber = 0;
  async function run(
    options: {
      empty?: boolean;
      capture?: boolean;
      childName?: string;
      skipNoop?: boolean;
      skipWrite?: boolean;
      later?: {
        source: LaterHistoryPublication["source"];
        original: ActionGroupResult;
        session?: ActionReplaySession;
      };
      mutate?: (input: any) => void;
      publish?: (tx: Tx) => Promise<void>;
      commitFailure?: boolean;
    } = {},
  ) {
    const runId = `run-${++runNumber}`,
      effects: Effect[] = [],
      orders = new Map<string, number>();
    const capture = options.capture
      ? createActionHistoryCaptureHooks(
          { ...metadata, id: `${runId}-set`, source: options.later?.source ?? "origin" },
          options.publish,
        )
      : undefined;
    let baseline: ProjectionRow[] = [];
    const change = async (
      context: Context,
      table: string,
      operation: Effect["op"],
      work: () => Promise<unknown>,
    ) => {
      if (capture) {
        await work();
        return;
      }
      const before = (await captureHistorySharedRows(context.db)).filter(
        (row) => row.table === table,
      );
      await work();
      const after = (await captureHistorySharedRows(context.db)).filter(
        (row) => row.table === table,
      );
      effects.push({
        ord: effects.length,
        actionId: context.actions.id,
        executionOrd: orders.get(context.actions.id)!,
        table,
        op: operation,
        key: { id: ["text", table === "namespace" ? "n" : "transient"] },
        before: operation === "I" ? null : before[0].row,
        after: operation === "D" ? null : after[0].row,
      });
    };
    const registry = defineActionRegistry<
      { root: unknown; noop: unknown; write: unknown },
      Context
    >({
      contractVersion: 1,
      schemaVersions: [metadata.schemaVersion],
      definitions: {
        root: {
          eligibility: "syncable",
          prepare: (value) => value,
          replay: async (_input, { context }) => {
            if (!options.empty)
              await change(context, "namespace", "U", () =>
                renameInTx(context.db, createServiceContext(), "n", { name: "First" }),
              );
            if (!options.skipNoop) await context.actions.child(["noop"], "noop", {});
            if (!options.empty) {
              if (!options.skipWrite)
                await context.actions.child(["write"], "write", {
                  name: options.childName ?? "Child",
                });
              await change(context, "namespace", "U", () =>
                renameInTx(context.db, createServiceContext(), "n", { name: "Final" }),
              );
            }
            return "finished";
          },
        },
        noop: {
          eligibility: "syncable",
          prepare: (value) => value,
          replay: async () => "no effect",
        },
        write: {
          eligibility: "syncable",
          prepare: (value) => value,
          replay: async (input, { context, bindings }) => {
            bindings.entityId(actionBindingPath("write", "retained"));
            await change(context, "namespace", "U", () =>
              renameInTx(context.db, createServiceContext(), "n", input as Record<string, unknown>),
            );
            await change(context, "scope", "I", () =>
              context.db.run(sql`INSERT INTO scope VALUES('transient','Temporary')`),
            );
            await change(context, "scope", "D", () =>
              context.db.run(sql`DELETE FROM scope WHERE id='transient'`),
            );
          },
        },
      },
    });
    const groupOptions = {
      registry,
      schemaVersion: metadata.schemaVersion,
      invocation: options.later?.original.invocation ?? {
        id: runId,
        kind: "root",
        contractVersion: 1,
        input: {},
      },
      bindings: options.later
        ? createActionBindings({ mode: "replay", bindings: options.later.original.generated })
        : createActionBindings({
            mode: "record",
            allocateId: () => `allocation-${++allocation}`,
            now: () => 1700000000,
          }),
      createContext: (actions: ActionFrameAccess, db: Tx) => ({ actions, db }),
      enter: async (_tx: Tx, entry: Omit<ActionExecutionRecord, "generated">) => {
        orders.set(entry.id, entry.executionOrd);
        await capture?.enter(_tx, entry);
      },
      leave: capture?.leave,
      complete: async (tx: Tx, group: ActionGroupResult) => {
        if (capture) {
          await capture.complete(tx, group);
          return;
        }
        const input: OriginHistoryPublication = {
          ...metadata,
          id: `${runId}-set`,
          invocation: group.invocation,
          generated: group.generated,
          executions: group.executions,
          baseline,
          effects,
        };
        const mutable = structuredClone(
          options.later ? { ...input, source: options.later.source } : input,
        );
        options.mutate?.(mutable);
        if (options.later)
          await publishLaterActionHistory(tx, mutable as LaterHistoryPublication, options.publish);
        else await publishOriginActionHistory(tx, mutable, options.publish);
      },
    };
    const commitFailure = async (tx: Tx) => {
      if (!options.commitFailure) return;
      await tx.run(sql`CREATE TABLE deferred_parent(id TEXT PRIMARY KEY)`);
      await tx.run(
        sql`CREATE TABLE deferred_child(id TEXT REFERENCES deferred_parent(id) DEFERRABLE INITIALLY DEFERRED)`,
      );
      await tx.run(sql`INSERT INTO deferred_child VALUES('missing')`);
    };
    if (options.later) {
      const replay = async (session: ActionReplaySession) => {
        if (!capture) baseline = await captureHistorySharedRows(session.db);
        const result = await session.replay(groupOptions);
        await commitFailure(session.db);
        return result;
      };
      return options.later.session
        ? replay(options.later.session)
        : withActionReplayTransaction(db, replay);
    }
    return runActionGroupAtBoundary(groupOptions, (execute) =>
      withTx(db, async (tx) => {
        if (!capture) baseline = await captureHistorySharedRows(tx);
        const result = await execute(tx);
        await commitFailure(tx);
        return result;
      }),
    );
  }
  return { db, run };
}
