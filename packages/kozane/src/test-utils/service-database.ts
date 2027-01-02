/** Explicit enrollment fixtures exercise individual transition and recovery boundaries. */
import { openDb } from "../db/client.js";
import { serviceWorkspaceFile } from "../db/service-action-host.js";
import { bindEnrolledServiceActions } from "../lib/server/enrolled-service-actions.js";

export async function openServiceFixtureDb(url: string) {
  const opened = await openDb(url);
  const file = serviceWorkspaceFile(opened.db);
  if (file) bindEnrolledServiceActions(opened.db, file);
  return opened;
}
