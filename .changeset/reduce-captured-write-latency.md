---
"@kozane/core": patch
"kozane": patch
---

Reduce the time each captured operation spends on repeated verification. Skip a repeated
complete read of protected history only when SQLite's change count and schema version account
for every write, and always read everything again before commit. Reuse decoded values for
identical stored contents, and confirm an already verified workspace enrollment with one
statement per request instead of three transactions.
