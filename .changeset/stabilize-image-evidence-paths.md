---
"kozane": patch
---

Refuse image evidence when workspace aliases or managed image directories change
during verification. Keep archive fallback bound to the same workspace and reject
live files appearing during archive reads while preserving staged protection.
