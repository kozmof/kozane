import {
  decodeStorageValue,
  parseTaggedRow,
  parseTaggedValue,
  RowEncodingError,
  type TaggedRow,
  type TaggedValue,
} from "./row-codec.js";
import { INSERT_CHUNK_MAX, STATEMENT_PARAMS_MAX } from "../constants/limits.js";

const identifier = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Prototype SQL encoding. Scale by exact powers of two instead of formatting a decimal REAL. */
function realBits(value: string): string {
  // Keep infinities distinct for opaque receipts. Final row decoding still refuses them.
  return `(CASE WHEN abs(${value}) > CAST('1.7976931348623157e308' AS REAL)
    THEN CASE WHEN ${value}<0 THEN 'fff0000000000000' ELSE '7ff0000000000000' END ELSE (
    WITH RECURSIVE norm(x,e,s) AS (
      SELECT abs(${value}), 0, CASE WHEN atan2(${value},-1.0)<0 THEN 0x8000000000000000 ELSE 0 END
      UNION ALL
      SELECT CASE WHEN x>=2.0 THEN x/2.0 ELSE x*2.0 END,
             e + CASE WHEN x>=2.0 THEN 1 ELSE -1 END, s
      FROM norm WHERE x<>0.0 AND (x>=2.0 OR (x<1.0 AND e> -1022))
    )
    SELECT printf('%016llx',
      s |
      (CASE WHEN x=0.0 THEN 0
            WHEN x<1.0 THEN CAST(x*4503599627370496.0 AS INTEGER)
            ELSE ((e+1023)<<52) | CAST((x-1.0)*4503599627370496.0 AS INTEGER) END))
    FROM norm WHERE x=0.0 OR (x<2.0 AND (x>=1.0 OR e= -1022))
  ) END)`;
}
function capturedValue(value: string): string {
  return `CASE typeof(${value})
    WHEN 'null' THEN json_array('null')
    WHEN 'integer' THEN json_array('integer',CAST(${value} AS TEXT))
    WHEN 'real' THEN json_array('real',${realBits(value)})
    WHEN 'text' THEN json_array('text-utf8',lower(hex(CAST(${value} AS BLOB))))
    WHEN 'blob' THEN json_array('blob',lower(hex(${value}))) END`;
}

/** ASCII-only capture keeps invalid UTF-8 and embedded NUL out of driver string conversion. */
export function captureRowSql(columns: readonly string[], source?: "OLD" | "NEW"): string {
  if (!columns.length) return "json_object()";
  // Compile the recursive REAL encoder once per row expression, not once per
  // column. VALUES passes each cell through SQLite with its storage class intact.
  const cells = columns.map((name, index) => {
    const column = `${source ? `${source}.` : ""}${identifier(name)}`;
    return `(${index},'${name.replaceAll("'", "''")}',${column})`;
  });
  return `(WITH cells(ord,k,v) AS (VALUES ${cells.join(",")})
    SELECT json_group_object(cells.k,${capturedValue("cells.v")} ORDER BY cells.ord) FROM cells)`;
}

// Decoding is pure and its rows are deeply immutable, so equal captured text can share one
// result. This never replaces a database read. Two generations bound the retained text and
// keep recently used rows when history outgrows the budget.
const DECODED_GENERATION_UNITS = 8 * 1024 * 1024;
let recentRows = new Map<string, TaggedRow>(),
  earlierRows = new Map<string, TaggedRow>(),
  recentUnits = 0;

/** Normalize provisional capture inside the write transaction before publishing effects. */
export function decodeCapturedRow(json: string): TaggedRow {
  const recent = recentRows.get(json);
  if (recent) return recent;
  const row = earlierRows.get(json) ?? decodeRow(json);
  if (json.length > DECODED_GENERATION_UNITS) return row;
  if (recentUnits + json.length > DECODED_GENERATION_UNITS) {
    earlierRows = recentRows;
    recentRows = new Map();
    recentUnits = 0;
  }
  recentRows.set(json, row);
  recentUnits += json.length;
  return row;
}
function decodeRow(json: string): TaggedRow {
  const row = JSON.parse(json) as Record<string, unknown>;
  if (row === null || typeof row !== "object" || Array.isArray(row))
    throw new RowEncodingError("Captured row must be an object");
  const columns = Object.entries(row).map(([column, value]) => {
    if (Array.isArray(value) && value[0] === "text-utf8") {
      if (value.length !== 2) throw new RowEncodingError("Invalid captured TEXT", column);
      const bytes = decodeStorageValue(["blob", value[1]]);
      if (bytes.type !== "blob") throw new RowEncodingError("Invalid captured TEXT", column);
      try {
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.value);
        return [column, parseTaggedValue(["text", text])];
      } catch {
        throw new RowEncodingError("Unsupported UTF-8 TEXT", column);
      }
    }
    return [column, value];
  });
  return parseTaggedRow(Object.fromEntries(columns));
}

export interface InstallationValue {
  readonly sql: string;
  readonly args: readonly (string | number | null | Uint8Array)[];
}

/** Avoid native numeric binding and decimal-to-REAL parsing, then verify installation by capture. */
export function installationValue(input: TaggedValue): InstallationValue {
  const tagged = parseTaggedValue(input);
  const value = decodeStorageValue(tagged);
  switch (value.type) {
    case "null":
      return { sql: "?", args: [null] };
    case "integer":
      return { sql: "CAST(? AS INTEGER)", args: [value.value.toString()] };
    case "text":
      return { sql: "?", args: [value.value] };
    case "blob":
      return { sql: "?", args: [value.value] };
    case "real": {
      const bits = BigInt(`0x${tagged[1]}`);
      const exponent = Number((bits >> 52n) & 0x7ffn);
      const fraction = bits & ((1n << 52n) - 1n);
      const mantissa = exponent === 0 ? fraction : fraction + (1n << 52n);
      if (mantissa === 0n)
        return { sql: "CAST(? AS REAL)", args: [bits >> 63n === 1n ? "-0.0" : "0.0"] };
      const scale = exponent === 0 ? (fraction === 0n ? 0 : -1074) : exponent - 1023 - 52;
      return {
        sql: `(WITH RECURSIVE scale(x,e) AS (
          SELECT CAST(CAST(? AS INTEGER) AS REAL), ?
          UNION ALL SELECT CASE WHEN e<0 THEN x/2.0 ELSE x*2.0 END,
            e + CASE WHEN e<0 THEN 1 ELSE -1 END FROM scale WHERE e<>0
        ) SELECT CASE WHEN ? THEN -x ELSE x END FROM scale WHERE e=0)`,
        args: [mantissa.toString(), scale, bits >> 63n === 1n ? 1 : 0],
      };
    }
  }
}

export function installationInsert(table: string, input: TaggedRow): InstallationValue {
  const row = parseTaggedRow(input);
  const columns = Object.keys(row);
  if (!columns.length) throw new RowEncodingError("Cannot install an empty row");
  const values = columns.map((column) => installationValue(row[column]));
  return {
    sql: `INSERT INTO ${identifier(table)} (${columns.map(identifier).join(",")}) VALUES (${values.map((value) => value.sql).join(",")})`,
    args: values.flatMap((value) => [...value.args]),
  };
}

/** Bound exact installation expressions by their actual binding count, including REAL cells. */
export function* installationInsertBatches(
  table: string,
  inputs: readonly TaggedRow[],
): Generator<InstallationValue> {
  if (!inputs.length) return;
  const columns = Object.keys(parseTaggedRow(inputs[0])).sort();
  if (!columns.length) throw new RowEncodingError("Cannot install an empty row");
  const prefix = `INSERT INTO ${identifier(table)} (${columns.map(identifier).join(",")}) VALUES `;
  let tuples: string[] = [],
    args: (string | number | null | Uint8Array)[] = [];
  for (const input of inputs) {
    const row = parseTaggedRow(input);
    if (
      Object.keys(row).length !== columns.length ||
      columns.some((column) => !Object.hasOwn(row, column))
    )
      throw new RowEncodingError("Installation rows require identical columns");
    const values = columns.map((column) => installationValue(row[column]));
    const rowArgs = values.flatMap((value) => [...value.args]);
    if (rowArgs.length > STATEMENT_PARAMS_MAX)
      throw new RowEncodingError("Installation row exceeds the statement parameter limit");
    if (
      tuples.length &&
      (tuples.length >= INSERT_CHUNK_MAX || args.length + rowArgs.length > STATEMENT_PARAMS_MAX)
    ) {
      yield { sql: prefix + tuples.join(","), args };
      tuples = [];
      args = [];
    }
    tuples.push(`(${values.map((value) => value.sql).join(",")})`);
    args.push(...rowArgs);
  }
  if (tuples.length) yield { sql: prefix + tuples.join(","), args };
}
