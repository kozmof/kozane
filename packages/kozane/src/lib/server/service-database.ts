/** Install the native action host at the server and CLI composition boundary. */
import { openDb, getDb, type OpenedDb, type DB } from "../../db/client.js";
import { lstat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { getWorkspaceRoot } from "../../db/internal/config.js";
import {
  serviceWorkspaceFile,
  serviceActionHost,
  serviceDatabaseFile,
  rememberServiceWorkspaceFile,
} from "../../db/service-action-host.js";
import { bindEnrolledServiceActions } from "./enrolled-service-actions.js";
import { workspaceLinkError } from "./workspace-links.js";
import { ensureManagedWorkspaceEnrollment } from "./workspace-startup.js";

function install(db: DB): void {
  const file = serviceWorkspaceFile(db);
  if (file && !serviceActionHost(db)) bindEnrolledServiceActions(db, file);
}
async function bindFile(db: DB, workspaceRoot?: string | null) {
  if (serviceWorkspaceFile(db)) return;
  const database = serviceDatabaseFile(db);
  if (!database) throw Error("Stamped service writes require a local database file");
  const root = resolve(workspaceRoot ?? dirname(database.path));
  const managed = workspaceRoot ? join(root, ".kozane") : root;
  const rootIdentity = await lstat(root, { bigint: true });
  const managedIdentity = await lstat(managed, { bigint: true });
  if (rootIdentity.isSymbolicLink()) throw workspaceLinkError(root, true);
  if (managedIdentity.isSymbolicLink()) throw workspaceLinkError(managed, true);
  if (!rootIdentity.isDirectory() || !managedIdentity.isDirectory())
    throw Error("Service workspace directories are unsafe");
  const identity = ({ dev, ino, birthtimeNs }: typeof rootIdentity) =>
    Object.freeze({ dev, ino, birthtimeNs });
  rememberServiceWorkspaceFile(
    db,
    Object.freeze({
      path: database.path,
      root,
      managed,
      fileIdentity: database.identity,
      rootIdentity: identity(rootIdentity),
      managedIdentity: identity(managedIdentity),
    }),
  );
}
export async function openServiceDb(url: string, workspaceRoot?: string): Promise<OpenedDb> {
  const opened = await openDb(url);
  try {
    await bindFile(opened.db, workspaceRoot);
    await ensureManagedWorkspaceEnrollment(opened.db);
    install(opened.db);
    return opened;
  } catch (cause) {
    opened.close();
    throw cause;
  }
}

/** Explicit CLI migration resumes only transitions owned by normal startup. */
export async function resumeServiceWorkspaceEnrollment(url: string, workspaceRoot: string) {
  const opened = await openDb(url);
  try {
    await bindFile(opened.db, workspaceRoot);
    await ensureManagedWorkspaceEnrollment(opened.db, true);
  } finally {
    opened.close();
  }
}

export async function getServiceDb(): Promise<DB> {
  const db = await getDb();
  await bindFile(db, getWorkspaceRoot());
  await ensureManagedWorkspaceEnrollment(db);
  install(db);
  return db;
}
