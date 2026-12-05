import { actionContractsV6, type ActionInputsV6 } from "./contracts-v6.js";
import type { TaskspaceExactCreateInput } from "../services/inputs.js";

/** Version 7 preserves exact taskspace names and explicit nullable scope selection. */
export const ACTION_CONTRACT_VERSION_V7 = 7;
export interface ActionInputsV7 extends Omit<ActionInputsV6, "system.compose"> {
  "taskspaces.createExact": { args: { namespaceId: string }; body: TaskspaceExactCreateInput };
  "system.compose": {
    args: Record<string, never>;
    body: { children: readonly CompositionChildV7[] };
  };
}
export type ActionKindV7 = keyof ActionInputsV7;
export const actionContractsV7 = Object.freeze({
  ...actionContractsV6,
  "taskspaces.createExact": "syncable",
} as const);
export type SyncableActionKindV7 = {
  [K in ActionKindV7]: (typeof actionContractsV7)[K] extends "syncable" ? K : never;
}[ActionKindV7];
export type CompositionChildV7 = {
  [K in SyncableActionKindV7]: {
    readonly id: string;
    readonly path: readonly string[];
    readonly kind: K;
    readonly input: ActionInputsV7[K];
  };
}[SyncableActionKindV7];
