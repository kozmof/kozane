---
"kozane": patch
---

Remove the application-only `runCapturedInventoryRepair` and
`runCapturedInventoryRepairInSession` runners. Managed inventory repair uses the
enrolled CLI action host and the shared `system.repair` handler.

Portable hosts record the repair envelope through `@kozane/core/actions` with
trusted capture and image publication. Use `withActionRecordingTransaction`
and `session.record` to share an outer commit with other roots and local work.
The migration guide is `docs/actions/core-write-boundaries.md`.

Retain repair rollback, image ownership, timestamps, no-op results and the six
acknowledged process-interruption checks. The old runners were application
internals. This change removes no additional published core exports.
