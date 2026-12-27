import {
  ACTION_CONTRACT_VERSION_V6,
  actionContractsV6,
  type ActionInputsV6,
  type ActionKindV6,
} from "./contracts-v6.js";
import { defineActionRegistry, type ActionHandler, type ActionDefinitions } from "./registry.js";
import { prepareActionInputForContracts } from "./invocation.js";

export type ActionHandlersV6<C> = {
  readonly [K in ActionKindV6]: (typeof actionContractsV6)[K] extends "syncable"
    ? { readonly replay: ActionHandler<ActionInputsV6[K], C> }
    : { readonly recover: ActionHandler<ActionInputsV6[K], C> };
};
export function createActionRegistryV6<C>(handlers: ActionHandlersV6<C>) {
  const entries = Object.entries(actionContractsV6).map(([kind, eligibility]) => {
    if (!Object.hasOwn(handlers, kind)) throw new TypeError(`Missing action handler: ${kind}`);
    return [
      kind,
      {
        ...handlers[kind as ActionKindV6],
        eligibility,
        prepare: (input: unknown) =>
          prepareActionInputForContracts(kind as ActionKindV6, input, actionContractsV6),
      },
    ];
  });
  if (Object.keys(handlers).some((kind) => !Object.hasOwn(actionContractsV6, kind)))
    throw new TypeError("Unknown version 6 action handler");
  return defineActionRegistry<ActionInputsV6, C>({
    contractVersion: ACTION_CONTRACT_VERSION_V6,
    schemaVersions: [39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49],
    definitions: Object.fromEntries(entries) as ActionDefinitions<ActionInputsV6, C>,
  });
}
