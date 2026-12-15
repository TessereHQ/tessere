---
'@tessere/dsl': patch
'@tessere/manifest': patch
---

A schema with both `exactlyOne` and `atMostOne`, such as the Redis connector's request, now has both checked: `validate` refuses a step that gives more than one of `value`, `values`, `members`, `field` and `fields`, with `DSL_EXCLUSIVE`, instead of leaving it to fail when it runs. A test's mock of such a request, and the values a component is built from, are checked the same way.
