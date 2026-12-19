import type { NamedInput } from "../services/inputs.js";
import { actionContractsV1, type ActionInputsV1 } from "./contracts.js";

/** Shared database lifecycle intents are available from version 2. */
export const ACTION_CONTRACT_VERSION_V2 = 2;
export interface ActionInputsV2 extends Omit<ActionInputsV1, "system.compose"> {
  "taskspaces.create": { args: { namespaceId: string }; body: { name: string; scopeId: string } };
  "taskspaces.rename": { args: { namespaceId: string; taskspaceId: string }; body: NamedInput };
  "taskspaces.remove": { args: { namespaceId: string; taskspaceId: string } };
  "system.compose": {
    args: Record<string, never>;
    body: { children: readonly CompositionChildV2[] };
  };
}
export type ActionKindV2 = keyof ActionInputsV2;
export const actionContractsV2 = Object.freeze({
  ...actionContractsV1,
  "taskspaces.create": "syncable",
  "taskspaces.rename": "syncable",
  "taskspaces.remove": "syncable",
} as const);
export type SyncableActionKindV2 = {
  [K in ActionKindV2]: (typeof actionContractsV2)[K] extends "syncable" ? K : never;
}[ActionKindV2];
export type CompositionChildV2 = {
  [K in SyncableActionKindV2]: {
    readonly id: string;
    readonly path: readonly string[];
    readonly kind: K;
    readonly input: ActionInputsV2[K];
  };
}[SyncableActionKindV2];
