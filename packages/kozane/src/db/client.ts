import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrateNodeDatabase as migrate } from "./tx.js";
import { getDBURL } from "./internal/config.js";
import { mkdtempSync, rmSync, statSync, lstatSync, type BigIntStats } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, basename } from "node:path";
import { dbPathFromUrl, fileDbUrl, isMemoryDbUrl } from "../lib/db-url.js";
import { applyConnectionPragmas, BUSY_TIMEOUT_MS } from "./pragmas.js";
import { resolveMigrationsFolder } from "./internal/migrations.js";
import * as schema from "./schema.js";
import { brandDb, closeNodeDatabase, type DB } from "./tx.js";
import {
  rememberServiceDatabaseFile,
  rememberServiceWorkspaceFile,
} from "./service-action-host.js";

export type { DB, Tx, ReadTx, AnyDB } from "./tx.js";
export { withTx, withReadTx } from "./tx.js";

/**
 * Database handle and cleanup function for callers that open a short-lived connection. Close
 * it when finished, including on failure.
 */
export type OpenedDb = { db: DB; close: () => void };

async function connect(url: string, busyTimeoutMs: number) {
  // Set the client timeout for new connections after the transaction. A connection-local
  // pragma is insufficient.
  const client = createClient({ url, timeout: busyTimeoutMs });
  try {
    await applyConnectionPragmas(client, url, busyTimeoutMs);
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}
/** URL aliases share one identity. An atomic replacement has a new one. */
const databaseFile = ({ dev, ino, birthtimeNs }: BigIntStats) =>
  `file:${dev}:${ino}:${birthtimeNs}`;

export async function openDb(
  url: string,
  busyTimeoutMs: number = BUSY_TIMEOUT_MS,
): Promise<OpenedDb> {
  if (isMemoryDbUrl(url)) return openTemporaryDb();
  const client = await connect(url, busyTimeoutMs);
  try {
    const path = dbPathFromUrl(url);
    const file = path ? statSync(path, { bigint: true }) : null;
    // URL aliases share one instance. Atomic replacement starts a new instance even
    // while an old handle still retains its revision state.
    const identity = file ? databaseFile(file) : url;
    const db = brandDb(drizzle(client, { schema }), identity, {
      open: () => connect(url, busyTimeoutMs),
      file: () => {
        if (!path) return url;
        const current = statSync(path, { bigint: true, throwIfNoEntry: false });
        return current ? databaseFile(current) : null;
      },
    });
    if (path && file) {
      const fullPath = resolve(path),
        managed = dirname(fullPath),
        root = dirname(managed);
      const receipt = ({ dev, ino, birthtimeNs }: BigIntStats) =>
        Object.freeze({ dev, ino, birthtimeNs });
      rememberServiceDatabaseFile(db, { path: fullPath, identity: receipt(file) });
      if (basename(fullPath) === "kozane.db" && basename(managed) === ".kozane") {
        rememberServiceWorkspaceFile(
          db,
          Object.freeze({
            path: fullPath,
            root,
            managed,
            fileIdentity: receipt(file),
            rootIdentity: receipt(lstatSync(root, { bigint: true })),
            managedIdentity: receipt(lstatSync(managed, { bigint: true })),
          }),
        );
      }
    }
    return { db, close: () => closeNodeDatabase(db) };
  } catch (error) {
    client.close();
    throw error;
  }
}

/**
 * Serve an in-memory URL from a fresh file that is deleted on close. libsql hands its
 * connection to each transaction and opens a new one afterwards, and a new `:memory:`
 * connection is a separate, empty database, so everything would vanish after the first
 * transaction. `kozane open --memory` uses a temporary file for the same reason.
 */
async function openTemporaryDb(): Promise<OpenedDb> {
  const dir = mkdtempSync(join(tmpdir(), "kozane-memory-db-"));
  const remove = () => rmSync(dir, { recursive: true, force: true });
  try {
    const opened = await openDb(fileDbUrl(join(dir, "kozane.db")));
    await migrate(opened.db, { migrationsFolder: resolveMigrationsFolder() });
    return {
      db: opened.db,
      close: () => {
        try {
          opened.close();
        } finally {
          remove();
        }
      },
    };
  } catch (e) {
    remove();
    throw e;
  }
}

let _dbPromise: Promise<DB> | null = null;
/**
 * Cleanup function for the connection cached by {@link getDb}. The Drizzle handle does not
 * expose the underlying client's close operation.
 */
let _dbClose: (() => void) | null = null;
/**
 * URL of the cached connection, or null before it opens. File-based cache checks must inspect
 * this database rather than resolving a URL from the current environment again.
 */
let _openedDbUrl: string | null = null;

export async function getDb(): Promise<DB> {
  if (!_dbPromise) {
    const url = getDBURL();
    const opening: Promise<DB> = openDb(url)
      .then(({ db, close }) => {
        // Close this connection because `resetDb` cleared the cached state while it was opening.
        if (_dbPromise !== opening) {
          close();
          throw new Error("Database connection was reset while opening");
        }
        _openedDbUrl = url;
        _dbClose = close;
        return db;
      })
      .catch((e) => {
        if (_dbPromise === opening) _dbPromise = null;
        throw e;
      });
    _dbPromise = opening;
  }
  return _dbPromise;
}

/** The database {@link getDb} is serving from, or null when it has not opened one. */
export function openedDbUrl(): string | null {
  return _openedDbUrl;
}

/** Close and forget the process-wide connection. Ignore close failures during cleanup. */
export function resetDb(): void {
  try {
    _dbClose?.();
  } catch {
    // Already closed, or never fully opened. Nothing here depends on it having worked.
  }
  _dbPromise = null;
  _openedDbUrl = null;
  _dbClose = null;
}
