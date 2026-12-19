import { createActionRegistryV7, type ActionHandlersV7 } from "./registry-v7.js";
import {
  actionContractsV7,
  type ActionInputsV7,
  type SyncableActionKindV7,
} from "./contracts-v7.js";
import { prepareActionInputForContracts } from "./invocation.js";
import {
  composeActionsForContract,
  type CompositionContext,
  type CompositionOptions,
  type CompositionReaders,
} from "./composition.js";

export function createCompositionRegistryV7<C>(
  handlers: Omit<ActionHandlersV7<CompositionContext<C>>, "system.compose">,
) {
  if (Object.hasOwn(handlers, "system.compose"))
    throw new TypeError("Composition owns the system.compose handler");
  return createActionRegistryV7<CompositionContext<C>>({
    ...handlers,
    "system.compose": {
      replay: async (input, execution) => {
        const { context } = execution;
        if (execution.bindings.mode === "record" && context.recordComposition)
          return context.recordComposition();
        for (const child of input.body.children)
          await context.actions.dispatch(child.path, child.kind, child.input, child.id);
      },
    },
  });
}
export function composeActionsV7<C, R extends CompositionReaders>(
  options: CompositionOptions<C, R, ActionInputsV7, SyncableActionKindV7>,
) {
  return composeActionsForContract<C, R, ActionInputsV7, SyncableActionKindV7>(
    options,
    7,
    (input) => prepareActionInputForContracts("system.compose", input, actionContractsV7),
  );
}
