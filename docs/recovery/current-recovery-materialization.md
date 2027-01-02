# Read the current recovery materialization

Read the verified baseline and applied history from an activated recovery
destination. Use the result to capture its next checkpoint without supplying
selection arrays.

## Capture the next checkpoint

Complete [recovery epoch activation](recovery-epoch-activation.md) first. Pass
the independently trusted receiving identity used for activation to
`captureActiveRecoveryCheckpoint`, followed by a new checkpoint ID.

Capture all four canonical checkpoint formats from one read snapshot.

```ts
import { captureActiveRecoveryCheckpoint } from "@kozane/core/recovery";

const nextCheckpoint = await captureActiveRecoveryCheckpoint(
  destination,
  receivingIdentity,
  "next-checkpoint",
);
```

The receiving identity still identifies the original activation. The helper owns
it before asynchronous work, requires a different checkpoint ID and preserves
its workspace, device, epoch and schema in the output. It verifies the current
selection and reads local rows, effects, executions and originals in one snapshot.
Hashing starts after that snapshot completes. Capture writes no rows or files.
Register and save the result through the existing
[checkpoint payload workflow](action-history-checkpoint-payloads.md).
Prepare its four files before registration when the workflow must resume without
the captured arrays. Retain the independently trusted descriptors across restart.
Verify the complete prepared files with the unregistered loader before committing
their catalog registration.
Use `registerPreparedActionHistoryCheckpointPayloads` to join final file checks
and four-descriptor registration under one writer transaction.
Retain the captured result across registration and file-save retries. Registration
itself changes local snapshot contents. A later capture needs a new checkpoint ID.

For selection inspection, use `readActiveRecoveryMaterialization` with the same
independently trusted activation identity. The reader accepts a database,
write transaction or read transaction. A database opens one read snapshot. A
supplied transaction is reused. The result is an immutable
`ActionHistoryCheckpointSelection`.

## Retain every applied run

Schema 45 adds the dense ordered `recovery_materialization` list. Activation
seeds it from the initial verified selection in the activation transaction.
Each successful canonical capture appends its completed effect set during
publication in the same transaction as shared rows and history.

Multiple runs of one root occupy separate positions. A later run's before images
start from the projection produced by earlier applied runs. Keeping those runs
in order preserves the full reconstruction chain. Capture does not replace a
root's earlier set in place.

SQL guards require matching activation, block and bookkeeping, completed history
and publication ownership. They refuse gaps, repeated sets, updates and deletes.
Capture receipts detect changes by handlers or local publication callbacks.
Refused publication and failed commits roll shared rows, history, sequence
counters and the ordered list back together.

## Verify the live projection

The reader requires an empty capture scope, matching receiving identity, current
schema and valid activation authority. It checks dense integer positions,
completed sets and root provenance. The initial selection must remain an exact
prefix. It reconstructs from the retained baseline through every applied set and
compares tagged rows with the live shared projection.

An unlogged shared edit causes both the reader and the next capture to refuse.
Matching activation retries verify the current list and projection while
preserving later captured work. `readRecoveryEpochActivation` continues to return
the immutable initial descriptor.

The ordered list stays outside shared projections, portable local snapshots and
version 26 JSON exports. Transport cannot install current materialization
authority on another destination.

This append-only workflow retains the initial baseline. Managed services capture
into the list automatically after activation. To replace the baseline, adopt the
recovery through an
[epoch transition](../actions/action-workspace-recovery.md#capture-and-publish-a-complete-bundle).
Reconciliation that reorders or removes applied runs belongs to the
[later sync work](../plans/action-sync-tasks.md).

## Check native crash recovery

Run the activated capture process-death cases.

```sh
pnpm exec vitest run --config vitest.source.config.ts packages/kozane/src/lib/server/action-history-recovery-staging-capture-crash.test.ts -t 'recovers activated canonical capture' --maxWorkers=1
```

Workers acknowledge handler completion, retained image ownership, staging
release, completed capture and both sides of commit before termination. Fresh
connections check exact SQL state and sequence counters, writer contention,
image identities and pending deletion requests. Uncommitted attempts roll back
and permit a fresh capture. Committed history survives with its materialization
entry and image protection. The source workspace stays offline throughout
verification, activation retry and subsequent checkpoint capture.
