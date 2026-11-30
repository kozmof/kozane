/** Opt-in service action execution. Trusted hosts own persistent capture and activation. */
import type { ActionInputsV3, SyncableActionKindV3 } from "./actions/contracts-v3.js";
import type {
  CompositionAccess,
  CompositionOptions,
  CompositionReaders,
} from "./actions/composition.js";
export {
  ACTION_CONTRACT_VERSION_V3,
  actionContractsV3,
  type ActionInputsV3,
  type ActionKindV3,
  type SyncableActionKindV3,
} from "./actions/contracts-v3.js";
export {
  createActionBindings,
  actionBindingPath,
  ActionBindingError,
  type ActionBinding,
  type ActionBindingMap,
  type ActionBindings,
} from "./actions/bindings.js";
export {
  createServiceActionRegistryV3,
  type LocalRecoveryHandlersV3,
  type ServiceActionContext,
} from "./actions/service-registry.js";
export {
  runActionGroup,
  ActionExecutionError,
  type ActionInvocation,
  type ActionExecutionRecord,
  type ActionGroupResult,
  type ActionChildResult,
  type ActionFrameAccess,
  type ActionGroupOptions,
} from "./actions/execution.js";
export { ActionContractRequiredError } from "./actions/registry.js";
export { ActionScopeRequiredError } from "./actions/allocations.js";
export { ActionWriteError } from "./actions/write-policy.js";
export { composeActionsV3 } from "./actions/composition-v3.js";
export {
  defineCompositionReader,
  type CompositionReadHandle,
  type CompositionReader,
  type CompositionReaders,
  type CompositionContext,
  type CompositionPersistence,
} from "./actions/composition.js";
export type CompositionAccessV3<R extends CompositionReaders> = CompositionAccess<
  R,
  ActionInputsV3,
  SyncableActionKindV3
>;
export type CompositionOptionsV3<C, R extends CompositionReaders> = CompositionOptions<
  C,
  R,
  ActionInputsV3,
  SyncableActionKindV3
>;
export {
  withActionReplayTransaction,
  ActionReplayCleanupError,
  type ActionReplaySession,
} from "./actions/replay.js";
