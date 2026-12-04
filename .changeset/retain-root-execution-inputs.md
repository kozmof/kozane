---
"@kozane/core": patch
---

Retain the root database and invocation input before preparation. Prevent dynamic getters from mixing envelopes or redirecting the transaction, and preserve unused binding providers after preflight failures.
