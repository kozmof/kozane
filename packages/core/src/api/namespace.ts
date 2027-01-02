/** Public record API. Shared transaction handlers are private. */
export {
  getAllNamespaces,
  getNamespace,
  addNamespace,
  createNamespace,
  setDefaultNamespace,
  deleteNamespace,
  updateNamespaceName,
} from "./internal/namespace.js";
