---
"@kozane/core": patch
"kozane": patch
---

Reduce allocation during action capture by decoding validated hex directly into
bytes. Preserve canonical row validation and exact TEXT, BLOB and REAL values.
