---
"@kozane/core": patch
---

Guard composition input copying, path iteration and reader preparation against reentrant reads and dispatches. Roll back caught preparation failures before another reader or child runs, and preserve concurrent readers after preparation.
