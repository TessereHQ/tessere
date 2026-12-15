---
'@tessere/expression-javascript': patch
---

`validate` no longer warns that a JavaScript expression has no return statement when its body only throws, such as `{{ throw "x" }}`, or when each of its paths ends in a `throw`.
