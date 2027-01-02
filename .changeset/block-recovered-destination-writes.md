---
"@kozane/core": minor
"kozane": patch
---

Add schema 42 opt-in recovery write blocking with immutable destination intent
and persistent SQL guards on shared application and canonical history tables.
Verify restored rows, history, initial bookkeeping and image protection before
committing a block. Preserve local observations and refuse captured no-op roots
before handler entry.

Expose portable blocking and record reading and a Node helper that rechecks
staged artifacts and image bytes. Preserve blocks across connections and restarts
and keep them outside recovery snapshots and JSON exports. Epoch activation and
unblocking remain separate work.
