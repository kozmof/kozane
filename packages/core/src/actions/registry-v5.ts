import {
  ACTION_CONTRACT_VERSION_V5,
  actionContractsV5,
  type ActionInputsV5,
  type ActionKindV5,
} from "./contracts-v5.js";
import { defineActionRegistry, type ActionHandler, type ActionDefinitions } from "./registry.js";
import { prepareActionInputForContracts } from "./invocation.js";

export type ActionHandlersV5<C> = {
  readonly [K in ActionKindV5]: (typeof actionContractsV5)[K] extends "syncable"
    ? { readonly replay: ActionHandler<ActionInputsV5[K], C> }
    : { readonly recover: ActionHandler<ActionInputsV5[K], C> };
};
export function createActionRegistryV5<C>(handlers: ActionHandlersV5<C>) {
  const entries = Object.entries(actionContractsV5).map(([kind, eligibility]) => {
    if (!Object.hasOwn(handlers, kind)) throw new TypeError(`Missing action handler: ${kind}`);
    return [
      kind,
      {
        ...handlers[kind as ActionKindV5],
        eligibility,
        prepare: (input: unknown) =>
          prepareActionInputForContracts(kind as ActionKindV5, input, actionContractsV5),
      },
    ];
  });
  if (Object.keys(handlers).some((kind) => !Object.hasOwn(actionContractsV5, kind)))
    throw new TypeError("Unknown version 5 action handler");
  return defineActionRegistry<ActionInputsV5, C>({
    contractVersion: ACTION_CONTRACT_VERSION_V5,
    schemaVersions: [39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49],
    definitions: Object.fromEntries(entries) as ActionDefinitions<ActionInputsV5, C>,
  });
}
