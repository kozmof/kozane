import { createActionRegistryV3, type ActionHandlersV3 } from "./registry-v3.js";
import {
  actionContractsV3,
  type ActionInputsV3,
  type SyncableActionKindV3,
} from "./contracts-v3.js";
import { prepareActionInputForContracts } from "./invocation.js";
import {
  composeActionsForContract,
  type CompositionContext,
  type CompositionOptions,
  type CompositionReaders,
} from "./composition.js";

export function createCompositionRegistryV3<C>(
  handlers: Omit<ActionHandlersV3<CompositionContext<C>>, "system.compose">,
) {
  if (Object.hasOwn(handlers, "system.compose"))
    throw new TypeError("Composition owns the system.compose handler");
  return createActionRegistryV3<CompositionContext<C>>({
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
export function composeActionsV3<C, R extends CompositionReaders>(
  options: CompositionOptions<C, R, ActionInputsV3, SyncableActionKindV3>,
) {
  return composeActionsForContract<C, R, ActionInputsV3, SyncableActionKindV3>(
    options,
    3,
    (input) => prepareActionInputForContracts("system.compose", input, actionContractsV3),
  );
}
