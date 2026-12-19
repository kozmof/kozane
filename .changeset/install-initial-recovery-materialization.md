---
"@kozane/core": minor
"kozane": patch
---

Add schema 41 destination-owned initial recovery bookkeeping with an immutable
baseline and ordered selection. Install only after exact staged projection and
canonical history verification, protect all other rows and sequence counters,
and preserve later receiving edits on matching retries.

Expose portable installation and record reading, and a Node installer that
rechecks staged artifacts and image bytes before commit. Keep the record outside
portable snapshots and JSON exports. Epoch and write activation remain separate.
