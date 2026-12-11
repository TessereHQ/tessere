---
'@tessere/expression-mustache': minor
---

A distribution can mount helpers on the Mustache engine, which templates find on `util` and call as Mustache's lambdas, as `{{#util.upper}}Order {{params.id}}{{/util.upper}}`. A top-level tag that reads a helper that isn't mounted is an error, which lists those that are.
