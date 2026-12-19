import { createActionRegistryV6, type ActionHandlersV6 } from "./registry-v6.js";
import {
  actionContractsV6,
  type ActionInputsV6,
  type SyncableActionKindV6,
} from "./contracts-v6.js";
import { prepareActionInputForContracts } from "./invocation.js";
import {
  composeActionsForContract,
  type CompositionContext,
  type CompositionOptions,
  type CompositionReaders,
} from "./composition.js";

export function createCompositionRegistryV6<C>(
  handlers: Omit<ActionHandlersV6<CompositionContext<C>>, "system.compose">,
) {
  if (Object.hasOwn(handlers, "system.compose"))
    throw new TypeError("Composition owns the system.compose handler");
  return createActionRegistryV6<CompositionContext<C>>({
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
export function composeActionsV6<C, R extends CompositionReaders>(
  options: CompositionOptions<C, R, ActionInputsV6, SyncableActionKindV6>,
) {
  return composeActionsForContract<C, R, ActionInputsV6, SyncableActionKindV6>(
    options,
    6,
    (input) => prepareActionInputForContracts("system.compose", input, actionContractsV6),
  );
}
