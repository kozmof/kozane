/** Public record API. Shared transaction handlers are private. */
export {
  getAllScopes,
  getScopesInNamespace,
  getScopeNamespaceUsage,
  getScopePartitionUsage,
  getScope,
  addScope,
  updateScopeName,
  deleteScope,
  deleteScopeFromNamespace,
} from "./internal/scope.js";
export type { ScopeNamespaceUsage, ScopePartitionUsage } from "./internal/scope.js";
