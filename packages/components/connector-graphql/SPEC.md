# @tessere/connector-graphql specification

This document specifies the GraphQL connector. It is part of the Tessere specification: read [section 3.3 of the top-level SPEC.md](../../../SPEC.md#33-connectors) first, which holds the requirements every connector must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The design is in [the GraphQL proposal](../../../docs/proposals/graphql.md), a draft, sections 10 to 12. Its requirements get ids, under the prefix `GQL-`, when it is accepted; until then, this document describes what is implemented. What it shares with the GraphQL listener, such as how schemas, documents and values are checked, is in [@tessere/graphql's SPEC](../graphql/SPEC.md).

## 1. Operations

The type `GraphqlConnector` is declared in [manifest.yaml](manifest.yaml) (CORE-016), constructed as `(id, Config, $events, { description, queries: Queries, telemetry: $telemetry, source: $source })`, and its type `Query`, inside it, as `(id, document, { description, source: $source })`. It calls through an `HttpConnector` of `@tessere/connector-http`, whose settings and events its manifest copies; [src/Manifest.test.ts](src/Manifest.test.ts) compares them.

- **Settings** (`Config`). `endpoint`, the API's URL, `http` or `https`, which every call is sent to, with its query string; `schema`, the API's, the text of its SDL or a list of texts, as `%file(...)%` reads them, never an expression; and the HTTP connector's `headers`, `timeout`, `retryCount` and `retryDelay`.
- **Queries** (`Queries`, of `Query(id)`): documents, each a query or a mutation, or several, that steps send by their ids, as `query = @product`. Two with one id are refused.
- **Request** (CONN-008). Exactly one of `query`, one of the connector's queries, and `document`, a document of the step's own, which is never an expression; `operationName`, the operation to send, for a document of several; and `variables` and `headers`, whose values are evaluated for each call. Other keys are refused.
- **The call.** One `POST` to the endpoint, with the body `{ query, operationName, variables }`, leaving out what the request doesn't give, the headers `Content-Type: application/json` and `Accept: application/graphql-response+json, application/json;q=0.9`, as [GraphQL over HTTP](https://graphql.github.io/graphql-over-http/draft/) says, and the connector's headers, which the request's replace, by name, in any case, except those two.
- **Response** (CONN-009). The step gets the response, whatever its status and whatever it holds: `status`; `headers`, by lower-case name; and its `data`, `null` when it has none, `errors`, empty when it has none, and `extensions`, empty when it has none. A response is GraphQL's when its media type is `application/graphql-response+json` or `application/json`, and it is an object with `data`, an object or `null`, or `errors`, a list, or both, as `readResponse` reads it.
- **Retries** (CONN-002, CONN-003). Each attempt has `timeout` milliseconds. A query whose attempt fails, such as one that times out, or can't connect, or whose response says it is JSON but can't be parsed, is tried again up to `retryCount` times, `retryDelay` milliseconds apart: it reads, so it is safe to repeat, though it is sent with `POST`, which the HTTP connector takes from the connector. A mutation never is, since it may have run before its attempt failed. Nor is a call for any other response, whatever its status or errors.
- **Health** (CONN-006). It has no health of its own: an API is called for each step, and it holds no connection that the HTTP connector doesn't.

## 2. Checks

What a call sends is checked before it is sent, so that a mistake in a document fails the step that has it, with what is wrong, rather than the API's errors.

- **When the service starts**, each query is parsed, and validated against the schema, if the connector has one: one that can't be parsed, or doesn't match it, stops the start, with the code `GRAPHQL_INVALID_QUERY`, and every problem, with its line. A schema that can't be read stops it too, with `GRAPHQL_INVALID_SCHEMA`.
- **Each call**: the request's keys and their types; its document, a step's own when it is first sent, checked as a query is, once for each text; the operation it runs, which `operationName` names, or the document's only one; that it isn't a subscription, which the connector can't send; and, with a schema, the variables against the operation's, as `checkVariables` checks them, unconverted, so that a variable that is missing, `null` for a type that can't be, or of the wrong kind, is found with where it is, never its value.
- **Without a schema**, a document is only parsed, and its variables aren't checked: the API checks them.

## 3. Errors

A step fails with a `GraphqlError`, whose code is one of:

| Code                       | When                                                                                                                                                                                                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GRAPHQL_INVALID_REQUEST`  | The request can't be sent, and nothing was: a key it doesn't take, both or neither of `query` and `document`, a document that can't be parsed or doesn't match the schema, variables that don't fit, a subscription, or variables that can't be written as JSON |
| `GRAPHQL_CALL_FAILED`      | The call got no response, after its attempts                                                                                                                                                                                                                    |
| `GRAPHQL_INVALID_RESPONSE` | The response isn't GraphQL's, such as a proxy's page, an empty body, or JSON that can't be parsed                                                                                                                                                               |

Their messages, and their `problems`, name the connector, the query or the operation, and what is wrong, never a variable's value or a header's.

## 4. Events

The HTTP connector's events, `call.completed`, `call.retried` and `call.failed`, for each call it sends, with the call's `query`, when it sent one of the connector's, its `operation`, `query` or `mutation`, and its `operationName`, if it has one, before the HTTP connector's data. Their `url` is the endpoint without its query string, which can hold secrets. And its own, `call.rejected`, a warning, for a request it didn't send, with its `query` and `operationName`, if it gave them, and its `problems`. None holds a variable, a header or a value of the response.

## 5. Debugging

The connector reports no debug points of its own (DBG-011): its calls are reported by the code that makes them, a workflow's `ConnectorStep` (WF-040) and an agent's tools, as [section 5 of the core SPEC](../../system/core/SPEC.md#5-debugging) gives connectors, so that it has them without code of its own. Each call runs in a frame named after the connector as the script reaches it, through a reference, such as `GraphqlConnector(@orders)` for a step's `connector = @orders`, from its `getType()`, with a point before the operation, `call`, exposing the `request`, and one after it, `response`, exposing the `response`, or the `error` of a call that failed. A script's `GraphqlConnector`, of kind `connector`, takes no breakpoint: one on the step that calls it pauses before the step, and step into goes to the call. The connector masks nothing in what the points expose, since its manifest marks nothing `sensitive` (WF-024); the session shows the values of the script's secrets as `‹secret›` wherever they appear (NFR-002).

While an execution is paused at one of these points, the connector is not in the middle of an operation for it, since the points come before and after one: the other executions call the server as usual. The `HttpConnector` it calls through has no frame of its own: its call is the GraphQL connector's.

## Telemetry

The type takes its telemetry handle as `$telemetry` (FW-016), which records nothing in a distribution without a telemetry provider, as [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md) describes. Every span carries `tessere.component.type` and `tessere.component.id`. Durations are given in milliseconds, which the engine exports in seconds (NFR-014). It takes where the script defines it, and each of its queries, as `$source`, for their spans (OBS-011).

Its spans are named for the blocks of the script, as the script reaches them, through a reference, with core's `blockSpan`, built the first time telemetry is on and kept, and carry `tessere.block.type`, `tessere.block.id` and, for a block written in a script, `code.file.path` and `code.line.number`, from its `$source` (OBS-011). Its calls are made by the HTTP connector it calls through, which it gives its own handle, its type and its `$source` ([connector-http SPEC](../connector-http/SPEC.md#telemetry)), so that the HTTP connector has no span of its own, as it has no frame:

- **A call of one of its queries**, `query = @orders`, is a span of the connector's, `GraphqlConnector(@api)`, of kind `internal`, a child of the span of the code that makes the call, which covers the whole call, its retries included. It holds a span of the query for each attempt, `Query(@orders)`, of kind `client`, the HTTP connector's, a child of the connector's span, as the script writes the query inside its connector, with `tessere.block.type` `Query` and `tessere.block.id` `orders`. A call that fails fails the connector's span, with the code of its error, such as `GRAPHQL_CALL_FAILED`, and one it refuses, which sends nothing, fails it with `GRAPHQL_INVALID_REQUEST`, without a span of the query.
- **A call of a document of the step's own** has the connector's span alone for each attempt, `GraphqlConnector(@api)`, of kind `client`, the HTTP connector's.

Each attempt's `client` span is the innermost of the call: its trace goes on to the API in the call's headers. It keeps the HTTP connector's attributes, among them `http.request.method` and `url.template`, the endpoint's path, which the conventions' name, `POST /graphql`, is made of, with `graphql.operation.type` and `graphql.operation.name`, as OpenTelemetry's conventions for GraphQL name them. The document isn't recorded, nor are variables, unless the operator captures them.

While the operator captures `calls` (OBS-014), each attempt's `client` span captures what it sent and got back, as the HTTP connector's does ([connector-http SPEC](../connector-http/SPEC.md#telemetry)): `url.full`, the endpoint with its query, redacted (OBS-012); the headers the operator names; `http.request.body.content`, the body it sent, `query`, the document, `operationName` and `variables`, as JSON; `http.response.body.content`, the response's body, `data` and `errors`; and `tessere.error.causes` for an attempt that got no response, or one whose JSON can't be parsed. The connector's own span, of a call of one of its queries, captures nothing. Under `failed`, only an attempt that failed captures: one with a status of 400 and above, or no response, but not one whose response has `errors` with a status of 200, nor one whose response isn't GraphQL's, which fail the connector's span, not the attempt's, unless it says it is JSON but can't be parsed, which fails both.

## Status

Implemented, and tested against a server of the tests' own: settings, queries and their checks at the start, documents of steps' own, operations, variables against the schema, the headers a call sends, responses with and without errors, of either media type, responses that aren't GraphQL's, calls that get no response, retries of queries and not of mutations, events and spans. The Standard Distribution includes it, `packages/qa` runs it end to end, against the GraphQL listener, and [examples/hello-graphql](../../../examples/hello-graphql/index.tess) runs on it, with its tests mocking it. Not yet done: what the [proposal's open questions](../../../docs/proposals/graphql.md#21-open-questions) leave open, such as subscriptions, uploads, and checking documents with `tessere validate`.
