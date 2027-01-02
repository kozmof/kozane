---
"kozane": patch
---

Add a Node workflow that saves a checkpoint image manifest, commits pending
protection and verifies physical bytes before returning retention. Preserve
earlier owners and retryable protection after refusal or failed commits.
