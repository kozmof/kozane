---
"@kozane/core": patch
---

Reserve replay root admission before reading caller options and copying invocation input. Retain the checked options through execution and reject caught reentrant calls before another handler runs, while preserving retries after ordinary preflight failures.
