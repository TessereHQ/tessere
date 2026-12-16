---
'@tessere/dsl': minor
'@tessere/manifest': minor
---

**Breaking:** A schema with both `exactlyOne` and `atMostOne`, such as the Redis connector's request, now has both checked. `validate`, and so `tessere test`, refuse a step that gives more than one of `value`, `values`, `members`, `field` and `fields`, with `DSL_EXCLUSIVE`, where they accepted it before, such as under a test that mocks the Redis connector; against a real Redis such a step already failed when it ran. A test's mock of such a request, and the values a component is built from, are checked the same way.
