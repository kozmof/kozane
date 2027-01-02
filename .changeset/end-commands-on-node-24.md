---
"kozane": patch
---

Work around a Node 24 bug that could leave a finished command running forever. The command printed
its output, usually an error, but never returned to the shell.
