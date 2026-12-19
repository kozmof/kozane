import { createActionRegistryV5, type ActionHandlersV5 } from "./registry-v5.js";
import {
  actionContractsV5,
  type ActionInputsV5,
  type SyncableActionKindV5,
} from "./contracts-v5.js";
import { prepareActionInputForContracts } from "./invocation.js";
import {
  composeActionsForContract,
  type CompositionContext,
  type CompositionOptions,
  type CompositionReaders,
} from "./composition.js";

export function createCompositionRegistryV5<C>(
  handlers: Omit<ActionHandlersV5<CompositionContext<C>>, "system.compose">,
) {
  if (Object.hasOwn(handlers, "system.compose"))
    throw new TypeError("Composition owns the system.compose handler");
  return createActionRegistryV5<CompositionContext<C>>({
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
export function composeActionsV5<C, R extends CompositionReaders>(
  options: CompositionOptions<C, R, ActionInputsV5, SyncableActionKindV5>,
) {
  return composeActionsForContract<C, R, ActionInputsV5, SyncableActionKindV5>(
    options,
    5,
    (input) => prepareActionInputForContracts("system.compose", input, actionContractsV5),
  );
}
