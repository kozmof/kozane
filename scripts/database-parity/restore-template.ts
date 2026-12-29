import type { DbPtr, Sqlite3Static } from "@sqlite.org/sqlite-wasm";

/** Each engine owns a writable copy of its suite's empty, migrated database. */
export function restoreTemplate(sqlite: Sqlite3Static, db: DbPtr, bytes: Uint8Array) {
  const { capi, wasm } = sqlite;
  const size = bytes.byteLength;
  const buffer = capi.sqlite3_malloc(size);
  if (!buffer) throw new Error("Could not allocate the SQLite fixture");
  wasm.heap8u().set(bytes, buffer);
  // FREEONCLOSE transfers ownership to SQLite even when deserialize fails.
  const flags = capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE;
  const result = capi.sqlite3_deserialize(db, "main", buffer, size, size, flags);
  if (result !== capi.SQLITE_OK) throw new Error(`Could not restore SQLite fixture: ${result}`);
}
