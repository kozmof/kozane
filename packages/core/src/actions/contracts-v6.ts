import { actionContractsV5, type ActionInputsV5 } from "./contracts-v5.js";
import type { TaskspaceReattachInput } from "../services/inputs.js";

/** Version 6 records shared identity chosen by a host's taskspace discovery. */
export const ACTION_CONTRACT_VERSION_V6 = 6;
export interface ActionInputsV6 extends Omit<ActionInputsV5, "system.compose"> {
  "taskspaces.reattach": { args: { taskspaceId: string }; body: TaskspaceReattachInput };
  "system.compose": {
    args: Record<string, never>;
    body: { children: readonly CompositionChildV6[] };
  };
}
export type ActionKindV6 = keyof ActionInputsV6;
export const actionContractsV6 = Object.freeze({
  ...actionContractsV5,
  "taskspaces.reattach": "syncable",
} as const);
export type SyncableActionKindV6 = {
  [K in ActionKindV6]: (typeof actionContractsV6)[K] extends "syncable" ? K : never;
}[ActionKindV6];
export type CompositionChildV6 = {
  [K in SyncableActionKindV6]: {
    readonly id: string;
    readonly path: readonly string[];
    readonly kind: K;
    readonly input: ActionInputsV6[K];
  };
}[SyncableActionKindV6];
