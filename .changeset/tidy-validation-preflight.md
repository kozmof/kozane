---
"@kozane/core": patch
---

Refuse shared recovery projection validation when temporary schema objects exist or bundled migration history is incomplete or mismatched. Leave persistent validation rows and schema unchanged when these checks fail.
