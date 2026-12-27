import {
  ACTION_CONTRACT_VERSION_V7,
  actionContractsV7,
  type ActionInputsV7,
  type ActionKindV7,
} from "./contracts-v7.js";
import { defineActionRegistry, type ActionHandler, type ActionDefinitions } from "./registry.js";
import { prepareActionInputForContracts } from "./invocation.js";

export type ActionHandlersV7<C> = {
  readonly [K in ActionKindV7]: (typeof actionContractsV7)[K] extends "syncable"
    ? { readonly replay: ActionHandler<ActionInputsV7[K], C> }
    : { readonly recover: ActionHandler<ActionInputsV7[K], C> };
};
export function createActionRegistryV7<C>(handlers: ActionHandlersV7<C>) {
  const entries = Object.entries(actionContractsV7).map(([kind, eligibility]) => {
    if (!Object.hasOwn(handlers, kind)) throw new TypeError(`Missing action handler: ${kind}`);
    return [
      kind,
      {
        ...handlers[kind as ActionKindV7],
        eligibility,
        prepare: (input: unknown) =>
          prepareActionInputForContracts(kind as ActionKindV7, input, actionContractsV7),
      },
    ];
  });
  if (Object.keys(handlers).some((kind) => !Object.hasOwn(actionContractsV7, kind)))
    throw new TypeError("Unknown version 7 action handler");
  return defineActionRegistry<ActionInputsV7, C>({
    contractVersion: ACTION_CONTRACT_VERSION_V7,
    schemaVersions: [39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49],
    definitions: Object.fromEntries(entries) as ActionDefinitions<ActionInputsV7, C>,
  });
}
