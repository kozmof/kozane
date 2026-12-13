---
"@kozane/core": patch
---

Require mutating business triggers to run after writes before admitting canonical
action capture. Refuse trigger programs that skip or replace writes, while keeping
validation-only guards and complete capture of intermediate row images.
