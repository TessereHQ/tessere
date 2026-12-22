---
'@tessere/dsl': minor
---

`tessere validate` checks the `traced` maps of listeners and routes as it does a workflow's, and refuses a value that reads a header holding credentials or a client's address, such as `request.headers.authorization`, or all of `request.headers`, or a query parameter holding credentials, such as `request.query.token`, or all of `request.query`, or an OpenAPI route's cookie, such as `request.cookies.session`, and one whose reads can't be told, such as a Mustache template with a section, which may read one.
