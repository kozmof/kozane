import {
  ACTION_CONTRACT_VERSION_V3,
  actionContractsV3,
  type ActionInputsV3,
  type ActionKindV3,
} from "./contracts-v3.js";
import { defineActionRegistry, type ActionHandler, type ActionDefinitions } from "./registry.js";
import { prepareActionInputForContracts } from "./invocation.js";

export type ActionHandlersV3<C> = {
  readonly [K in ActionKindV3]: (typeof actionContractsV3)[K] extends "syncable"
    ? { readonly replay: ActionHandler<ActionInputsV3[K], C> }
    : { readonly recover: ActionHandler<ActionInputsV3[K], C> };
};
export function createActionRegistryV3<C>(handlers: ActionHandlersV3<C>) {
  const entries = Object.entries(actionContractsV3).map(([kind, eligibility]) => {
    if (!Object.hasOwn(handlers, kind)) throw new TypeError(`Missing action handler: ${kind}`);
    return [
      kind,
      {
        ...handlers[kind as ActionKindV3],
        eligibility,
        prepare: (input: unknown) =>
          prepareActionInputForContracts(kind as ActionKindV3, input, actionContractsV3),
      },
    ];
  });
  if (Object.keys(handlers).some((kind) => !Object.hasOwn(actionContractsV3, kind)))
    throw new TypeError("Unknown version 3 action handler");
  return defineActionRegistry<ActionInputsV3, C>({
    contractVersion: ACTION_CONTRACT_VERSION_V3,
    schemaVersions: [
      20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42,
      43, 44, 45, 46, 47, 48, 49,
    ],
    definitions: Object.fromEntries(entries) as ActionDefinitions<ActionInputsV3, C>,
  });
}
