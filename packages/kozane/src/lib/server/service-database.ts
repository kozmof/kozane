/** Install the native action host at the server and CLI composition boundary. */
import { openDb, getDb, type OpenedDb, type DB } from "../../db/client.js";
import { serviceWorkspaceFile, serviceActionHost } from "../../db/service-action-host.js";
import { bindEnrolledServiceActions } from "./enrolled-service-actions.js";

function install(db: DB): void {
  const file = serviceWorkspaceFile(db);
  if (file && !serviceActionHost(db)) bindEnrolledServiceActions(db, file);
}
export async function openServiceDb(url: string): Promise<OpenedDb> {
  const opened = await openDb(url);
  try {
    install(opened.db);
    return opened;
  } catch (cause) {
    opened.close();
    throw cause;
  }
}
export async function getServiceDb(): Promise<DB> {
  const db = await getDb();
  install(db);
  return db;
}
