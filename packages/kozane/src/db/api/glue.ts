import { records } from "@kozane/core/database";
export const getGlueRelsByCards: typeof records.glue.getGlueRelsByCards =
  records.glue.getGlueRelsByCards;
export const getGlueRelsByNamespace: typeof records.glue.getGlueRelsByNamespace =
  records.glue.getGlueRelsByNamespace;
export const glueCards: typeof records.glue.glueCards = records.glue.glueCards;
export const unglueCards: typeof records.glue.unglueCards = records.glue.unglueCards;
export const glueNamespaceCards: typeof records.glue.glueNamespaceCards =
  records.glue.glueNamespaceCards;
export const unglueNamespaceCards: typeof records.glue.unglueNamespaceCards =
  records.glue.unglueNamespaceCards;
export type GlueResult = records.glue.GlueResult;
export type UnglueResult = records.glue.UnglueResult;
