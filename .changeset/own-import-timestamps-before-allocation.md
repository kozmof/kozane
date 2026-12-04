---
"@kozane/core": patch
---

Copy and validate imported card ID and timestamp fields before clock allocation. Refuse nonplain timestamp fields without invoking getters and keep recording and replay consistent when a clock callback mutates its input.
