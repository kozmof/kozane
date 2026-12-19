---
"@kozane/core": patch
---

Reserve action frames during child admission and recheck ownership after allocation callbacks. Roll back caught reentrant dispatch, SQL and scoped allocation failures before a child handler or completion hook runs.
