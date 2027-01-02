---
"@kozane/core": minor
---

Let a database adapter offer a `PersistentWriter` when consecutive writes keep the same connection.
Captured writes then reuse the history they already verified on that connection. Adapters that offer
no writer keep the complete verification in every write.
