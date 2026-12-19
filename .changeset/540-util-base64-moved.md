---
'@tessere/tessere': minor
'@tessere/tessere-cli': minor
---

**Breaking:** `util.base64` is gone: write `util.std.base64.encode(text)` and `util.std.base64.decode(text)`, Tessere's own, which work as it did, in every distribution and every engine. `@tessere/tessere/util` and `@tessere/tessere-cli/util` no longer export `base64`.
