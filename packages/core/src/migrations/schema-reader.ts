import type {
  SchemaQuery,
  SchemaManifest,
  SchemaObject,
  SchemaRow,
  SchemaValue,
} from "../schema-types.js";

const immutableSqlTokens = new WeakSet<object>();
/** Freeze the generated manifest and comparison results recursively. */
export function freezeSchema<T>(value: T): T {
  if (value !== null && typeof value === "object" && !immutableSqlTokens.has(value)) {
    for (const child of Object.values(value)) freezeSchema(child);
    Object.freeze(value);
  }
  return value;
}
function row(values: readonly unknown[]): SchemaRow {
  return values.map((value) => {
    if (
      value === null ||
      typeof value === "string" ||
      (typeof value === "number" && Number.isFinite(value))
    )
      return value;
    throw new Error("Invalid schema introspection value");
  });
}

const normalizedSql = new Map<string, readonly string[]>();
let normalizedSqlSize = 0;
const normalizedSqlLimit = 1_000_000;

function normalizedSchemaTokens(sql: string): readonly string[] {
  const cached = normalizedSql.get(sql);
  if (cached) return cached;
  const tokens: string[] = [];
  let rest = sql;
  while (rest.length) {
    const ignored = /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)/.exec(rest);
    if (ignored) {
      rest = rest.slice(ignored[0].length);
      continue;
    }
    const token =
      /^(?:'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|[\p{L}\p{N}_$]+|->>|->|\|\||<=|>=|<>|!=|==|.)/u.exec(
        rest,
      );
    if (!token) throw new Error("Unsupported schema SQL");
    tokens.push(token[0]);
    rest = rest.slice(token[0].length);
  }
  while (tokens.at(-1) === ";") tokens.pop();
  // Cache only pure tokenization, never a database observation or validation result.
  // These arrays contain only tokens produced above, so a shallow freeze owns
  // the complete value. Avoid traversing every token again for each manifest.
  const owned = Object.freeze(tokens);
  immutableSqlTokens.add(owned);
  if (sql.length <= normalizedSqlLimit / 8) {
    while (normalizedSql.size >= 512 || normalizedSqlSize + sql.length > normalizedSqlLimit) {
      const oldest = normalizedSql.keys().next().value!;
      normalizedSql.delete(oldest);
      normalizedSqlSize -= oldest.length;
    }
    normalizedSql.set(sql, owned);
    normalizedSqlSize += sql.length;
  }
  return owned;
}

/** Ignore whitespace/comments outside quoted tokens. Preserve identifier and literal spelling. */
export function normalizeSchemaSql(sql: string): string[] {
  // Public callers still receive mutable, independent token arrays.
  return [...normalizedSchemaTokens(sql)];
}

const observedObjects = new WeakSet<SchemaObject>();
const tokenStrings = new WeakMap<readonly string[], string>();
const comparisonParts = new WeakMap<SchemaObject, Readonly<{ sql: string; metadata: string }>>();

/** Reuse pure serialization only for immutable records created by this reader. */
export function observedSchemaObjectParts(object: SchemaObject) {
  if (!observedObjects.has(object)) return undefined;
  const existing = comparisonParts.get(object);
  if (existing) return existing;
  let serialized = "null";
  if (object.sql !== null) {
    serialized = tokenStrings.get(object.sql) ?? JSON.stringify(object.sql);
    tokenStrings.set(object.sql, serialized);
  }
  const parts = Object.freeze({
    sql: serialized,
    metadata: JSON.stringify({ ...object, sql: null }),
  });
  comparisonParts.set(object, parts);
  return parts;
}

/** Read all application schema objects, excluding SQLite-owned objects and statistics. */
export async function readSchemaManifest(query: SchemaQuery): Promise<SchemaManifest> {
  const objects = await query(
    "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY type, name",
  );
  // Read every table in five round trips, including on worker-backed adapters.
  // Each invocation still inspects the current schema in its owning snapshot.
  const tables = "m.type='table' AND m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\'";
  const grouped = async (statement: string) => {
    const result = new Map<string, SchemaRow[]>();
    for (const [name, ...values] of await query(statement)) {
      if (typeof name !== "string") throw new Error("Invalid schema introspection object");
      const rows = result.get(name) ?? [];
      rows.push(row(values));
      result.set(name, rows);
    }
    return result;
  };
  const columns = await grouped(
    `SELECT m.name,p.cid,p.name,p.type,p."notnull",p.dflt_value,p.pk,p.hidden FROM sqlite_schema AS m JOIN pragma_table_xinfo(m.name) AS p WHERE ${tables} ORDER BY m.name,p.cid`,
  );
  const foreignKeys = await grouped(
    `SELECT m.name,p.id,p.seq,p."table",p."from",p."to",p.on_update,p.on_delete,p."match" FROM sqlite_schema AS m JOIN pragma_foreign_key_list(m.name) AS p WHERE ${tables} ORDER BY m.name,p.id,p.seq`,
  );
  const indexes = await grouped(
    `SELECT m.name,p.seq,p.name,p."unique",p.origin,p.partial FROM sqlite_schema AS m JOIN pragma_index_list(m.name) AS p WHERE ${tables} ORDER BY m.name,p.seq`,
  );
  const indexColumns = await grouped(
    `SELECT i.name,p.seqno,p.cid,p.name,p."desc",p.coll,p.key FROM sqlite_schema AS m JOIN pragma_index_list(m.name) AS i JOIN pragma_index_xinfo(i.name) AS p WHERE ${tables} ORDER BY i.name,p.seqno`,
  );
  const manifest: SchemaObject[] = [];
  for (const [type, rawName, table, definition] of objects) {
    const name = String(rawName);
    if (
      typeof type !== "string" ||
      typeof rawName !== "string" ||
      typeof table !== "string" ||
      (definition !== null && typeof definition !== "string")
    )
      throw new Error("Invalid schema introspection object");
    const entry: {
      type: string;
      name: string;
      table: string;
      sql: readonly string[] | null;
      columns?: readonly (readonly (SchemaValue | readonly string[])[])[];
      foreignKeys?: readonly SchemaRow[];
      indexes?: SchemaObject["indexes"];
    } = {
      type,
      name,
      table,
      sql: definition === null ? null : normalizedSchemaTokens(definition),
    };
    if (type === "table") {
      entry.columns = (columns.get(name) ?? []).map((values) =>
        values.map((value, index) =>
          (index === 2 || index === 4) && typeof value === "string"
            ? normalizedSchemaTokens(value)
            : value,
        ),
      );
      entry.foreignKeys = foreignKeys.get(name) ?? [];
      // Index names are SQLite-owned for implicit constraints. Compare their shape instead.
      entry.indexes = (indexes.get(name) ?? [])
        .map((index) => ({
          unique: index[2],
          origin: index[3],
          partial: index[4],
          columns: indexColumns.get(String(index[1])) ?? [],
        }))
        .sort((a, b) =>
          JSON.stringify(a) < JSON.stringify(b)
            ? -1
            : JSON.stringify(a) > JSON.stringify(b)
              ? 1
              : 0,
        );
    }
    manifest.push(entry);
  }
  freezeSchema(manifest);
  for (const object of manifest) observedObjects.add(object);
  return manifest;
}
