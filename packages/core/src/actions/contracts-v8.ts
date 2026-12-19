import {
  actionContractsV7,
  type ActionInputsV7,
  type ActionKindV7,
  type SyncableActionKindV7,
  type CompositionChildV7,
} from "./contracts-v7.js";

/** Version 8 binds namespace-move identities to the destination and exact source name. */
export const ACTION_CONTRACT_VERSION_V8 = 8;
export type ActionInputsV8 = ActionInputsV7;
export type ActionKindV8 = ActionKindV7;
export type SyncableActionKindV8 = SyncableActionKindV7;
export type CompositionChildV8 = CompositionChildV7;
export const actionContractsV8 = Object.freeze({ ...actionContractsV7 });
