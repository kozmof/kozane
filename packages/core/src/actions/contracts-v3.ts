import { actionContractsV2, type ActionInputsV2 } from "./contracts-v2.js";
import type { SharedImportTables } from "./import-shared.js";

/** Version 3 adds shared import intents while preserving earlier contract declarations. */
export const ACTION_CONTRACT_VERSION_V3 = 3;
export interface ActionInputsV3 extends Omit<ActionInputsV2, "system.compose"> {
  "system.import": { args: Record<string, never>; body: { tables: SharedImportTables } };
  "system.compose": {
    args: Record<string, never>;
    body: { children: readonly CompositionChildV3[] };
  };
}
export type ActionKindV3 = keyof ActionInputsV3;
export const actionContractsV3 = Object.freeze({
  ...actionContractsV2,
  "system.import": "syncable",
} as const);
export type SyncableActionKindV3 = {
  [K in ActionKindV3]: (typeof actionContractsV3)[K] extends "syncable" ? K : never;
}[ActionKindV3];
export type CompositionChildV3 = {
  [K in SyncableActionKindV3]: {
    readonly id: string;
    readonly path: readonly string[];
    readonly kind: K;
    readonly input: ActionInputsV3[K];
  };
}[SyncableActionKindV3];
