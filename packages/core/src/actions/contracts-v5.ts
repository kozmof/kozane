import { actionContractsV4, type ActionInputsV4 } from "./contracts-v4.js";

/** Version 5 adds workspace-wide taskspace pruning without changing earlier contracts. */
export const ACTION_CONTRACT_VERSION_V5 = 5;
export interface ActionInputsV5 extends Omit<ActionInputsV4, "system.compose"> {
  "taskspaces.prune": { args: { taskspaceId: string } };
  "system.compose": {
    args: Record<string, never>;
    body: { children: readonly CompositionChildV5[] };
  };
}
export type ActionKindV5 = keyof ActionInputsV5;
export const actionContractsV5 = Object.freeze({
  ...actionContractsV4,
  "taskspaces.prune": "syncable",
} as const);
export type SyncableActionKindV5 = {
  [K in ActionKindV5]: (typeof actionContractsV5)[K] extends "syncable" ? K : never;
}[ActionKindV5];
export type CompositionChildV5 = {
  [K in SyncableActionKindV5]: {
    readonly id: string;
    readonly path: readonly string[];
    readonly kind: K;
    readonly input: ActionInputsV5[K];
  };
}[SyncableActionKindV5];
