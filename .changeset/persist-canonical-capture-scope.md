---
"@kozane/core": minor
"kozane": patch
---

Add schema 43 transaction-owned capture scope markers for nested handler entry,
between-handler boundaries and canonical history publication. Verify marker
identity through handler boundaries and local publication, reject stale or forged
markers and clear the scope before successful completion. Roll markers back with
the owning transaction and exclude them from recovery snapshots and JSON exports.

Keep recovery writes blocked and refuse recovery readiness while a scope is
present. Epoch activation, persistent capture admission and unblocking remain
separate work.
