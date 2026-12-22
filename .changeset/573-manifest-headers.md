---
'@tessere/manifest': minor
---

A `traced` map's schema can name the paths of its scope that hold an event's headers and its query, with `x-tessere: { headers: [request.headers], query: [request.query] }`, and those whose every value holds credentials, such as parsed cookies, with `credentials: [request.cookies]`, so that the DSL refuses a value that reads one holding credentials.
