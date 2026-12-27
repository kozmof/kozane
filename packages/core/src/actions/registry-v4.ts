import {
  ACTION_CONTRACT_VERSION_V4,
  actionContractsV4,
  type ActionInputsV4,
  type ActionKindV4,
} from "./contracts-v4.js";
import { defineActionRegistry, type ActionHandler, type ActionDefinitions } from "./registry.js";
import { prepareActionInputForContracts } from "./invocation.js";

export type ActionHandlersV4<C> = {
  readonly [K in ActionKindV4]: (typeof actionContractsV4)[K] extends "syncable"
    ? { readonly replay: ActionHandler<ActionInputsV4[K], C> }
    : { readonly recover: ActionHandler<ActionInputsV4[K], C> };
};
export function createActionRegistryV4<C>(handlers: ActionHandlersV4<C>) {
  const entries = Object.entries(actionContractsV4).map(([kind, eligibility]) => {
    if (!Object.hasOwn(handlers, kind)) throw new TypeError(`Missing action handler: ${kind}`);
    return [
      kind,
      {
        ...handlers[kind as ActionKindV4],
        eligibility,
        prepare: (input: unknown) =>
          prepareActionInputForContracts(kind as ActionKindV4, input, actionContractsV4),
      },
    ];
  });
  if (Object.keys(handlers).some((kind) => !Object.hasOwn(actionContractsV4, kind)))
    throw new TypeError("Unknown version 4 action handler");
  return defineActionRegistry<ActionInputsV4, C>({
    contractVersion: ACTION_CONTRACT_VERSION_V4,
    schemaVersions: [39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49],
    definitions: Object.fromEntries(entries) as ActionDefinitions<ActionInputsV4, C>,
  });
}
