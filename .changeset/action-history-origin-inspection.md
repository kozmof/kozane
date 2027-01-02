---
"@kozane/core": patch
---

Add `inspectActionHistoryOrigin` to match retained canonical history against an
independently trusted original request, bindings and capture metadata. Inspect
one snapshot without writes and refuse mismatches or effect-set identity reuse.
