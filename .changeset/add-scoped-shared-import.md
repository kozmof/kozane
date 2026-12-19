---
"@kozane/core": patch
---

Add an internal shared-row import executor for live action transactions. Validate complete shared table maps, bind missing card timestamps, preserve original envelopes and local metadata, and roll back caught failures with the root. Registry and CLI routing remain pending.
