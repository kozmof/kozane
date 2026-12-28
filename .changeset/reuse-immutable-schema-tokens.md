---
"@kozane/core": patch
"kozane": patch
---

Speed repeated schema inspections during recovery by sharing immutable SQL token
values and reusing their serialized form. Read current schema metadata on every
inspection and preserve independent token arrays for public normalization calls.
