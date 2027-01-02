---
"kozane": patch
---

Add an opt-in Node capture factory that discovers required existing image
descriptors under the writer lock and retains them with canonical history.
Preserve immutable name identities and atomic rollback without a supplied catalog.
