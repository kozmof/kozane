---
"kozane": patch
---

Route HTTP card creation through a prepared version 3 action with a bound card ID and creation clock. Preserve card, scope, storage and placement replies, and complete upload pins in the same transaction before capture publication. Own local callbacks, retain opaque upload timestamps and other local metadata, and roll back failed creation and publication together. Keep destination upload bookkeeping outside shared replay without activating production capture.
