---
'@tessere/dsl': patch
---

A script whose root block isn't the distribution's root type, such as a `Service` given to `tessere-cli`, now reports only that, and not every error that follows from it.
