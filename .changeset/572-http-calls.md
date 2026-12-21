---
'@tessere/connector-http': minor
'@tessere/connector-openapi': minor
'@tessere/connector-graphql': minor
---

While the operator captures `calls`, the span of each attempt of a call records what it sent and got back: the URL with its query, with the values of parameters such as `token` and `X-Amz-Signature` as `REDACTED`, the headers the operator names, never those that hold credentials, the request's and the response's bodies, a GraphQL call's document and variables among them, and the causes of the error of an attempt that got no response. Nothing is read again to capture it. A base URL's user and password are never recorded on a span, as `REDACTED:REDACTED`.
