---
"@kozane/core": patch
---

Recheck managed schema and complete migration history after the combined checkpoint history reader returns. Validate timestamps without JavaScript number conversion, refuse reader-side provenance changes before hashing and preserve source evidence for a clean retry.
