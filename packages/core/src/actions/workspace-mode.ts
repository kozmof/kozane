/** Private ownership of service calls executed by a trusted maintenance batch. */
import type { Tx, DB } from "../database.js";
const maintenance = new WeakSet<DB | Tx>();
export const ownsWorkspaceMaintenance = (tx: DB | Tx) => maintenance.has(tx);
export async function withWorkspaceMaintenance<T>(tx: Tx, operation: () => Promise<T>): Promise<T> {
  if (maintenance.has(tx)) throw Error("Workspace maintenance cannot be nested");
  maintenance.add(tx);
  try {
    return await operation();
  } finally {
    maintenance.delete(tx);
  }
}
