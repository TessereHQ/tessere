---
'@tessere/listener-filesystem': patch
---

A file that is already there when the listener starts, and is still being written, is now handled once its size has stayed the same for `settle`, as a file that arrives later is, instead of at once, half-written: as one `created` for a watcher with `existing`, and as one `changed` for a watcher without, which takes the rest of its write as before. The listener starts without waiting for such a file.
