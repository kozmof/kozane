import { createActionRegistryV8, type ActionHandlersV8 } from "./registry-v8.js";
import {
  actionContractsV8,
  type ActionInputsV8,
  type SyncableActionKindV8,
} from "./contracts-v8.js";
import { prepareActionInputForContracts } from "./invocation.js";
import {
  composeActionsForContract,
  type CompositionContext,
  type CompositionOptions,
  type CompositionReaders,
} from "./composition.js";

export function createCompositionRegistryV8<C>(
  handlers: Omit<ActionHandlersV8<CompositionContext<C>>, "system.compose">,
) {
  if (Object.hasOwn(handlers, "system.compose"))
    throw new TypeError("Composition owns the system.compose handler");
  return createActionRegistryV8<CompositionContext<C>>({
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
export function composeActionsV8<C, R extends CompositionReaders>(
  options: CompositionOptions<C, R, ActionInputsV8, SyncableActionKindV8>,
) {
  return composeActionsForContract<C, R, ActionInputsV8, SyncableActionKindV8>(
    options,
    8,
    (input) => prepareActionInputForContracts("system.compose", input, actionContractsV8),
  );
}
