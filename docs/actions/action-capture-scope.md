# Track the owning capture scope

Canonical capture keeps handler ownership in the database. Schema 43 adds
`action_capture_scope` for this marker. Schema 49 adds
`kozane_action_capture_context` and `kozane_action_capture_effect`, which buffer
the captured effects. Successful capture leaves all three tables empty.

## Follow handler and publication phases

The owning transaction records the root, current action, effect-set ID, device,
epoch and schema version. A root starts in `between` phase before its first
handler enters. Handler entry selects `handler` phase and the entered action ID.
Nested children replace that ID while they run, and leaving a child restores its
parent. Leaving the root returns to `between` phase with no current action.

The hook checks the marker against its owned stack and metadata at every handler
boundary. The buffer context enforces effect attribution, execution order and
SQL image capture. An altered marker refuses the attempt even if the buffer
context remains intact.

After validating the completed group, the hook switches to `publication` phase.
The marker remains present while the canonical writer appends history and runs
the trusted local publication callback. Checks before and after that callback
require the original ownership fields and publication phase. Successful
publication clears the buffers and deletes the marker before returning.

## Preserve transaction ownership

The marker shares the application transaction. Handler, callback, SQL and commit
failures roll it back with application rows and history. A failed attempt cannot
commit its runtime marker through the supported capture boundary. The caller
still owns commit and must propagate capture failure.

A pre-existing scope refuses a new capture root before handler entry. Recovery
history, bookkeeping, activation preflight and write-block installation also
require an empty scope. They refuse a persisted or unfinished marker rather than
clearing it automatically.

The marker is excluded from shared projections, portable local snapshots and
version 26 JSON exports. Transported JSON cannot establish a runtime scope in a
receiving database. Capture APIs and invocation contracts retain their signatures.

## Keep activation separate

The marker provides transactional ownership for
[captured recovery epoch activation](../recovery/recovery-epoch-activation.md).
A marker alone does not grant authority. Existing
[write blocks](../recovery/recovery-write-block.md) continue refusing capture
until matching activation commits. After activation, guards admit handler and
publication phases while blocking direct writes.
[Production routing](action-stamping-production-routing.md) covers default
application capture, and [workspace recovery](action-workspace-recovery.md)
covers epoch transitions.
