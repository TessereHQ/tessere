---
'@tessere/listener-filesystem': patch
---

A file that is already there when the listener starts, and is still being written, is now handled once its size has stayed the same for `settle`, as a file that arrives later is, instead of at once, half-written. The listener starts without waiting for such a file.
