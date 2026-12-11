---
'@tessere/expression-javascript': minor
---

**Breaking:** `util` holds only the helpers that the distribution mounts on the engine, given with `withUtil`, and an engine without any gives its expressions no `util`. A distribution that wants what `util` held mounts helpers of its own, as the Standard Distribution does: `lodash`, `jsonpath`, `date`, `base64` and `uuid`. An expression that calls a helper that isn't mounted is an error, which lists those that are, and one that can reach a helper marked `varies` is refused in a workflow's steps. `HELPER_NAMES` is gone: an engine's `names` gives the names it gives every expression.
