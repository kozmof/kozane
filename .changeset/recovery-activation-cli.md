---
"kozane": patch
---

Add `kozane db recovery activate --apply` to resume verified staged recovery and
enable canonical capture. Preserve committed phases across failures and retries,
bind trusted input and destination identities through commits and report current
progress with per-phase changes.
