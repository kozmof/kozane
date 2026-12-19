---
"@kozane/core": minor
"kozane": patch
---

Add schema 44 recovery epoch activation after exact blocked-destination,
bookkeeping, ledger, projection and image verification. Persist immutable initial
activation authority and admit shared writes only during canonical captured
handlers and history writes only during publication. Keep direct writes blocked
across connections and restarts.

Verify capture device, epoch and schema admission and protect authority receipts
through publication. Expose portable activation, metadata reading and Node
artifact verification. Preserve later captured work on matching activation retries
and keep activation outside portable snapshots and JSON exports.
