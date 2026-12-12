import type { AnyDB } from "../../db/tx.js";
import { namespaceTable } from "../../db/schema.js";
import { resolveShortId } from "./short-id.js";

export async function resolveNamespaceId(
  db: Pick<AnyDB, "select">,
  requestedId?: string,
): Promise<string> {
  const namespaces = await db
    .select({ id: namespaceTable.id, isDefault: namespaceTable.isDefault })
    .from(namespaceTable);
  return pickNamespaceId(namespaces, requestedId);
}

/**
 * Resolve a namespace from an already loaded list. Use the requested full or short ID,
 * otherwise the default namespace, otherwise the only namespace. Throw if none can be chosen.
 */
export function pickNamespaceId(
  namespaces: readonly { id: string; isDefault: boolean }[],
  requestedId?: string,
): string {
  if (requestedId) {
    return resolveShortId(
      requestedId,
      namespaces.map(({ id }) => id),
      "Namespace",
    );
  }
  if (namespaces.length === 0) {
    throw new Error('No namespaces found. Run "kozane namespace create <name>" first.');
  }
  const defaultNamespace = namespaces.find(({ isDefault }) => isDefault);
  if (defaultNamespace) return defaultNamespace.id;
  if (namespaces.length === 1) return namespaces[0].id;
  throw new Error(
    'Workspace has multiple namespaces but no default. Run "kozane namespace default <namespaceId>".',
  );
}
