# Later sync tasks

Complete [phases 1–5 and the PR checkpoint](action-stamping-tasks.md) before
starting this checklist. These phases remain deferred until that checkpoint is
complete. Earlier implementation evidence is in the
[action stamping history](../archive/stamping/action-stamping-progress.md).

Keep phases 6–9 here so the stamping and restoration PR has a finite completion
list. Check tasks with evidence links and keep detailed implementation notes in
the relevant guides.

Settle phase 6 before implementing the sync protocol. Keep transport, conflict UI
and character-level text merging outside version one.

## 6. Resolve sync policy questions

- [ ] Choose the first sync setting from own devices, shared team workspaces or browser and offline use.
- [ ] Define semantic conflict rules for inventory placement, stacking and layer order, scope names and default namespaces.
- [ ] Define concurrent text edit ordering and durable preservation of losing text.
- [ ] Define sync retention and compaction for baselines, history and outcome receipts. Extend the [local retention policy](../actions/action-data-retention.md), which keeps recorded action data without automatic expiry and provides no complete text/history purge.
- [ ] Define recovery of offline pending work across schema epoch changes.
- [ ] Define coordinated deletion and text purge across baselines, original and execution inputs, effects, recovery catalogs and payload files, assets, backups and remote copies. Preserve surviving reconstruction and image ownership, define invalidation of affected artifacts and verify interrupted purge recovery. Decide how offline copies and rejected text are handled before promising cross-device erasure.
- [ ] Set retry limits and backoff for temporary failures and contention.

## 7. Add sync setup and durable state

- [ ] Implement resumable hub initialization from a populated workspace using a new baseline, verified asset manifest and idempotent setup identity.
- [ ] Archive existing origin history and start empty submission and materialization lists only after matching hub initialization succeeds.
- [ ] Stage joining an existing hub in a separate destination and activate only after verified installation.
- [ ] Preserve pending work on baseline-required responses and stop unsupported epoch recovery without replacing the workspace.
- [ ] Add durable confirmed cursors, queues, accepted-group mappings, receipts and ordered materialization selections.
- [ ] Track hub outcomes independently from local materialization, including blocked pending roots.
- [ ] Freeze each submitted root's contract version, envelope, bindings and dependencies with its canonical payload hash.
- [ ] Register and enforce conservative shared-table read and mutation footprints, including descendants, triggers and composition callback reads.
- [ ] Derive dependencies on earlier pending roots and require prerequisites to be materialized before local execution.
- [ ] Revalidate dependencies before submission and refuse changes to frozen dependency lists afterward.
- [ ] Persist entire prerequisite closures in unresolved state atomically before sending requests. Recover committed obligations even if no request was sent before a crash.
- [ ] Verify setup interruption, identity mismatches, dependency discovery, submission races and out-of-order prerequisite delivery.

## 8. Implement hub acceptance and asset transfer

- [ ] Upload and verify missing image bytes before replay. Keep missing assets retryable and refuse name and hash collisions.
- [ ] Check durable outcomes before contract compatibility or replay and return original receipts for identical retries.
- [ ] Check contract compatibility and frozen dependencies before domain execution. Keep unknown prerequisites retryable.
- [ ] Replay each root through its versioned registry inside a root savepoint without filesystem effects.
- [ ] Atomically commit authoritative executions, effects, manifests, `hub_seq` and acceptance receipts.
- [ ] Roll back permanently failed roots completely and persist only rejection receipts. Leave infrastructure failures retryable without permanent outcomes.
- [ ] Retain deduplication state for retried IDs and require bootstrap when compaction removes that state.
- [ ] Stage and verify downloads before bootstrap activation or reconciliation. Pin staged assets and keep network transfers outside database transactions.
- [ ] Verify idempotency, concurrent duplicates, payload mismatch refusal, failure isolation, unsupported contracts and interrupted or corrupt downloads.

## 9. Implement spoke reconciliation and expose sync

- [ ] Serialize cycles that pull through a fixed head, push prepared roots and pull again. Page only on complete root boundaries.
- [ ] Preflight replay contract compatibility and reconstruct confirmed state before replaying pending roots.
- [ ] Match authoritative root IDs against submitted work before pending replay, including blocked roots and lost-response cases.
- [ ] Apply rejection receipts through reconciliation even when no new groups arrive. Preserve origin effects, reasons and rejected text for recovery.
- [ ] Reject unsubmitted dependents locally and keep submitted dependents blocked until their hub outcomes resolve.
- [ ] Replay eligible pending roots in dependency order with separate savepoints and fresh execution scopes.
- [ ] Roll back failed replays completely. Move permanently failed unsubmitted roots to local recovery. Keep unresolved or accepted roots pending and blocked, and keep temporary failures pending. Preserve invocations, origin effects and failure reasons, and continue outcome recovery for unresolved roots.
- [ ] Create new rebase sets without overwriting origin history and omit blocked roots from the replacement materialization list.
- [ ] Commit shared rows, replay sets, queues, receipts, selections and `confirmed_seq` atomically. Keep receipt-only cursors unchanged.
- [ ] Verify own-action echoes, hub rejection application, uncertain submission, restoration after rebase and reconciliation crash recovery.
- [ ] Verify permanent local replay failures move unsubmitted roots to recovery while unresolved or accepted roots remain pending and blocked. Verify temporary failures stay pending and later authoritative acceptance materializes blocked roots exactly once.
- [ ] Simulate random offline edits and sync ordering across multiple spokes. Require convergence and recoverable rejected work.
- [ ] Expose the sync endpoint and `kozane sync <remote>` only after restoration and convergence checks pass.
