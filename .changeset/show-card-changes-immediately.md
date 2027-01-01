---
"@kozane/client": minor
"kozane": minor
---

Show new cards, edits, gluing, ungluing and stacking changes on the board before the server answers.
A failed change is undone without losing later changes. Its text returns to the composer unless
another draft is already open.
Requests for the same card are now sent in the order they were made.
Waiting requests are still sent after leaving the board, and the page asks before it unloads while
one is waiting.
