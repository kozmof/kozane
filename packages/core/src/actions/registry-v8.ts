import {
  ACTION_CONTRACT_VERSION_V8,
  actionContractsV8,
  type ActionInputsV8,
  type ActionKindV8,
} from "./contracts-v8.js";
import { defineActionRegistry, type ActionHandler, type ActionDefinitions } from "./registry.js";
import { prepareActionInputForContracts } from "./invocation.js";

export type ActionHandlersV8<C> = {
  readonly [K in ActionKindV8]: (typeof actionContractsV8)[K] extends "syncable"
    ? { readonly replay: ActionHandler<ActionInputsV8[K], C> }
    : { readonly recover: ActionHandler<ActionInputsV8[K], C> };
};
export function createActionRegistryV8<C>(handlers: ActionHandlersV8<C>) {
  const entries = Object.entries(actionContractsV8).map(([kind, eligibility]) => {
    if (!Object.hasOwn(handlers, kind)) throw new TypeError(`Missing action handler: ${kind}`);
    return [
      kind,
      {
        ...handlers[kind as ActionKindV8],
        eligibility,
        prepare: (input: unknown) =>
          prepareActionInputForContracts(kind as ActionKindV8, input, actionContractsV8),
      },
    ];
  });
  if (Object.keys(handlers).some((kind) => !Object.hasOwn(actionContractsV8, kind)))
    throw new TypeError("Unknown version 8 action handler");
  return defineActionRegistry<ActionInputsV8, C>({
    contractVersion: ACTION_CONTRACT_VERSION_V8,
    schemaVersions: [39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49],
    definitions: Object.fromEntries(entries) as ActionDefinitions<ActionInputsV8, C>,
  });
}
