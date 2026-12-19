import { createActionRegistryV4, type ActionHandlersV4 } from "./registry-v4.js";
import {
  actionContractsV4,
  type ActionInputsV4,
  type SyncableActionKindV4,
} from "./contracts-v4.js";
import { prepareActionInputForContracts } from "./invocation.js";
import {
  composeActionsForContract,
  type CompositionContext,
  type CompositionOptions,
  type CompositionReaders,
} from "./composition.js";

export function createCompositionRegistryV4<C>(
  handlers: Omit<ActionHandlersV4<CompositionContext<C>>, "system.compose">,
) {
  if (Object.hasOwn(handlers, "system.compose"))
    throw new TypeError("Composition owns the system.compose handler");
  return createActionRegistryV4<CompositionContext<C>>({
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
export function composeActionsV4<C, R extends CompositionReaders>(
  options: CompositionOptions<C, R, ActionInputsV4, SyncableActionKindV4>,
) {
  return composeActionsForContract<C, R, ActionInputsV4, SyncableActionKindV4>(
    options,
    4,
    (input) => prepareActionInputForContracts("system.compose", input, actionContractsV4),
  );
}
