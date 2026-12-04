# Proposal: the GraphQL listener and connector

Status: draft, 2026-12-04. Its phases 1 to 4 are implemented (section 20): `@tessere/graphql`, the connector and the listener, which the Standard Distribution includes, and [examples/hello-graphql](../../examples/hello-graphql/index.tess), which runs on them. After review, the listener resolves the schema's fields with queries, mutations and resolvers, as GraphQL's servers do, rather than with routes, as the HTTP listener does (sections 5 and 19), and serves GraphiQL in development (section 15). The [listener-graphql](../../packages/components/listener-graphql/SPEC.md), [connector-graphql](../../packages/components/connector-graphql/SPEC.md) and [graphql](../../packages/components/graphql/SPEC.md) SPECs say what is implemented. The specification's requirements wait for the proposal to be accepted (section 22).

This proposal lets services serve and call [GraphQL](https://graphql.org) APIs, over HTTP, as the GraphQL Foundation's draft, [GraphQL over HTTP](https://graphql.github.io/graphql-over-http/draft/), says. The two components are designed together, with a package they share, as the gRPC components are ([the gRPC proposal](grpc.md)), and follow the HTTP and OpenAPI components wherever GraphQL lets them ([listener-http SPEC](../../packages/components/listener-http/SPEC.md), [the OpenAPI listener proposal](openapi-listener.md), [the OpenAPI connector proposal](openapi-connector.md)):

- `@tessere/listener-graphql`, which held a scaffold, provides `GraphqlListener`, which serves a GraphQL schema, and resolves its fields with workflows and agents.
- `@tessere/connector-graphql`, which held a scaffold, provides `GraphqlConnector`, whose steps send queries and mutations to a GraphQL API. It calls through an HTTP connector, as the OpenAPI connector does.
- `@tessere/graphql`, new, holds what both need: reading schemas and documents, checking them and the values of variables, checking the values of fields, GraphQL over HTTP's media types and status codes, and the failures.

They meet more of the SHOULD parts of LSN-006 and CONN-007, which ask the Standard Distribution for further listeners and connectors, and close [#171](https://github.com/TessereHQ/tessere/issues/171). With them, the GraphQL packages are no longer the placeholders that [#131](https://github.com/TessereHQ/tessere/issues/131) asks about.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 22 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Which operations](#2-which-operations)
3. [Serving a schema](#3-serving-a-schema)
4. [What a field reads](#4-what-a-field-reads)
5. [Queries, mutations and resolvers](#5-queries-mutations-and-resolvers)
6. [Values and errors](#6-values-and-errors)
7. [When a request can't be answered](#7-when-a-request-cant-be-answered)
8. [The listener](#8-the-listener)
9. [GraphQL over HTTP](#9-graphql-over-http)
10. [Calling an API](#10-calling-an-api)
11. [What a step gives and gets](#11-what-a-step-gives-and-gets)
12. [The connector](#12-the-connector)
13. [Schemas and documents](#13-schemas-and-documents)
14. [Values](#14-values)
15. [Limits, introspection and GraphiQL](#15-limits-introspection-and-graphiql)
16. [Tracing and metrics](#16-tracing-and-metrics)
17. [Testing scripts](#17-testing-scripts)
18. [How it works](#18-how-it-works)
19. [Alternatives considered](#19-alternatives-considered)
20. [Phases](#20-phases)
21. [Open questions](#21-open-questions)
22. [Accepting the proposal](#22-accepting-the-proposal)

## 1. Summary

A `GraphqlListener` serves one GraphQL schema, written in GraphQL's schema language (SDL), on a port and a path, `/graphql` by default. Its resolvers are attached to the schema's fields, as a GraphQL server's are: its `Queries` resolve the fields of the query type, as `Query(order)`, its `Mutations` those of the mutation type, as `Mutation(placeOrder)`, and its `Resolvers` those of the other object types, as `Type(Order)` with `Field(customer)`. A resolver maps the field's arguments, and the object it is a field of, to the parameters of a workflow or an agent, and its result to the field's value, or to an error; the handlers it refers to run first, such as the listener's check of a token, and can answer the field with an error before anything runs. A request, a query or a mutation, is handled in one execution, in which its fields are resolved, those of a query at the same time, as GraphQL resolves them, each with values of its own. A field without a resolver takes the property of its name of the object it is a field of, as GraphQL's default resolver does, so a workflow gives an object, and resolvers resolve only the fields the object doesn't hold as they are. A request GraphQL can't run, such as one whose document doesn't match the schema, is refused with GraphQL's errors before any workflow runs; a field whose resolver fails is `null`, with an error that only says so, `Internal error`, while the other fields keep their values. In development, the listener serves GraphiQL, in which to read the schema and try queries in a browser.

A `GraphqlConnector` calls one GraphQL API. Each step sends a query or a mutation, one of the connector's `Queries` or a document of its own, with its variables, and stores the response, whatever it holds: its `data`, its `errors` and its `extensions`, with the HTTP status and headers, so that the workflow decides what an error means (CONN-009). Only a call that gets no response, or a response that isn't GraphQL's, fails the step. A query is tried again when it gets no response, and a mutation never is.

Both read the schema as text, with `%file(...)%`, when the service starts. Documents are part of the script, never an expression, so data can't change what a request asks; its values travel beside it, as variables ([Appendix C](../../SPEC.md#appendix-c-security)). A value that doesn't fit its type is refused, naming where it is, never what it is.

They run on [graphql-js](https://github.com/graphql/graphql-js) 17, GraphQL's reference implementation, which is JavaScript without native code. GraphQL over HTTP is the components' own (section 18).

## 2. Which operations

| Operation      | Here                                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query`        | Served and called. Its fields are resolved at the same time                                                                                                                     |
| `mutation`     | Served and called. Its top-level fields are resolved one after another, as GraphQL says                                                                                         |
| `subscription` | Not yet: a `Type` of the subscription type stops the start, a request for a subscription is refused (section 7), and a step that sends one fails with `GRAPHQL_INVALID_REQUEST` |

A query or a mutation is a request and a response, which is what a workflow is: parameters and a result. A subscription is a stream of results, which needs a transport of its own, WebSocket or server-sent events, and so do `@defer` and `@stream`, which deliver a response in parts. They are open questions (section 21).

## 3. Serving a schema

```text
Project
  title = "Orders"

  Config
    graphql
      port = %env(GRAPHQL_PORT, "4000")%
      graphiql = %env(GRAPHIQL, "false")%

  GraphqlListener(api)
    Config
      port = {{ Number(config.graphql.port) }}
      schema = %file("schema.graphql")%
      graphiql = {{ config.graphql.graphiql === "true" }}

    Session
      requestId = {{ request.headers["x-request-id"] }}

    Handlers
      Handler(check-token)
        store
          token = {{ request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1] }}

        Errors
          Error(unauthenticated)
            condition = {{ !vars.token }}
            message = "A bearer token is required"
            code = "UNAUTHENTICATED"

    Queries
      Query(order)
        Handlers
          Handler(@check-token)

        Workflow(@get-order)
          params
            token = {{ vars.token }}
            orderId = {{ args.id }}

        Errors
          Error(forbidden)
            condition = {{ !workflow.authorized }}
            message = "Not allowed"
            code = "FORBIDDEN"

        value = {{ workflow.order }}

    Mutations
      Mutation(placeOrder)
        Handlers
          Handler(@check-token)

        Workflow(@place-order)
          params
            token = {{ vars.token }}
            items = {{ args.input.items }}

        Errors
          Error(out-of-stock)
            condition = {{ workflow.outOfStock }}
            message = "Some items are out of stock"
            code = "OUT_OF_STOCK"

        value
          orderId = {{ workflow.orderId }}
          status = "PLACED"

    Resolvers
      Type(Order)
        Field(total)
          value = {{ parent.totalCents / 100 }}

        Field(customer)
          Workflow(@get-customer)
            params
              customerId = {{ parent.customerId }}
```

with `schema.graphql` beside the script:

```graphql
type Query {
  order(id: ID!): Order
}

type Mutation {
  placeOrder(input: PlaceOrderInput!): PlacedOrder!
}

type Order {
  id: ID!
  status: OrderStatus!
  total: Float!
  customer: Customer
}

type Customer {
  id: ID!
  name: String!
}

enum OrderStatus {
  PLACED
  SHIPPED
}

input PlaceOrderInput {
  items: [OrderItem!]!
}

input OrderItem {
  sku: String!
  quantity: Int!
}

type PlacedOrder {
  orderId: ID!
  status: OrderStatus!
}
```

`%file("schema.graphql")%` reads the file as text when the service starts, relative to the script, inside the project root (DSL-052, DSL-123), so `tessere validate` reports a file that isn't there, and a bundle carries it (DSL-125).

A client sends

```http
POST /graphql HTTP/1.1
Content-Type: application/json
Accept: application/graphql-response+json, application/json;q=0.9
Authorization: Bearer eyJhbGciOi…

{"query":"query Order($id: ID!) { order(id: $id) { id status total customer { name } } }","variables":{"id":"o-17"}}
```

and gets `{"data":{"order":{"id":"o-17","status":"PLACED","total":12.5,"customer":{"name":"Ada"}}}}`. The query `order` runs `get-order`, whose result's `order` holds `id`, `status`, `totalCents` and `customerId`: the fields `id` and `status` read their properties; `total` is worked out from `totalCents`, without a workflow; and `customer` runs `get-customer`, with that `customerId`, because the client asked for it, and its result, the customer, is the field's value. A client that doesn't ask for `customer` doesn't run `get-customer`. With `GRAPHIQL=true`, a browser that opens `http://localhost:4000/graphql` gets GraphiQL, in which to read the schema and try the query (section 15).

## 4. What a field reads

Each request is handled in an execution of its own (LSN-007), whose `Session` reads `config` and `request`, as the context of other GraphQL servers does:

| Name      | Value                                                                                                                                                                                                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `request` | The request: its `method` and `path`; its `headers`, by lower-case name, a text, or a list of texts for a header given more than once; its `operation`, `query` or `mutation`; and its `operationName`. The last two are undefined until the operation is known, and the name for an operation that has none |

A resolver and its handlers read `session`, and, for the field they resolve:

| Name                | Value                                                                                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `args`              | The field's arguments, by name, as GraphQL coerced them: variables replaced by their values, defaults applied, and each value as section 14 says. Empty for a field without arguments |
| `parent`            | The object the field is a field of, as its resolver or its property gave it: for `Order.customer`, the order. `null` for a field of the query or mutation type                        |
| `vars`              | What the resolver's handlers kept with their `store`                                                                                                                                  |
| `workflow`, `agent` | The result of the resolver's call, in its `Errors` and `value`; in a handler, the result of the handler's own call, in its `store` and `Errors`                                       |

The fields resolved at the same time each have their own `args`, `parent`, `vars`, `workflow` and `agent`, which the others never see: a request is one execution, but its fields are not one sequence of handlers. A run never sees graphql-js's objects, the document, or the request's variables as a whole, only what a mapping gives it (LSN-008).

## 5. Queries, mutations and resolvers

A GraphQL server attaches resolvers to the fields of its schema's types, as graphql-js's resolvers, Apollo's resolver map and AWS AppSync's resolvers are, and the listener does the same:

| Collection  | Holds                                                                                                | Resolves                              |
| ----------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `Queries`   | A `Query` for each field it resolves, as `Query(order)`                                              | The fields of the schema's query type |
| `Mutations` | A `Mutation` for each field it resolves, as `Mutation(placeOrder)`                                   | The fields of its mutation type       |
| `Resolvers` | A `Type` for each object type, as `Type(Order)`, with a `Field` for each field, as `Field(customer)` | The fields of its other object types  |

- **Names.** A resolver's id is the name of its field, and a `Type`'s the name of its type, as the schema writes them. The query and mutation types may have other names than `Query` and `Mutation`, as `schema { query: RootQuery }` gives them: `Queries` and `Mutations` resolve them whatever they are called. A field's [schema coordinate](https://spec.graphql.org/draft/#sec-Schema-Coordinates), as `Order.customer`, names it in events and messages, but can't be an id, which holds no `.`, so a `Type` holds the resolvers of its fields.
- **Checked against the schema** when the listener is built, each naming the listener and the resolver, as `Query(ordr)`: a field its type doesn't have, listing the type's fields; `Mutations` for a schema without a mutation type; a `Type` the schema doesn't have, or that isn't an object type, since an interface's fields are resolved on the object types that implement it, and a union has none; a `Type` of the query, the mutation or the subscription type; and two resolvers of one field (LSN-003).
- **Fields without a resolver** take the property of their name of the object they are fields of, as GraphQL's default resolver does, without running anything: `get-order` gives the order, with its `id` and `status`, and only the fields it doesn't give as they are, `total` and `customer`, need resolvers. A field of the query or the mutation type has no object to read: without a resolver, it is answered with the error `Not implemented`, and the listener writes a warning, `field.unimplemented`, for each such field when it starts, as the OpenAPI listener does for an operation without a route.
- **A resolver** runs once for each value of its field that the request reads, once for `order`, and once for the `customer` of each order of a list, in four steps:
  1. **Its `Handlers`**, if it has any, in order: the listener's, as `Handler(@check-token)`, or its own. A handler calls at most one `Workflow(@id)` or `Agent(@id)`, keeps what its `store` gives in `vars`, and tries its `Errors`: the first whose `condition` holds answers the field with its error, and nothing after it runs. Otherwise the next handler runs. A handler answers only with an error: the field's value is its resolver's.
  2. **Its call**, at most one `Workflow(@id)` or `Agent(@id)`, whose `params` it maps from the field's `args` and `parent`, `request`, `session`, `config` and `vars`, and whose result is `workflow` or `agent`.
  3. **Its `Errors`**, tried in order: the first whose `condition` holds answers the field with its error (section 6).
  4. **Its `value`**, the field's value, or, without one, the call's result. So a resolver whose workflow gives its field's value, as `get-customer` gives the customer, is its call alone, and one whose value comes from what the field already has, as `total` from the order's `totalCents`, needs no workflow. A resolver without a call needs a `value`, or an error without a condition, which always answers.
- **The listener's handlers**, in its `Handlers`, each with an id, run only where a resolver refers to one, as `Handler(@check-token)`, so that resolvers check their fields the same way, as middleware or a guard does in other GraphQL servers. A GraphQL handler has no validators: the schema checks every argument.

A request asks for several fields, which several resolvers resolve: LSN-003, which matches an event to at most one route, needs to say so (section 22). Each resolver is a route of the listener, of the kind `route` (CORE-019), and a `Type` holds routes.

## 6. Values and errors

An `Error`, in the `Errors` of a resolver or a handler, is one of GraphQL's errors, with which the field is answered when its `condition` holds (RSP-001):

| Attribute    | Value                                                                                                                                                    |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `condition`  | When it answers, evaluated with the field's values. Without it, it always does                                                                           |
| `message`    | The error's message, a text, as "Not allowed": the field is `null`, and the response's `errors` holds the error, with the field's `path` and `locations` |
| `code`       | The error's code, which the error's `extensions` hold, as `{ "code": "FORBIDDEN" }`, for clients to tell errors apart, as Apollo's and others' do        |
| `extensions` | More of the error's `extensions`, an object, such as `retryable = true` below it. `code` takes the place of a `code` of its own                          |

- **A value that doesn't fit**, such as a text for an `Int`, `null` for a field that can't be `null`, or an object of an interface or a union whose `__typename` doesn't name one of its types, is the script's error: the field fails, and `field.failed`, with the reason `data`, says where in the value, by its path, and what it should be. A value is checked where the request reads it, field by field, so what a workflow gives beyond what the request asks for is never checked.
- **A field that fails** is `null`, with the error `Internal error`, whose code is `INTERNAL_SERVER_ERROR`, and the reason in `field.failed`, in the log (RSP-002). A field that can't be `null` makes its parent `null` in its place, up to the nearest field that can be, as GraphQL says. The other fields keep their values.
- **The listener's errors**, in its `Errors`, each with an id. Those whose id names an error the listener gives itself replace it, as the HTTP listener's responders do (LHTTP-015): `Error(internal)` and `Error(not-implemented)`, with the message and code of the error they replace unless they give their own. One whose `condition` doesn't hold leaves the listener's own error. One that fails is the script's error: the field gets the plain `Internal error`, and `field.failed` names it. A resolver or a handler reuses any of the others, as `Error(@forbidden)`.
- **Errors of the request**, found before any field is resolved, such as a document that doesn't match the schema, are GraphQL's own, which no `Error` replaces (section 7).

## 7. When a request can't be answered

GraphQL tells two kinds of error apart: errors of a request, which stop it before it runs, and errors of a field, which make the field `null` while the rest of the response is given. The status codes are [GraphQL over HTTP's](https://graphql.github.io/graphql-over-http/draft/#sec-application-graphql-response-json):

| Status | When                                                                                                                                                                                                                                                                   | Event               |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `200`  | The operation's response, without errors                                                                                                                                                                                                                               | `request.completed` |
| `200`  | With `graphiql`, GraphiQL's page, for a `GET` that takes `text/html` (section 15)                                                                                                                                                                                      | `graphiql.served`   |
| `294`  | The operation's response with errors, of a field that failed, or that an `Error` answered, with `application/graphql-response+json`; `200` with `application/json` (section 9)                                                                                         | `request.completed` |
| `400`  | The body isn't JSON, or the document can't be parsed                                                                                                                                                                                                                   | `request.rejected`  |
| `422`  | The body isn't a GraphQL request, such as one whose `query` is missing or `variables` isn't an object; the document doesn't pass GraphQL's validation, or is too deep (section 15); its operation can't be told, or is a subscription; a variable doesn't fit its type | `request.rejected`  |
| `404`  | A request to another path                                                                                                                                                                                                                                              | `request.unmatched` |
| `405`  | A method other than `POST`, but GraphiQL's `GET` (section 9)                                                                                                                                                                                                           | `request.rejected`  |
| `406`  | An `Accept` header that takes neither of GraphQL's media types                                                                                                                                                                                                         | `request.rejected`  |
| `413`  | A body larger than `maxBodySize`                                                                                                                                                                                                                                       | `request.rejected`  |
| `415`  | A body that isn't `application/json`                                                                                                                                                                                                                                   | `request.rejected`  |
| `500`  | A fault the script didn't cause                                                                                                                                                                                                                                        | `request.failed`    |

- **Errors of a request** are answered as GraphQL's errors, `{ "errors": [ … ] }`, without `data`: graphql-js's own for a document, which name the field, the type or the argument they are about, with their `locations` in the document, and the listener's for a variable, which name the variable and the path in its value, never the value itself, as `Variable "$input" at "items[1].quantity": must be an Int`. With introspection off, graphql-js's don't suggest names (section 15).
- **Errors of a field** have the field's `path` and `locations`, and the message and code its `Error` gave, or those of the error the listener gives itself (section 6).
- **Errors of HTTP**, from `404` to `415`, and `500`, are written as GraphQL's errors too, `{ "errors": [{ "message": "Only POST is served" }] }`, with `application/json`, so that a client reads them as it reads the others.
- **A request whose client goes away** before it is answered ends as `request.cancelled`: the runs it started go on to their ends, since a run can't be cancelled yet (WF-007), no field starts a run after it, and nothing is sent.

## 8. The listener

| Setting         | Default    | Meaning                                                                                                                          |
| --------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `port`          |            | Required: the port to listen on                                                                                                  |
| `host`          | `0.0.0.0`  | The address to listen on                                                                                                         |
| `path`          | `/graphql` | The path it serves GraphQL on                                                                                                    |
| `schema`        |            | Required: the schema's text, in SDL, one or a list, each read with `%file(...)%` (section 13)                                    |
| `drainTimeout`  | `10000`    | Milliseconds the requests in progress get to finish when the service stops                                                       |
| `maxBodySize`   | `1048576`  | The largest body it reads, in bytes: 1 MiB. A larger one is answered `413`                                                       |
| `maxDepth`      | `10`       | How deep a document may nest fields (section 15)                                                                                 |
| `introspection` | `false`    | Whether it answers introspection, `__schema` and `__type`, with which tools read the schema (section 15). `true` with `graphiql` |
| `graphiql`      | `false`    | Whether it serves GraphiQL to a browser that opens its path (section 15)                                                         |

- **Starting** (LSN-001). The schema is read, and the resolvers checked against it (section 5), when the listener is built, so that a schema that can't be read, or a field it doesn't have, stops the service from starting, naming the listener, the resolver, and for the schema the file, by its place in a list, and the line. `start` resolves once the listener accepts requests, and fails, naming the address, when it can't listen.
- **Stopping** (LSN-002). `stop` takes no more requests, lets those in progress finish, for up to `drainTimeout`, after which it closes their connections, with a warning, and closes.
- **Workers.** Its connections are HTTP's, which the cluster module gives to one worker each: the manifest declares `workers: all`, as the HTTP listener's does (the [workers proposal](workers.md)).
- **Events**, none of which holds a variable, an argument, a header or a field's value, and none of whose fields is public, since no client follows a run (RSP-004):

| Event                 | Level | When                                                                            | Data                                                                                                                                                                                         |
| --------------------- | ----- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`    | warn  | The session mapping failed                                                      | `error`                                                                                                                                                                                      |
| `request.received`    | debug | The request's operation is known, before its fields are resolved                | `operation`, `operationName`                                                                                                                                                                 |
| `request.completed`   | info  | It was answered with its operation's response, with or without errors           | `operation`, `operationName`, `status`, `errors`, how many the response has, `duration`                                                                                                      |
| `request.unmatched`   | info  | A request to another path                                                       | `method`, `path`, `status`, `duration`                                                                                                                                                       |
| `request.rejected`    | info  | An error of the request, or of HTTP, before any field is resolved               | `reason`: `method`, `accept`, `media-type`, `size`, `body`, `parameters`, `syntax`, `validation`, `operation` or `variables`; `problems`, `operation`, `operationName`, `status`, `duration` |
| `request.failed`      | error | A fault the script didn't cause: `500`, with the error in the system log        | `operation`, `operationName`, `status`, `duration`                                                                                                                                           |
| `request.cancelled`   | info  | The client went away before the answer                                          | `operation`, `operationName`, `duration`                                                                                                                                                     |
| `field.failed`        | error | A field failed (section 6)                                                      | `field`, `path`, `handler`, `workflow` or `agent`, `errorId`; `reason`: `mapping`, `parameters`, `workflow`, `agent`, `store`, `error`, `value`, `data` or `internal`; `error` or `problems` |
| `field.unimplemented` | warn  | When it starts, for each field of the query or mutation type without a resolver | `field`                                                                                                                                                                                      |
| `graphiql.served`     | debug | GraphiQL's page was served (section 15)                                         | `status`, `duration`                                                                                                                                                                         |

Each request that reaches the listener ends in exactly one of `request.completed`, `request.unmatched`, `request.rejected`, `request.failed`, `request.cancelled` and `graphiql.served`. `field` is the field's coordinate, such as `Order.customer`, and `path` where it is in the response, such as `orders[2].customer`. `handler` is the id of the handler that was running, when it has one; `workflow` or `agent` what that handler, or the resolver, called; and `errorId` the id of the `Error` whose expressions failed. The reason `error` is such an `Error`, and `value` a resolver's `value` that failed. The `problems` of `request.rejected` are the errors' messages, as the client gets them: those of a document name its fields and types, and graphql-js's can quote a literal the document holds; a variable's value is never in them.

## 9. GraphQL over HTTP

The listener and the connector speak [GraphQL over HTTP](https://graphql.github.io/graphql-over-http/draft/), the GraphQL Foundation's draft, which the clients and servers of graphql-js, Apollo, Relay and urql follow:

- **POST.** A request is a `POST` to `path`, whose body is a JSON object of `query`, the document, a text; `operationName`, a text or `null`; `variables`, an object or `null`; and `extensions`, an object or `null`, which the listener reads and ignores. Its `Content-Type` is `application/json`, with `charset=utf-8` or no charset.
- **GET** of queries isn't served: a request of another method is answered `405`, with `Allow: POST`, or, with GraphiQL, `Allow: GET, POST`, whose page is the only `GET` the listener answers (section 15). The draft lets a server serve queries over GET, as a CDN can cache them, but a browser sends a GET from any page, with its user's cookies, without asking the server first, whereas a `POST` of JSON from another origin needs the server's leave (CORS). With what protection to serve GET is an open question (section 21).
- **Media types.** The listener answers with `application/graphql-response+json` a client whose `Accept` names it, at a quality no lower than `application/json`'s; with `application/json` a client that names only `application/json` or a range of it, such as `*/*` or `application/*`, or sends no `Accept`; and with `406` one that takes neither. The status codes are those of section 7 for both, but for a response with errors: `294` with `application/graphql-response+json`, as the draft says, and `200` with `application/json`, as its notes recommend, for the clients that predate the draft.
- **The connector** sends `Accept: application/graphql-response+json, application/json;q=0.9`, as the draft asks of a client that doesn't know the server, and reads section 12's responses.

## 10. Calling an API

```text
GraphqlConnector(catalog)
  Config
    endpoint = {{ config.catalog.url }}
    schema = %file("catalog.graphql")%
    headers
      authorization = {{ "Bearer " + config.catalog.token }}

  // The documents steps send by id, as query = @product. Each is checked
  // against the schema when the service starts.
  Queries
    Query(product)
      description = "A product, by its SKU"
      document = %file("graphql/product.graphql")%
    Query(reserve)
      document = "mutation Reserve($sku: String!, $quantity: Int!) { reserve(sku: $sku, quantity: $quantity) { reservationId } }"

Workflow(price-order)
  …
  Steps
    ConnectorStep(product)
      connector = @catalog
      options
        query = @product
        variables
          sku = {{ params.sku }}
```

with `graphql/product.graphql`:

```graphql
query Product($sku: String!) {
  product(sku: $sku) {
    name
    price
  }
}
```

A step reads only `config`, `params` and `state`, so a workflow that sends its caller's token on takes it as a parameter.

## 11. What a step gives and gets

The connector declares its request (CONN-008):

| Field           | Value                                                                                                                               |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `query`         | One of the connector's queries, as `query = @product`                                                                               |
| `document`      | A document of the step's own, when it isn't one of the connector's queries. Never an expression. A step gives `query` or `document` |
| `operationName` | The operation to send, for a document of several. Never an expression                                                               |
| `variables`     | The values of the operation's variables, by name, each of which may be an expression evaluated when the step runs                   |
| `headers`       | Headers for this call, which replace the connector's of the same name, each of which may be an expression                           |

A step stores the response, whatever it holds (CONN-009): `{ status, headers, data, errors, extensions }`, the HTTP status, such as `200`, `294` or `422`; the response's headers, by lower-case name, as the HTTP connector gives them; and the GraphQL response's `data`, `null` when it has none; its `errors`, `[]` when it has none; and its `extensions`, `{}` when it has none. A step that only goes on with data gives a `condition` on `errors.length`, or the workflow's result maps an error, such as one whose `extensions.code` is `NOT_FOUND`, to an outcome of its own ([OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors)).

## 12. The connector

| Setting                    | Default  | Meaning                                                                                                                |
| -------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------- |
| `endpoint`                 |          | Required: the URL of the API, such as `https://api.example.com/graphql`                                                |
| `schema`                   |          | The API's schema, in SDL, one or a list (section 13), to check documents and variables against before anything is sent |
| `headers`                  |          | Headers sent with every call, such as a token from a secret                                                            |
| `timeout`                  | `30000`  | Milliseconds each attempt may take                                                                                     |
| `retryCount`, `retryDelay` | `0`, `0` | Retries of a query that got no response, after `retryDelay` milliseconds; a mutation is never tried again              |

and its `Queries`, each a `Query(id)` with a `document`, and a `description`.

- **Checks.** A document is parsed, and with `schema` validated against it, as the listener validates a request's, before it is first sent: the connector's `Queries` when the service starts, so that a misspelled field stops the start, as the database connectors' queries do; a step's own `document` when it is first sent, since the connector doesn't know it before. A document that can't be parsed, whose operation the step's `operationName` doesn't name, or that holds several operations without one, or a subscription, fails the step, as does one that doesn't match the schema. With `schema`, the step's variables are checked against the operation's before they are sent, as the listener checks a request's (section 14), and a value that doesn't fit fails the step, naming the variable and the path in its value. Nothing is sent for a step that fails a check.
- **Outcomes.** A step completes when the API responds, whatever its response holds, as an HTTP connector's does whatever its status (CONN-009). A response is GraphQL's when its body is a JSON object with `data` or `errors`: with `application/graphql-response+json`, whatever the status; with `application/json`, with a `2xx` status, or another one whose body is such an object, since many servers answer an error so. Any other response, such as a proxy's page for `502`, can't be read as GraphQL's: the step fails with `GRAPHQL_INVALID_RESPONSE`, which names the status and the media type. A call that gets no response fails the step with `GRAPHQL_CALL_FAILED`, after any retries.
- **Retries** (CONN-003). A query reads, so a query that got no response, such as one that timed out or couldn't connect, is tried again, up to `retryCount` times. A mutation may have run before its call failed, so it is never tried again, though GraphQL sends both with `POST`, which the HTTP connector doesn't try again: the GraphQL connector tells it that the call is safe to repeat (section 18).
- **Closing** (CONN-005). The connector holds no connection of its own: fetch's are Node's, which closes them when they are idle.
- **Events**: the HTTP connector's, for each call, with `operation`, `operationName` and, when it is one of the connector's, `query`, beside `method` and `url`: `call.completed` (debug), with the HTTP `statusCode`; `call.retried` (info); `call.failed` (warn), for a call that got no response; and the connector's own `call.rejected` (warn), for a step that failed a check, with what was wrong, as `problems`. None holds a variable, a header or a value of the response.

The codes of `GraphqlError`, which the listener shares for a schema it can't read:

| Code                       | When                                                                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GRAPHQL_INVALID_REQUEST`  | The step's document can't be sent: it can't be parsed, its operation can't be told or is a subscription, or it, or a variable, doesn't match the schema |
| `GRAPHQL_INVALID_RESPONSE` | The response isn't GraphQL's                                                                                                                            |
| `GRAPHQL_CALL_FAILED`      | The call got no response, after any retries                                                                                                             |
| `GRAPHQL_INVALID_QUERY`    | A query of the connector's can't be parsed, or doesn't match the schema, which stops the start                                                          |
| `GRAPHQL_INVALID_SCHEMA`   | A schema can't be read, or isn't a valid schema                                                                                                         |

## 13. Schemas and documents

- **`schema`** is the text of the schema, in GraphQL's schema language, or a list of texts, for a schema in several files, which a script reads with `%file("schema.graphql")%`, so that the files are the project's, checked and bundled as any other file it reads. The texts are read as one schema: a type of one file may refer to a type of another, and `extend type` adds to a type of another file. A text that can't be parsed, or a schema that isn't valid, such as a field of a type that none of the files declares, is refused, naming the file, by its place in a list, and the line.
- **Read once.** The schema is read when the service starts, and the types and fields it declares are fixed until it stops, as clients compile their documents against it. A list from data, such as the enum values of [#116](https://github.com/TessereHQ/tessere/issues/116), can't change what the schema declares: a value that must match live data is checked by a step.
- **Documents are part of the script.** A connector's document, as a query's or a step's, is a literal or a file, never an expression, as a database connector's statements are, so that data can't change what a call asks for; the values of a call travel as its variables (Appendix C). The listener reads a client's document as GraphQL does, and checks it against the schema before anything runs.
- **Validation.** `tessere validate` checks that `schema` and `document` are text, and that their files exist, but not the fields of resolvers and documents, since the DSL doesn't read GraphQL. A resolver's field is checked when the service starts, as is each of the connector's queries; a step's own document when it is first sent. Checking them when a script is validated is an open question.

## 14. Values

A GraphQL value is a JSON value, as GraphQL over HTTP sends it, and the components read and write them as such:

| GraphQL                       | Value                                                                                                                   |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `Int`                         | A whole number, from -2147483648 to 2147483647                                                                          |
| `Float`                       | A number                                                                                                                |
| `String`, `Boolean`           | A text, a boolean                                                                                                       |
| `ID`                          | A text. A whole number is taken too, and given as a text                                                                |
| An enum                       | The name of one of its values, a text                                                                                   |
| A scalar of the schema's own  | Any value, unchecked, such as a time as a text for a `DateTime`: the schema doesn't say what it holds                   |
| A list                        | A list. As an argument or a variable, a value that isn't a list is taken as a list of that one value, as GraphQL says   |
| An input object               | An object of its fields; one that isn't given takes its default, and a `@oneOf` input object holds exactly one          |
| An object, interface or union | An object, whose fields are read as section 5 says. For an interface or a union, its `__typename` names its object type |

- **Reading.** `args` are the arguments as GraphQL coerced them, from the document and its variables, plain values as the table says.
- **Checking variables.** A request's variables, and with a schema a step's, are checked against the operation's variable definitions before anything runs, with every problem, each naming the variable and the path in its value, such as `Variable "$input" at "items[1].quantity": must be an Int`, never the value: a variable that is required and missing, or `null`; a value of the wrong kind; an integer out of `Int`'s range; a name its enum doesn't have; a field its input object doesn't have, or one it requires that is missing. graphql-js's own messages show the value, so the components check variables themselves, before graphql-js coerces them.
- **Checking fields.** A field's value, from a resolver or a property, is checked against the field's type when the request reads it, without converting it: graphql-js would give an `Int` field's `"5"` as `5`, and a `String` field's `5` as `"5"`, but the listener refuses both, naming the path, as the gRPC listener refuses a field of the wrong kind, so that a mistake of the script shows rather than reaching clients changed.

## 15. Limits, introspection and GraphiQL

- **Introspection** (NFR-004). Introspection, the fields `__schema` and `__type`, lets a client read the whole schema. It is off by default, as the gRPC listener's reflection is: a request that asks for it fails validation, with `422`. With it off, graphql-js's validation messages don't suggest names either, as "Did you mean `orders`?", with which a client would read the schema bit by bit. `__typename` is always answered. A development environment turns it on, as `introspection = {{ config.env === "dev" }}`, for code generators and tools such as Postman; GraphiQL turns it on itself.
- **Depth.** A document may nest fields only `maxDepth` deep, counting each field of a selection, `order { customer { name } }` being three deep, through fragments, which add no depth of their own. A deeper one fails validation. Introspection's own fields aren't counted: graphql-js limits how deep they nest, with its recommended rules, which the listener applies too.
- **Size.** A body may be only `maxBodySize` bytes long.
- **GraphiQL**, the GraphQL Foundation's editor for GraphQL, which runs in a browser. With `graphiql = true`, a browser that opens the listener's path, a `GET` that accepts `text/html`, gets GraphiQL's page, with `200`, as `graphiql.served`. In it, GraphiQL reads the schema by introspection, shows its documentation, completes and checks a query as it is typed, and sends it to the same path, with the variables and headers written beside it, such as `authorization`. Any other `GET` is still answered `405`. The page is GraphiQL's own example for a CDN: it loads GraphiQL, React and graphql-js from esm.sh, at versions the listener pins, each with its hash, which the browser checks (Subresource Integrity), so that a file the CDN changes isn't run. The listener serves nothing else for it, and needs no package of GraphiQL's; a browser that can't reach esm.sh shows only the page's loading message. GraphiQL needs introspection, which `graphiql = true` turns on, and refuses `introspection = false` beside it. Since that shows the schema to whoever reaches the port, GraphiQL is for development, and off by default, as `graphiql = {{ config.env === "dev" }}`.
- **Cost.** Every field whose resolver calls a workflow runs it, once for each value of a list: a request for a hundred orders' `customer`s runs a hundred workflows. Depth and size bound a request, but not how many runs it causes. A limit of a request's cost, or of its runs, is an open question, as is resolving a list's fields together (section 21).

## 16. Tracing and metrics

The components follow OpenTelemetry's conventions for HTTP, and for [GraphQL](https://opentelemetry.io/docs/specs/semconv/graphql/graphql-spans/), which are still in development:

- **The listener's span**, of kind `server`, is named for the operation, as GraphQL's conventions name a server's span, `query Order`, or `query` for one without a name, and `POST /graphql`, HTTP's, for a request whose operation isn't known. It continues the trace of the request's `traceparent` and `tracestate` headers. It has `http.request.method`, `url.path`, `http.route`, the path, `http.response.status_code`, `server.port`, `graphql.operation.type`, `graphql.operation.name` and `tessere.session.id`. It fails for a `500`, as HTTP's conventions say, and for a field that failed, with `error.type` `INTERNAL_SERVER_ERROR`. The workflows its fields run are in its trace. `graphql.document`, which the conventions allow, isn't set: a document can hold literals of the client's.
- **The connector's span** is the HTTP connector's, of kind `client`, `POST /graphql`, whose trace goes on to the API in the call's headers, with `graphql.operation.type` and `graphql.operation.name`.
- **Metrics**: `http.server.request.duration` of the listener's requests, with `http.request.method`, `http.route`, `http.response.status_code`, `graphql.operation.type` and `error.type`; the HTTP connector's `http.client.request.duration` of each attempt.

## 17. Testing scripts

A test sends the listener a request, as the HTTP listener takes one, and gets its answer:

| `event`                                                                                         | `reply`                                                                      |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `query`, the document; `operationName`; `variables`; `headers`, which may give another `Accept` | `status`, as section 7 says; `data` and `errors`, as the response holds them |

The request is handled as one on a socket is, a `POST` of JSON to `path`, through the same checks and resolvers. Nothing listens, so no port is needed. A mock of the connector answers its `request` with a `response` of `data`, `errors`, `extensions`, `status`, `200` if not given, and `headers`, checked against what the connector declares.

## 18. How it works

- **`@tessere/graphql`** holds:
  - `loadSchema`, which reads the SDL texts into one schema with graphql-js, and names the file and the line of a problem;
  - `parseDocument`, `validateDocument`, which validates a document against a schema, with or without introspection and suggestions, its depth checked, and `selectOperation`, which finds the operation a request names, each giving its problems as GraphQL's errors, which both components use, the listener for a client's request, the connector for its queries and steps;
  - `checkVariables` and `checkOutput`, which check a variable's value and a field's against their types, with messages that name the path and never the value;
  - GraphQL over HTTP: the media types, the choice of one by `Accept`, a request's parameters read from its body, the status code of a response, and a response read by a client;
  - `GraphqlError` and its codes.
- **graphql-js** parses, validates and executes. The listener gives `execute` one resolver for every field, which runs the field's resolver, or reads its property, and checks the value against the field's type, and one for the types of interfaces and unions, which reads `__typename`. graphql-js does the rest of GraphQL: variables, arguments, fragments, `@skip` and `@include`, lists, `null` that bubbles up to its nearest nullable field, and the order of a mutation's fields.
- **HTTP**. The listener serves with Node.js's `http` module, as the MCP listener does: one path, one method, a body read up to its limit, and, with `graphiql`, GraphiQL's page, a text of the listener's own. The connector calls through an HTTP connector, which it builds, as the OpenAPI connector does, so that its timeout, retries, headers, events and spans are the HTTP connector's. GraphQL sends queries and mutations with `POST`, which the HTTP connector never tries again, since `POST` isn't safe to repeat: the HTTP connector takes `idempotent` from a connector built on it, beside `eventPath`, `eventFields` and `spanAttributes`, which says that a call is, in place of what its method says.
- **No native code.** graphql-js is JavaScript, under the MIT license, which GPL-3.0 code may use, and needs no install script.
- **Unit tests** (NFR-017) run the components against servers and clients of the tests' own: `@tessere/graphql`'s tests check schemas, documents and values with graphql-js; the connector's call a server in the test, on a free port, which answers as each test says, as the HTTP connector's do; the listener's are called over a real port by `fetch`, and with `inject`. `packages/qa` runs both end to end, the connector calling the listener (NFR-019).

## 19. Alternatives considered

- **Routes, as the HTTP listener's**, which the listener had at first: each `Route` named its field by its schema coordinate, as `field = "Query.order"`, and answered it with handlers and responders, as an HTTP route answers a request. It worked, but it read as HTTP. GraphQL's servers attach resolvers to a type's fields, as Apollo's resolver map and AWS AppSync's resolvers do, and a resolver gives its field's value, or an error; it doesn't build a response. Queries, mutations and the resolvers of other types, each named by its field, say what developers of GraphQL know, and a resolver whose workflow gives its value, the common case, is its call alone, where a route needed a handler and a responder for it. Handlers stay, for what runs before a resolver, but only answer with errors.
- **The listener on the HTTP listener**, as the OpenAPI listener is. The OpenAPI listener's operations are HTTP's routes, which its document describes, and each answers one request with one response, so the HTTP listener's routes, handlers and responders answer them. A GraphQL request is one route of HTTP, but its answer is built field by field, by many resolvers, each with its own values, and its status comes from GraphQL's result, not from a responder. The HTTP listener would need a route answered by code, and none of its handling would be used; what it would give, a server for one path and one method, Node.js gives. The listeners share the model, not the code, as the gRPC listener does.
- **[graphql-http](https://github.com/graphql/graphql-http)'s handler**, GraphQL over HTTP's reference implementation, from the draft's editors. Its status codes follow an earlier draft, `400` for every error of a request, and `200` for every response with `application/json`, and it parses, validates and executes itself, where the listener needs its own checks and messages: variables that don't show their values, introspection, depth. What would be left of it, choosing a media type and reading a body, is little code, which the connector needs too, to read a response.
- **Apollo Server, GraphQL Yoga, Mercurius.** Servers of their own, each with plugins, a model of context and resolvers written as code, and a size to match. graphql-js, on which they are built, does what the listener needs.
- **graphql-js 16**, which most of the ecosystem still runs. 17 is graphql-js's current major version, which validation that doesn't suggest names, executions that can be aborted, schema coordinates and `@oneOf` input objects need; its packages for Node.js are ES modules, as Tessere's are.
- **Only the query and mutation types' fields**, as the scaffold had, a route naming its operation and its field. A query would then have to give all of its value, `customer` included, whether the request asks for it or not, from one workflow. `Resolvers` resolve any object type's field, and only when the request asks for it.
- **A field per execution**, rather than a request. A request is the event (LSN-007): its session is mapped once, its span is one, and it ends in one outcome. Its fields are resolved in it, as a route's handlers run in an HTTP request's, but each with values of its own, since they run at the same time.
- **A schema from the script**, generated from the `Params` and `Result` of the workflows, as code-first GraphQL servers generate one from code. The schema is the contract that other teams compile their clients against, as a `.proto` file or an OpenAPI document is; written by hand, it changes only when its file does. Generating it is an open question.
- **Documents built from data**, such as a step's `document = {{ … }}`. Data could then change what a call asks for, as a statement built from data does in SQL; GraphQL has variables for values, and the components keep documents fixed in the script, as Appendix C asks of statements.

## 20. Phases

| Phase                        | Contents                                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. The shared package        | `@tessere/graphql`: schemas, documents and their checks, variables and values, GraphQL over HTTP, the errors                                                       |
| 2. The connector             | `GraphqlConnector`, with its `Queries`, and the HTTP connector's `idempotent`, with its tests against a server of their own                                        |
| 3. The listener              | `GraphqlListener`, its queries, mutations and resolvers, handlers and errors, introspection, depth and GraphiQL, with its tests over a real port and with `inject` |
| 4. Distribution and examples | The Standard Distribution includes both; `examples/hello-graphql`; `packages/qa`'s end-to-end test; the documentation and the logger SPEC                          |
| Later                        | Section 21                                                                                                                                                         |

Phases 1 to 4 are implemented. The listener's first version had routes, as the HTTP listener has (section 19); after review, queries, mutations and resolvers replaced them, and GraphiQL was added.

## 21. Open questions

- **Subscriptions**, over [graphql-ws](https://github.com/enisdenjo/graphql-ws) or server-sent events, and `@defer` and `@stream`, which deliver a response in parts, with what a client may follow of a run (RSP-004).
- **GET**, for queries, with what protection against requests that other pages send, as Apollo's `apollo-require-preflight`, and with persisted queries, which a CDN can cache.
- **Resolving a list's fields together**, as DataLoader does: a resolver that gets the parents of all of a list's items at once, such as every order's `customerId`, and runs one workflow for them, rather than one each.
- **Cost**: limits of a request's fields, aliases, or runs, beyond its depth and size.
- **What a field's request selects**, in its resolver's scope, so that a workflow fetches only what is asked for.
- **Handlers for every request**, which run once, before any field, and whose `vars` every field reads, such as a check of a token whose workflow would otherwise run for each field that refers to it. The HTTP and gRPC listeners have the same question.
- **CORS**, for pages of other origins, which the HTTP listener lacks too.
- **The schema from the script** (section 19), and serving it, as SDL.
- **GraphiQL without a CDN**: its files served by the listener, for a machine that can't reach esm.sh, or a page whose scripts a policy limits.
- **A kind of its own for resolvers**, rather than `route` (CORE-019).
- **Federation**, as an Apollo Federation subgraph, with `_service` and `_entities`.
- **The schema's own scalars**, checked with a schema of the script's, such as a `DateTime` as a `date-time` text.
- **Checking resolvers and documents when a script is validated**, which would need the DSL to read GraphQL.
- **Uploads**, as [GraphQL's multipart request](https://github.com/jaydenseric/graphql-multipart-request-spec) sends files.
- **`294`**, which the draft introduced lately: whether clients and proxies take it as `200`, as HTTP says of a status they don't know, or `200` should answer every response.
- **Health and readiness** (CONN-006, RT-006). The listener's debug points (CORE-011, DBG-011) are in [its SPEC](../../packages/components/listener-graphql/SPEC.md#3-debugging): a frame for each field a resolver resolves. The connector, as every connector, reports none of its own.

## 22. Accepting the proposal

Accepting it would add requirement sections to the SPECs of `@tessere/graphql` (`GQL-`), `@tessere/listener-graphql` (`LGQL-`) and `@tessere/connector-graphql` (`CGQL-`), from sections 4 to 17; and add `@tessere/graphql` to the package table of 1.4. The HTTP connector's SPEC already says what a connector built on it adds to a call, which `idempotent` joins. LSN-006 and CONN-007 would name the components among what the Standard Distribution includes. LSN-003 would match an event that asks for several things at once, as a GraphQL request does for its fields, to a route for each of them, each at most one, in the event's execution: a GraphQL listener's resolvers are its routes. DSL-092's scopes gain the GraphQL listener's, with `request`, `args`, `parent`, `session`, `workflow`, `agent` and `vars`; Appendix B gains GraphQL among the protocols that carry the trace, as HTTP does; and the logger SPEC gains the components' events. The open questions of section 21 become open questions of the specification.
