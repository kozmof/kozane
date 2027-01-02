---
"@kozane/core": patch
---

Retain the checked registry in composition recording wrappers and the checked envelope and destination during replay. Copy replay input before binding preparation so caller getters cannot substitute contracts, root kinds, children or transaction destinations.
