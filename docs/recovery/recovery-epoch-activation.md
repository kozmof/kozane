# Activate captured writes after recovery

Activate a verified recovery destination for canonical capture. Shared rows stay
protected from direct writes. Captured handlers can change shared rows, and their
publication phase can append history in the same transaction.

## Inspect from the CLI

Run inspection from the staged destination's workspace with independently
retained expectations.

```sh
kozane db recovery inspect ./trusted-recovery-expectations.json
kozane db recovery inspect ./trusted-recovery-expectations.json --json
```

The command uses the persistent `.kozane/kozane.db` and reports the verified phase,
receiving identity, baseline ID and applied set count. Any verified phase exits
successfully. It reads destination artifacts and images without migrations,
validation database allocation or activation writes. The source can be offline.

Prepare the expectations file from independently trusted metadata when arranging
recovery. Retain it separately from the staged artifacts.

```ts
import * as fs from "node:fs/promises";

await fs.writeFile(
  expectationsPath,
  JSON.stringify({
    version: 1,
    checkpoint,
    expected: originatingIdentity,
    destinationExpected,
    mode: "shared-only",
    ...readLimits,
  }),
);
```

The version 1 file is bounded to 1 MiB. See the
[CLI reference](../../spec/cli.md#kozane-db-recovery-inspect-expectations) for required
fields, read limits, output and refusal conditions.

## Activate from the CLI

After inspecting the destination, use the same independently trusted expectations
file to activate canonical capture. Supply `--apply` explicitly.

```sh
kozane db recovery activate ./trusted-recovery-expectations.json --apply
kozane db recovery activate ./trusted-recovery-expectations.json --apply --json
```

The command resumes history restoration, initial bookkeeping, write blocking and
activation against the persistent destination. Each phase commits separately.
A later refusal or process termination preserves earlier committed progress for
inspection and retry. Matching active retries preserve later captured work.

Validation runs in isolated temporary databases initialized with the bundled
schema. The destination must already have that schema and complete migration
history. Workspace, database and expectations file identities are checked around
each transaction and before each phase commits. The source can stay offline.

JSON output includes current progress and the overall and per-phase change flags.
Success enables canonical captured writes. Direct writes and application routes
without capture remain blocked. See the
[CLI reference](../../spec/cli.md#kozane-db-recovery-activate-expectations) for output
and retry behavior.

## Inspect a retained action from the CLI

Use an original root ID to inspect its retained runs and current selection after
an interrupted caller or later captured work.

```sh
kozane db recovery history ./trusted-recovery-expectations.json repair-root --json
```

The command verifies recovery progress and reads canonical history in the same
SQL snapshot. It reports retained or absent history, original metadata, completed
run counts and selected set IDs with their position in the full selection.
Sequences remain exact decimal strings. Action inputs and row contents are
omitted. The source can stay offline.

Retained history may be archived or superseded. Before activation, selection
comes from the verified bundle even when history is not installed. After
activation, selection follows the current applied list. Absence describes only
the inspected snapshot and does not authorize automatic retry. Use origin
matching below to compare an independently retained complete request. For full
payload inspection, use [the canonical reader](../actions/action-history-storage.md#read-retained-roots).
See the [CLI reference](../../spec/cli.md#kozane-db-recovery-history-expectations-rootid)
for fields and refusal behavior.

## Match an original request from the CLI

Supply separately retained origin expectations to match the original request,
complete generated bindings and capture stamp without printing the payload.

```sh
kozane db recovery origin ./trusted-recovery-expectations.json ./trusted-origin.json --json
```

The version 1 origin file contains `capture`, `invocation` and `generated` beside
its `version` field. Use the fields from
[portable origin inspection](../actions/action-history-storage.md#match-a-retained-origin-request).
The complete packet is bounded to 1 MiB. For restored roots, the capture stamp
uses the original device, which may differ from the receiving device.

The command verifies progress and matches history in one SQL snapshot. A matching
origin reports `recorded`, including after later runs. Both unused IDs report
`absent`. Mismatches, child IDs, reused effect-set IDs, malformed records and
observed expectations file replacement refuse inspection without writes.

JSON output adds `originEffectSetId` to the history summary and preserves exact
sequence strings. Absence does not authorize automatic retry, and the result
provides no handler reply or hub acceptance receipt. Verify any additional image
files needed by later captures through the owning host. See the
[CLI reference](../../spec/cli.md#kozane-db-recovery-origin-expectations-originexpectations)
for fields and refusal behavior.

Native process checks retain the finalized request before canonical publication.
Fresh inspectors observe committed state while a writer is paused and after its
termination. A committed capture whose caller loses its reply still matches the
retained request. CLI checks reopen that committed destination, preserve current
selection and exact sequence strings, and refuse a changed binding map without
changing SQL or managed files.

## Resume activation from staged artifacts

After [destination staging](action-history-recovery-staging.md), call
`activateStagedRecoveryDestination` from
`lib/server/recovery-action-history-installation.ts` to coordinate history
restoration, initial bookkeeping, write blocking and captured-write activation.
Supply the same independently trusted bundle and receiving identities, explicit
mode, nine read limits and validation database factory used by the individual
steps below. The source workspace can be offline.
Native and WASM destinations and isolated validation databases are supported.

```ts
const result = await activateStagedRecoveryDestination({
  db: destination,
  root: destinationRoot,
  checkpoint,
  expected: originatingIdentity,
  destinationExpected,
  mode: "shared-only",
  createValidationDatabase,
  ...readLimits,
});
```

The workflow owns inputs before asynchronous work and retains directory and all
nine artifact identities across phases. Each phase verifies protected images and
SQL state under its writer lock. Phases commit separately. A later failure keeps
earlier committed progress for explicit retry and returns no complete result.
Failed activation leaves its earlier write block intact.

After process termination, reopen the destination and call the workflow with the
same trusted options. It discovers committed progress from destination records.
Uncommitted work rolls back while earlier phase commits remain intact. Restart
reuses each committed phase without changing its observations or sequence values.
Image protection and staged files stay unchanged. The source workspace is not
needed.

The immutable result contains `activation`, `historyChanged`,
`materializationChanged`, `writeBlockChanged`, `activationChanged` and overall
`changed`. Matching retries reuse committed phases without rewriting their
observations or sequence counters. An already active destination is acknowledged
through activation verification directly, preserving later captured history and
current materialization. Every retry rechecks destination artifacts and images.

The workflow grants only canonical capture admission at the final activation
phase. Managed services capture automatically afterward. An
[epoch transition](../actions/action-workspace-recovery.md#capture-and-publish-a-complete-bundle)
can then adopt the recovery into normal workspace enrollment. The individual
boundaries below remain available for hosts that coordinate phases themselves.

## Inspect committed progress without writes

For a staged destination, call `inspectStagedRecoveryActivationProgress` from
`lib/server/staged-recovery-bundle.ts` with the trusted checkpoint, both identities,
explicit mode and all nine read limits. No source workspace, captured arrays or
validation database factory is needed.

```ts
const progress = await inspectStagedRecoveryActivationProgress({
  db: destination,
  root: destinationRoot,
  checkpoint,
  expected: originatingIdentity,
  destinationExpected,
  mode: "shared-only",
  ...readLimits,
});
```

The Node inspector authenticates all nine saved artifacts within their limits.
It verifies SQL progress, immutable image identities and retained bundle image
bytes in one read snapshot without taking the image writer lock. File and managed
directory identities stay bound across the observation. Missing or corrupt
payloads, temporary payload evidence, unsafe paths and observed replacements
cause refusal without changing files or SQL records.

Verified archived images are accepted while their live paths remain absent.
Corrupt live bytes are refused. An image replaced after its read or a live entry
appearing during archive inspection also causes refusal. Native and WASM
destinations are supported.

When the trusted bundle contents are already available, call the portable
`inspectRecoveryActivationProgress` from `@kozane/core/recovery`.

```ts
const progress = await inspectRecoveryActivationProgress(destination, {
  index: staged.bundle.index,
  checkpoint,
  expected: originatingIdentity,
  destinationExpected,
  mode: "shared-only",
  contents: staged.bundle.contents,
});
```

The immutable result reports the verified phase and selection from one read
snapshot. It allocates no validation databases, accepts no writer callback and
changes no rows, files or connection settings.
The portable inspector accepts a database, write transaction or read transaction.
A database opens one read snapshot. A supplied transaction is reused.

| Phase             | Verified durable progress                                          |
| ----------------- | ------------------------------------------------------------------ |
| `staged`          | Staged rows and retained image ownership, with no restored history |
| `history`         | Exact canonical history and sequence head                          |
| `materialization` | Matching initial bookkeeping after history restoration             |
| `blocked`         | Matching durable write block after bookkeeping                     |
| `active`          | Matching activation and verified current materialization           |

An empty required ledger is already satisfied and reports at least `history`.
Before activation, shared rows must match the bundle and applied materialization
must be empty. Active inspection returns the current selection, including later
captured runs, while preserving the initial descriptor. Conflicting records,
missing predecessor phases, partial history, invalid sequence counters, released
image ownership and unlogged shared changes cause refusal without writes.

This portable inspection verifies SQL state and authenticated bundle contents.
Use the Node inspector for physical artifact and image observations. Progress
describes the read snapshot and grants no new write authority. The activation
workflow rechecks SQL records and physical evidence under its writer locks before
resuming commits.

## Activate the blocked destination

Complete [staging](action-history-recovery-staging.md),
[history restoration](recovery-action-history.md),
[initial bookkeeping](recovery-materialization-installation.md) and
[write blocking](recovery-write-block.md) with the same independent expectations.
Use the current bundled schema and require an empty runtime capture scope.

Call the Node helper with the destination options.

```ts
import { activateStagedRecoveryEpoch } from "./lib/server/recovery-action-history-installation.js";

const activation = await activateStagedRecoveryEpoch({
  db: destination,
  root: destinationRoot,
  checkpoint,
  expected: originatingIdentity,
  destinationExpected,
  mode: "shared-only",
  createValidationDatabase,
  ...readLimits,
});
```

The options use `StagedRecoveryBundleOptions`, including all nine positive safe
[bundle read limits](recovery-bundles.md#reopen-a-complete-bundle). The source
workspace can be offline. The helper reloads the destination artifacts, validates
isolated SQL states and verifies retained image protection and physical bytes.
The factory owns separate empty validation databases and their disposal.

First activation requires matching installed bookkeeping and write-block intent,
the exact restored ledger and sequence head and exact current shared rows.
The writer repeats the checks and verifies destination files and image bytes.
Only after the host callback and exact row and sequence receipts pass does it
insert the immutable `recovery_epoch_activation` singleton. Callback refusal,
changed evidence and failed commits leave the destination blocked.

Schema 44 records the verified initial descriptor, integer schema version and
activation timestamp. The block and initial bookkeeping remain immutable audit
records. Activation neither replaces application rows nor releases image owners.

## Keep write admission inside canonical capture

Persistent guards admit shared inserts, updates and deletes only while an active
epoch matches the block and bookkeeping and the transaction-owned scope is in
`handler` phase. History writes require `publication` phase. The scope epoch and
schema version must match the activation record.

Canonical capture checks the receiving device for new origin roots and the
active epoch and schema for every run before handler entry. Later rebase and
authoritative runs preserve original device provenance, which the history writer
checks against the retained originals. Authority receipts protect the activation,
block and bookkeeping through handlers and local publication, including exact
integer timestamps.

Use the public canonical capture hooks for every admitted action. For actions
that reference images, use the Node image capture integration described in
[durable history storage](../actions/action-history-storage.md). The host still owns asset
retention for later actions. Raw SQL and ordinary application routes without
capture remain blocked, including on fresh connections with foreign keys and
recursive triggers disabled. Local observations remain writable.

Trusted hosts must reserve scope and activation records for the capture APIs.
The supported capture API owns scope creation, validation and cleanup.

## Retry without repeating activation

Matching retries return `changed: false`. They require matching initial authority
and the restored records as an exact subset of current history. Later captured
roots, executions and application changes remain intact. The Node host still
validates retained destination artifacts and images on every retry.

The result is an immutable `RecoveryEpochActivation` containing the initial
materialization record and `changed`. Read metadata with
`readRecoveryEpochActivation(dbOrTx)`. This initial descriptor does not certify
the current materialization after later capture. Strict activation preflight
continues to refuse changes from the original recovered snapshot.

Use `readActiveRecoveryMaterialization` for the verified current baseline and
ordered applied sets. See [current recovery materialization](current-recovery-materialization.md)
for checkpoint capture inside one snapshot.

The final Node file check can withhold success after a committed activation if
artifact identities change immediately afterward. Revalidate with the same
expectations after reviewing the cause. A matching retry acknowledges the commit
without rewriting rows or granting authority again.

The activation row stays outside portable local snapshots, shared projections
and version 26 JSON exports. Transport cannot activate another destination.

## Use the portable boundary

`activateRecoveryEpoch(destination, options)` is exported from
`@kozane/core/recovery`. It accepts `RecoveryActionHistoryOptions` and optional
trusted `verify(tx)` for physical checks under the writer lock. The portable
boundary authenticates the eight contents and SQL state. Use the Node helper
for filesystem verification.

Activation admits canonical capture only. There is no general unblock API for
raw writes. Reconciliation and sync queues belong to the
[later sync work](../plans/action-sync-tasks.md).

## Check restart and concurrent inspection

Run the native process-boundary checks.

```sh
pnpm exec vitest run --config vitest.source.config.ts packages/kozane/src/lib/server/action-history-recovery-staging-activation.test.ts packages/kozane/src/lib/server/action-history-recovery-staging-capture-crash.test.ts -t 'resumes staged|one snapshot while another process activates|recovers activated canonical capture.*at committed' --maxWorkers=1
```

Fresh inspection workers read the committed phase while activation is paused
before or after each commit, then repeat inspection after process termination.
They use one read snapshot, reject writer calls and open no validation databases.
The source workspace stays offline. Exact SQL observations, image protection,
staged files and deletion requests survive inspection and restart.

Concurrent activation checks pause an inspector during an actual image read.
Another process completes activation while the earlier WAL read snapshot stays
open. The inspector reports its original phase, and a fresh inspection reports
`active`. Both complete and shared-only destinations retain their exact committed
rows and physical artifacts. A fresh active inspection also verifies the current
selection after a captured action survives process death.
