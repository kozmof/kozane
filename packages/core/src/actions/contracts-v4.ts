import { actionContractsV3, type ActionInputsV3 } from "./contracts-v3.js";
import type { CardBatchCreateInput } from "../services/inputs.js";

/** Version 4 adds atomic batch creation without changing earlier contract declarations. */
export const ACTION_CONTRACT_VERSION_V4 = 4;
export interface ActionInputsV4 extends Omit<ActionInputsV3, "system.compose"> {
  "cards.createBatch": { args: { namespaceId: string }; body: CardBatchCreateInput };
  "system.compose": {
    args: Record<string, never>;
    body: { children: readonly CompositionChildV4[] };
  };
}
export type ActionKindV4 = keyof ActionInputsV4;
export const actionContractsV4 = Object.freeze({
  ...actionContractsV3,
  "cards.createBatch": "syncable",
} as const);
export type SyncableActionKindV4 = {
  [K in ActionKindV4]: (typeof actionContractsV4)[K] extends "syncable" ? K : never;
}[ActionKindV4];
export type CompositionChildV4 = {
  [K in SyncableActionKindV4]: {
    readonly id: string;
    readonly path: readonly string[];
    readonly kind: K;
    readonly input: ActionInputsV4[K];
  };
}[SyncableActionKindV4];
