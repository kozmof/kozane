# Operation latency tasks

Use this checklist to restore fast card operations. The
[operation latency specification](operation-latency-specification.md) defines the
contracts, limits and acceptance cases.

Follow the order below. Keep task IDs stable and add evidence links when closing a
task. OL-03 is a gate. Do not start OL-04 until its limits are met.

## Completed groundwork

- [x] OL-00 Remove redundant complete reads within one write, reuse decoded rows and confirm
      enrollment with one statement per request. Commit `fcc779ed` contains this work. Adding a card
      still takes about 110 ms at 121 actions.

## Prototype and gate

- [x] OL-01 Add a repeatable latency benchmark for complete add, move and change-check requests.
      Cover 121 and 1,000 prior actions on a local disk. Report the median, slowest sample and peak memory,
      and never write to the source workspace. Run
      [`scripts/benchmark-operation-latency.mjs`](../../scripts/benchmark-operation-latency.mjs).
- [x] OL-02 Prototype the persistent writer connection and verified state on a copy of a workspace.
      Keep it out of production routes.
- [x] OL-03 Compare the prototype with the performance limits. Record the result and decide whether
      to continue. Revisit the alternatives if either card limit is missed. All limits were met. See the
      [prototype result](operation-latency-specification.md#prototype-result).

## Connections

- [x] OL-04 Keep one writer connection per Node handle and run whole write transactions in order.
      Preserve commit, rollback, revision and failure handling.
- [x] OL-05 Reject a write nested in a write immediately. Audit current callers for this pattern first.
- [x] OL-06 Keep one connection for read transactions, with a temporary connection when it is busy.
      Verify that reads never see uncommitted rows.
- [x] OL-07 Test overlapping writes, busy databases, failed rollback, connection replacement, close
      during a queued write and file replacement during restoration.
- [x] OL-26 Stop the change check from releasing SQLite locks. See the
      [file lock rule](operation-latency-specification.md#file-locks).

Tests for this section are in `kept-connection.test.ts` and `live-database-file.test.ts`. See the
[connection result](operation-latency-specification.md#connection-result) for measurements.

## Verified state

- [x] OL-08 Extend `change-ledger.ts` with `data_version` and a mark that lasts across transactions.
      Test every event listed in the specification.
- [x] OL-09 Add an optional adapter capability for a persistent writer connection. Adapters without
      it must keep complete verification.
- [x] OL-10 Verify each effect against the remembered shared rows and final live rows. Keep the
      ignored-insert test passing without a complete read.
- [x] OL-11 Reuse verified state at capture entry, and store the next state only after commit.
      Discard it after every error, rollback or replacement.
- [x] OL-12 Verify only new rows during publication and materialization when state is reused. Reject the
      action when [protected state](operation-latency-specification.md#protected-state) changes.
- [x] OL-25 Replace the inner image protection reads with an exact count of written rows. Keep the
      complete comparisons around handlers and publication.
- [x] OL-13 Compare stored history from reused and complete verification for the same inputs. Cover
      single, nested, batch, image and local-publication actions.
- [x] OL-14 Test changes from another connection and a real CLI command between server writes. Include
      altered history, schema, enrollment and materialization.

Tests for this section are in `verified-state-reuse.test.ts` and `persistent-writer.test.ts`. See the
[reuse result](operation-latency-specification.md#reuse-result) for measurements. Adding a card missed
its 25 ms limit in that session and met it in the
[final measurements](../performance/operation-latency-performance.md).

## Board updates

- [x] OL-15 Show a new card immediately with a pending state. Cover success, failure, draft recovery,
      namespace changes and several quick additions.
- [x] OL-16 Show edited text and partition changes immediately. Preserve later edits when an earlier
      request fails.
- [x] OL-17 Show gluing, ungluing and restacking immediately. Match server rules for stored cards,
      leftover group members and stacking order.
- [x] OL-18 Send requests for the same card in order, and keep polling paused until they finish.

Tests for this section are in `pending-edits.test.ts`, `write-order.test.ts`,
`board-card-rules.test.ts`, `board-persistence.test.ts`, `client-card-actions.test.ts`,
`CardComposer.test.ts` and `page.test.ts`. They run without a real browser. OL-21 covers that check.

## Verification and release

- [x] OL-19 Run source, type, lint and format checks. Limit local tests to the available CPU and keep
      temporary files from filling `/tmp`.
- [x] OL-20 Run the native, WASM and browser capture suites, package checks and the end-to-end tests.
- [x] OL-21 Measure the final build against the baseline and add a report under `docs/performance/`.
      Confirm adding, editing and moving cards in a browser.
- [x] OL-22 Update the verification rule in the
      [merge plan](action-stamping-merge-plan.en.md#84-persistent-recording-replacement) and affected
      performance reports. Add changesets for each changed package.
- [x] OL-23 Review the final diff for unused paths from the prototype and the earlier ledger.

Every source test file passed on `d116ae30`. Some files needed a second run after the test machine ran out
of processes and temporary space. The native and WASM capture suites, the installed package check and the
release script tests also passed. The [final measurements](../performance/operation-latency-performance.md)
met every limit.

OL-20 needed CI for the browser capture suite and the end-to-end tests, because the machine used for
this work has no browser. On 2027-01-01, the user confirmed that all CI tests passed after
`27f645f9` in 23 minutes 21 seconds. The end-to-end card test now waits for the saved card before it
reloads the page.

The user accepted the performance on 2027-01-01 as enough for a first step, which closes OL-21. No
separate record of editing and moving cards in a browser was kept at that time. An end-to-end test now
edits and moves a card and checks both changes after a reload. It passed in the CI run that the user
confirmed after `841d6d31`.

## Later work

- [x] OL-24 Decide whether stored checkpoints are worth adding for CLI commands and server restarts.
      Use measurements from OL-21.

Stored checkpoints are not part of this work. The first write on a connection took 163 to 176 ms at
121 actions and 535 to 540 ms at 1,000 actions in the OL-21 measurements. The server now runs that
check in the
[background after a start](operation-latency-specification.md#preparation-after-a-start), so the
first edit usually avoids it. CLI commands still run it. A later change reads the history once in
that check, which reduced it from 524 ms to 340 ms at 1,000 actions. See the
[measurements](../performance/operation-latency-performance.md#first-writes-and-cli-commands).
Consider checkpoints again if that pause becomes a problem as history grows.
