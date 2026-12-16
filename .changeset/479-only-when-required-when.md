---
'@tessere/dsl': minor
'@tessere/manifest': minor
---

A component's manifest can now say that an attribute is allowed only for some values of another attribute, with `x-tessere.onlyWhen`, or required for some, with `x-tessere.requiredWhen`, such as a route's `retryCount`, which only some values of `onFailure` use. `tessere validate` reports a script that breaks such a rule at the attribute, naming both attributes and the values, and the values a component is built from are checked the same way. When the other attribute is left out, its default counts; when it is an expression or a placeholder, the rule isn't checked. Hovers and `tessere export components --type` say when an attribute is allowed or required.
