/** Durable history storage. Capture and application write guards remain opt-in. */
import { sql } from "drizzle-orm";
import {
  sqliteTable,
  text,
  integer,
  primaryKey,
  uniqueIndex,
  index,
  check,
  foreignKey,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";

export const actionTable = sqliteTable(
  "action",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    id: text("id").notNull(),
    rootId: text("root_id")
      .notNull()
      .references((): AnySQLiteColumn => actionTable.id),
    parentId: text("parent_id").references((): AnySQLiteColumn => actionTable.id),
    kind: text("kind").notNull(),
    contractVersion: integer("contract_ver").notNull(),
    input: text("input").notNull(),
    generated: text("generated").notNull(),
    hlc: text("hlc").notNull(),
    deviceId: text("device_id").notNull(),
    epochId: text("epoch_id").notNull(),
    schemaVersion: integer("schema_ver").notNull(),
  },
  (t) => [
    uniqueIndex("action_id").on(t.id),
    index("action_root").on(t.rootId),
    check("action_sequence", sql`${t.seq}>0`),
    check(
      "action_identity",
      sql`length(trim(${t.id})) BETWEEN 1 AND 1000 AND instr(${t.id},char(0))=0 AND length(trim(${t.kind})) BETWEEN 1 AND 1000 AND instr(${t.kind},char(0))=0 AND length(trim(${t.deviceId})) BETWEEN 1 AND 1000 AND instr(${t.deviceId},char(0))=0 AND length(trim(${t.epochId})) BETWEEN 1 AND 1000 AND instr(${t.epochId},char(0))=0 AND length(trim(${t.hlc})) BETWEEN 1 AND 1000 AND instr(${t.hlc},char(0))=0`,
    ),
    check(
      "action_tree",
      sql`(${t.id}=${t.rootId} AND ${t.parentId} IS NULL) OR (${t.id}<>${t.rootId} AND ${t.parentId} IS NOT NULL AND ${t.parentId}<>${t.id})`,
    ),
    check(
      "action_versions",
      sql`typeof(${t.contractVersion})='integer' AND ${t.contractVersion}>0 AND typeof(${t.schemaVersion})='integer' AND ${t.schemaVersion}>=0`,
    ),
    check(
      "action_json",
      sql`json_valid(${t.input}) AND json_valid(${t.generated}) AND json_type(${t.generated})='object'`,
    ),
  ],
);

export const actionEffectSetTable = sqliteTable(
  "action_effect_set",
  {
    id: text("id").primaryKey(),
    rootId: text("root_id")
      .notNull()
      .references(() => actionTable.id),
    source: text("source", { enum: ["origin", "rebase", "authoritative"] }).notNull(),
    complete: integer("complete", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [
    index("action_effect_set_root").on(t.rootId),
    uniqueIndex("action_effect_set_origin")
      .on(t.rootId)
      .where(sql`${t.source}='origin'`),
    check(
      "action_effect_set_identity",
      sql`length(trim(${t.id})) BETWEEN 1 AND 1000 AND instr(${t.id},char(0))=0`,
    ),
    check("action_effect_set_source", sql`${t.source} IN ('origin','rebase','authoritative')`),
    check("action_effect_set_complete", sql`${t.complete} IN (0,1)`),
  ],
);

export const actionExecutionTable = sqliteTable(
  "action_execution",
  {
    effectSetId: text("effect_set_id")
      .notNull()
      .references(() => actionEffectSetTable.id),
    actionId: text("action_id")
      .notNull()
      .references(() => actionTable.id),
    parentId: text("parent_id"),
    kind: text("kind").notNull(),
    contractVersion: integer("contract_ver").notNull(),
    executionOrd: integer("execution_ord").notNull(),
    input: text("input").notNull(),
    generated: text("generated").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.effectSetId, t.actionId] }),
    uniqueIndex("action_execution_order").on(t.effectSetId, t.executionOrd),
    foreignKey({
      columns: [t.effectSetId, t.parentId],
      foreignColumns: [t.effectSetId, t.actionId],
    }),
    check(
      "action_execution_order_valid",
      sql`typeof(${t.executionOrd})='integer' AND ${t.executionOrd}>=0 AND ((${t.executionOrd}=0 AND ${t.parentId} IS NULL) OR (${t.executionOrd}>0 AND ${t.parentId} IS NOT NULL))`,
    ),
    check(
      "action_execution_json",
      sql`json_valid(${t.input}) AND json_valid(${t.generated}) AND json_type(${t.generated})='object'`,
    ),
  ],
);

export const actionEffectTable = sqliteTable(
  "action_effect",
  {
    effectSetId: text("effect_set_id").notNull(),
    rootId: text("root_id")
      .notNull()
      .references(() => actionTable.id),
    actionId: text("action_id").notNull(),
    ord: integer("ord").notNull(),
    table: text("tbl").notNull(),
    operation: text("op", { enum: ["I", "U", "D"] }).notNull(),
    rowKey: text("row_key").notNull(),
    before: text("before_image"),
    after: text("after_image"),
  },
  (t) => [
    primaryKey({ columns: [t.effectSetId, t.ord] }),
    foreignKey({
      columns: [t.effectSetId, t.actionId],
      foreignColumns: [actionExecutionTable.effectSetId, actionExecutionTable.actionId],
    }),
    check("action_effect_order", sql`typeof(${t.ord})='integer' AND ${t.ord}>=0`),
    check(
      "action_effect_table",
      sql`${t.table} IN ('namespace','scope','scope_area','partition','layer','warp','inventory','taskspace','card','glue','glue_rel','scope_rel')`,
    ),
    check(
      "action_effect_key",
      sql`json_valid(${t.rowKey}) AND json_type(${t.rowKey})='object' AND json(${t.rowKey})<>'{}'`,
    ),
    check(
      "action_effect_images",
      sql`(${t.operation}='I' AND ${t.before} IS NULL AND ${t.after} IS NOT NULL) OR (${t.operation}='U' AND ${t.before} IS NOT NULL AND ${t.after} IS NOT NULL) OR (${t.operation}='D' AND ${t.before} IS NOT NULL AND ${t.after} IS NULL)`,
    ),
    check(
      "action_effect_json",
      sql`(${t.before} IS NULL OR (json_valid(${t.before}) AND json_type(${t.before})='object')) AND (${t.after} IS NULL OR (json_valid(${t.after}) AND json_type(${t.after})='object'))`,
    ),
  ],
);

export const actionContextTable = sqliteTable(
  "action_context",
  {
    singleton: integer("singleton").primaryKey(),
    rootId: text("root_id").references(() => actionTable.id),
    actionId: text("action_id").references(() => actionTable.id),
    effectSetId: text("effect_set_id").references(() => actionEffectSetTable.id),
    nextOrd: integer("next_ord").notNull().default(0),
    nextExecutionOrd: integer("next_execution_ord").notNull().default(0),
    mode: text("mode", { enum: ["record", "restore", "migrate"] })
      .notNull()
      .default("record"),
  },
  (t) => [
    check("action_context_singleton", sql`${t.singleton}=1`),
    check("action_context_mode", sql`${t.mode} IN ('record','restore','migrate')`),
    check(
      "action_context_counters",
      sql`typeof(${t.nextOrd})='integer' AND ${t.nextOrd}>=0 AND typeof(${t.nextExecutionOrd})='integer' AND ${t.nextExecutionOrd}>=0`,
    ),
    check(
      "action_context_markers",
      sql`(${t.rootId} IS NULL AND ${t.effectSetId} IS NULL AND ${t.actionId} IS NULL AND ${t.nextOrd}=0 AND ${t.nextExecutionOrd}=0) OR (${t.mode}='record' AND ${t.rootId} IS NOT NULL AND ${t.effectSetId} IS NOT NULL)`,
    ),
  ],
);
