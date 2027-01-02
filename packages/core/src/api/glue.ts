/** Public record API. Shared transaction handlers are private. */
export {
  getGlueRelsByCards,
  getGlueRelsByNamespace,
  glueCards,
  unglueCards,
  glueNamespaceCards,
  unglueNamespaceCards,
} from "./internal/glue.js";
export type { GlueResult, UnglueResult } from "./internal/glue.js";
