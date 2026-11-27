# Proposal: the OpenAPI listener

Status: draft, 2026-11-24. Phases 1 to 3 are implemented; the specification's requirements wait for the proposal to be accepted (section 16). Implementing it changed the first draft in these ways:

- The messages of problems are worded as those of the schema language: a parameter of type `boolean` must be `true or false`.
- The errors that stop the start are one error, which lists every problem, rather than one error each.
- The events' `problems` hold each problem with its `in`, `name`, `path`, `code` and `message`, as the problems of a workflow's parameters do, rather than the entries of `errors`.
- `@tessere/validator-jsonschema` stayed in the Standard Distribution at first. It was removed on 2026-11-27, with [the validators of the HTTP listener](http-validators.md).
- A body that can't be read, such as JSON that isn't valid, is answered with `{ "message": "Malformed request body" }`, rather than `{ "message": "Bad Request" }`, and always by the listener itself, which a `bad-request` responder doesn't replace.
- A response that doesn't match the document is an outcome of its own, `response.invalid`, rather than `request.failed` with the reason `response`, so that the log's message says why the request got a 500.

This proposal makes `@tessere/listener-openapi` work. Its type, `OpenApiListener`, serves the operations an OpenAPI document describes: each route of the script implements one operation, by its `operationId`, and every request is checked against the document before the route's handlers see it. Everything after that check is the HTTP listener's: sessions, handlers, responders, streaming and the responses the listener gives itself. The listener answers a request the document doesn't allow with errors that a script can turn into its organization's own error format.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 16 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [A listener for a document](#2-a-listener-for-a-document)
3. [Routes are operations](#3-routes-are-operations)
4. [What a request reads](#4-what-a-request-reads)
5. [Checking a request](#5-checking-a-request)
6. [Errors](#6-errors)
7. [Responses the listener gives itself](#7-responses-the-listener-gives-itself)
8. [Responses and the document](#8-responses-and-the-document)
9. [The listener](#9-the-listener)
10. [Using the HTTP listener](#10-using-the-http-listener)
11. [How it works](#11-how-it-works)
12. [Changes to existing packages](#12-changes-to-existing-packages)
13. [Alternatives considered](#13-alternatives-considered)
14. [Phases](#14-phases)
15. [Open questions](#15-open-questions)
16. [Accepting the proposal](#16-accepting-the-proposal)

## 1. Summary

Many organizations design an API first, as an OpenAPI document, and then build the service that implements it. With the HTTP listener, the document and the script are two descriptions of the same API, which nothing keeps in step: a route's method and path, which parameters it takes and of which types, and what a valid body looks like are written again, in handlers and workflows, or not checked at all.

The proposal adds:

- **`OpenApiListener`**, whose `Config` holds the document, read from a file of the project with `%yaml(...)%` or `%json(...)%`. OpenAPI 3.0 and 3.1 are supported.
- **Routes that are operations**: `Route(createOrder)` implements the operation whose `operationId` is `createOrder`. Its method and path are the document's, so they are not written again. A route for an operation the document doesn't have stops the service from starting. An operation without a route is a warning, and is answered with `501 Not Implemented`.
- **Requests checked against the document**, before any handler runs: the `Content-Type`, the parameters in the path, the query, the headers and the cookies, and the body. A request that passes reaches the handlers with its parameters converted to the types the document gives them, so `request.query.page` is `2`, not `"2"`.
- **Errors made to be mapped**: a request that fails is answered with a 400, with `errors`, one entry for each value that is wrong, which says where the value is and every problem it has. A `oneOf` is reported as the alternative the client meant, not as every alternative's problems. A script's `bad-request` responder turns the list into its own format, such as RFC 9457 Problem Details, with one `map`.
- **Every documented response answered**: when the service starts, the statuses each route's responders give are compared with those its operation documents. A responder that gives a status the document doesn't have stops the start; a documented response that nothing gives is a warning.
- **Responses checked against the document**: with `checkResponses`, which is on unless the script turns it off, as for production, each response a responder gives is checked against the operation's documented response, its status, headers and body, before it is sent. One that doesn't match is a fault of the script, and is answered with 500.
- **The HTTP listener, unchanged for scripts**: `Session`, `Handlers`, `Responders`, aliases, `store`, streaming, drain and events behave as they do in an `HttpListener`, because the OpenAPI listener runs one.

Core and the framework don't change. The HTTP listener gains a few small extensions for listeners built on it (section 10), which change nothing for its own scripts.

## 2. A listener for a document

The document is a file of the project, here `openapi.yaml` beside the script:

```yaml
openapi: 3.1.0
info: { title: Orders, version: 1.0.0 }
paths:
  /orders:
    post:
      operationId: createOrder
      parameters:
        - { name: dryRun, in: query, schema: { type: boolean, default: false } }
        - { name: x-request-id, in: header, required: true, schema: { type: string, format: uuid } }
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: '#/components/schemas/NewOrder' }
      responses:
        '201':
          description: The order, as it was created
          headers:
            Location: { required: true, schema: { type: string } }
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Order' }
        '400':
          description: The request is not valid
          content:
            application/problem+json:
              schema: { $ref: '#/components/schemas/Problem' }
        '401':
          description: No valid token
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Message' }
  /orders/{orderId}:
    get:
      operationId: orders.get
      parameters:
        - { name: orderId, in: path, required: true, schema: { type: integer, minimum: 1 } }
      responses:
        '200':
          description: The order
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Order' }
        '404':
          description: No such order
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Message' }
components:
  schemas:
    Order:
      type: object
      required: [id, status]
      properties:
        id: { type: integer }
        status: { type: string }
    Problem:
      type: object
      required: [type, title, status]
      properties:
        type: { type: string, format: uri }
        title: { type: string }
        status: { type: integer }
        errors: { type: array, items: { type: object } }
    Message:
      type: object
      required: [message]
      properties:
        message: { type: string }
    NewOrder:
      type: object
      required: [items, delivery]
      properties:
        items:
          type: array
          minItems: 1
          items:
            type: object
            required: [sku, quantity]
            properties:
              sku: { type: string }
              quantity: { type: integer, minimum: 1 }
        delivery:
          oneOf:
            - $ref: '#/components/schemas/Pickup'
            - $ref: '#/components/schemas/Courier'
          discriminator:
            propertyName: method
            mapping:
              pickup: '#/components/schemas/Pickup'
              courier: '#/components/schemas/Courier'
    Pickup:
      type: object
      required: [method, store]
      additionalProperties: false
      properties:
        method: { const: pickup }
        store: { type: string }
    Courier:
      type: object
      required: [method, address]
      additionalProperties: false
      properties:
        method: { const: courier }
        address: { type: string, minLength: 5 }
```

The script implements its operations:

```text
OpenApiListener(orders-api)
  description = "The orders API, as openapi.yaml describes it"

  Config
    port = 8081
    // Read when the service starts. tessere validate checks that the file
    // is there and is valid YAML.
    spec = %yaml("openapi.yaml")%
    // Checks each response against the document before it is sent: in
    // development and tests, not in production (section 8).
    checkResponses = {{ config.env != 'PROD' }}

  // As in an HttpListener. It reads the request as it came in, before the
  // listener checks it.
  Session
    correlationId = {{ request.headers['x-request-id'] }}

  Handlers
    Handler(check-token)
      Workflow(@validate-auth-header)
        params
          auth = {{ request.headers.authorization }}
      Responders
        Responder
          condition = {{ !workflow }}
          statusCode = 401
          body
            message = "Unauthorized"

  Responders
    // Answers a request the document doesn't allow, in the organization's
    // own format: here RFC 9457, Problem Details. errors is undefined for a
    // 400 that has another cause, such as parameters a workflow rejects.
    Responder(bad-request)
      headers
        content-type = "application/problem+json"
      body
        type = "https://example.com/problems/invalid-request"
        title = "The request is not valid"
        status = 400
        errors = {{ (errors ?? []).map(e => ({ in: e.in, name: e.name, pointer: e.pointer, detail: e.problems.map(p => p.message).join('; ') })) }}

  Routes
    // The id is the operation's operationId. Its method and path are the
    // document's: POST /orders.
    Route(createOrder)
      Handlers
        Handler(@check-token)
        Handler
          Workflow(@create-order)
            params
              items = {{ request.body.items }}
              delivery = {{ request.body.delivery }}
              // A boolean, false when the query leaves it out: the
              // document's default.
              dryRun = {{ request.query.dryRun }}
          Responders
            Responder
              statusCode = 201
              // The document requires it of a 201.
              headers
                location = {{ `/orders/${workflow.order.id}` }}
              body = {{ workflow.order }}

    // An operationId that can't be written as an id is given as operation.
    Route(get-order)
      operation = "orders.get"
      Handlers
        Handler
          Workflow(@order-details)
            params
              // Already an integer of at least 1: the listener checked it.
              id = {{ request.params.orderId }}
          Responders
            Responder
              condition = {{ workflow.found }}
              body = {{ workflow.order }}
            Responder
              statusCode = 404
              body
                message = "No such order"
```

Everything in the listener but `Config.spec`, `Config.checkResponses` and the routes' `operation` is written as in an `HttpListener`. Every status its responders give is one the document has, and every response the document has is given: the 400 by the listener-level `bad-request`, in the document's form, and the 401 by `check-token`, which is why `createOrder` documents it (section 8).

## 3. Routes are operations

- **A route's id is the operationId** of the operation it implements. Ids are written `[A-Za-z_][A-Za-z0-9_-]*` ([DSL SPEC, section 3](../../packages/components/dsl/SPEC.md#3-lexical-structure)), and operationIds are any string, so a route whose operationId can't be an id, such as `orders.get`, gives it as `operation`, and its id is then its own name. Either way, events name the route by its id and the operation by its operationId.
- **No method or path.** They are the document's. Writing them again would be a second description of the operation, which could disagree with the first.
- **Checked when the service starts.** The DSL can't run a component's code (DSL-020, CORE-017), and reads a `%yaml(...)%` file only to check that it parses, so `tessere validate` can't see which operations the document has. The listener checks when it is built, as [the Postgres connector checks its queries](postgres.md#6-checked-by-postgres), and `tessere run` stops with an error that names the listener, its place in the script, and the route:
  - A route whose operation isn't in the document is an error: `The OpenAPI document has no operation 'createOrdr'. Available: createOrder, orders.get`.
  - Two routes for the same operation are an error.
  - An operation without a route is a warning, the event `operation.unimplemented`, and is answered with 501 (section 7). An API is often built an operation at a time.
  - An operation without an `operationId` can't be implemented, and is a warning too.
- **Only operations.** Every route is an operation of the document, so the document is the whole API. A path such as `/health` that the document doesn't describe is answered with 404 (section 15).

## 4. What a request reads

`request` is the HTTP listener's (LHTTP-004), after the check, with two keys more:

| Key         | Contents                                                                                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `method`    | The method, in upper case                                                                                                                      |
| `path`      | The path as requested, without the query string                                                                                                |
| `params`    | The path parameters, by the document's names, of the types the document gives them                                                             |
| `query`     | The query parameters. Those the document declares are of their types, with their defaults; others are strings, or lists of strings if repeated |
| `headers`   | The headers, by lower-case name. Those the document declares are of their types, with their defaults                                           |
| `cookies`   | New: the cookies, by name, converted in the same way                                                                                           |
| `body`      | The parsed body, with the defaults of its schema                                                                                               |
| `operation` | New: the operationId                                                                                                                           |

The session mapping runs before the check (section 5), so it reads the request as it came in: strings, without defaults, and no `operation`.

## 5. Checking a request

After the session is mapped and `request.received` is emitted, and before the first handler, the listener checks the request against its operation:

1. **The `Content-Type`**, for a request with a body, against the media types of the operation's `requestBody`, ranges such as `application/*` included. One the operation doesn't take is answered with 415.
2. **A required body** that is missing.
3. **The parameters**, of the path item and the operation together, the operation's replacing the path item's of the same name and place. Each is decoded as its `style` and `explode` say: `simple`, `label` and `matrix` in a path; `form`, `spaceDelimited`, `pipeDelimited` and `deepObject` in a query; `simple` in a header; `form` in a cookie. A parameter given with `content` rather than `schema` is read as JSON when its media type is JSON. Each value is then converted to the type of its schema: `"2"` to `2` for an integer, `"true"` and `"false"` to booleans, and the items of a list, or the properties of an object, each to theirs. A value that can't be converted is a `type` problem. A required parameter that is missing is a `required` problem.
4. **The body**, against the schema of its media type. JSON is checked as its value; `text/plain` as a string.

A check finds every problem, in every place, before it answers, so that a client fixes its request once. A request with any problem is answered with 400, or 415 for its `Content-Type`, with the problems in `errors` (section 6), and its handlers don't run.

What the schemas say is what is checked, with these rules of OpenAPI:

- **Defaults** of the schemas are applied, to parameters and to the body, as the schema language applies them to a workflow's parameters.
- **Properties that a schema doesn't declare** are allowed, unless it says `additionalProperties: false`, as in JSON Schema. The listener doesn't make the document stricter than it is.
- **`readOnly` properties** are not required in a request, even when a schema lists them in `required`: they are what the service gives, not what a client sends. OpenAPI 3.0 says so; 3.1 leaves `readOnly` to JSON Schema, where it only annotates, and the listener reads both versions the same way.
- **`discriminator`** chooses the alternative of a `oneOf` or an `anyOf` that errors are reported for (section 6). It doesn't change what is valid.
- **Formats** are those of JSON Schema, such as `date-time`, `email` and `uuid`, and OpenAPI's `int32`, which limits an integer to 32 bits. Other formats, such as `int64`, `password` and `byte`, are not checked.
- **OpenAPI 3.0's schemas** are read as 3.0 defines them: `nullable`, and `exclusiveMinimum` and `exclusiveMaximum` as booleans.

## 6. Errors

The script's author needs errors that can be turned into the organization's format: one entry for each value that is wrong, saying where the value is, with every problem it has, in a form a program can read. That is not what a JSON Schema validator gives. For the body of this request:

```json
{ "items": [{ "sku": "A1", "quantity": 0 }], "delivery": { "method": "courier", "adress": "Main St 1" } }
```

Ajv 8.20 reports seven errors. Six are about `delivery`, and five of those at `/delivery` itself, because it reports a missing or an unknown property at the object that holds it. They describe both alternatives of the `oneOf`, though `method` says which one the client meant, and end with `must match exactly one schema in oneOf`:

```text
/items/0/quantity  minimum               must be >= 1
/delivery          required              must have required property 'store'
/delivery          additionalProperties  must NOT have additional properties
/delivery/method   const                 must be equal to constant
/delivery          required              must have required property 'address'
/delivery          additionalProperties  must NOT have additional properties
/delivery          oneOf                 must match exactly one schema in oneOf
```

The listener gives the request's `errors` as a list, one entry for each value:

| Key        | Contents                                                                                                                                  |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `in`       | Where the value is: `path`, `query`, `header`, `cookie` or `body`                                                                         |
| `name`     | The parameter, as the document names it, such as `x-request-id`. Absent for the body                                                      |
| `path`     | Where the value is inside the parameter or the body, written as the schema language writes paths (SCH-030): `items[0].quantity`, or empty |
| `pointer`  | The same, as a JSON Pointer (RFC 6901), with the parameter's name first: `/items/0/quantity`, `/dryRun`                                   |
| `problems` | Every problem of the value, each with a `code` and a `message`, and details such as `limit`, `allowed` or `expected`                      |

For the request of section 2, sent as `POST /orders?dryRun=maybe` without an `x-request-id` header, with the body above:

```json
[
  {
    "in": "query",
    "name": "dryRun",
    "path": "",
    "pointer": "/dryRun",
    "problems": [{ "code": "type", "message": "dryRun must be true or false", "expected": "boolean" }]
  },
  {
    "in": "header",
    "name": "x-request-id",
    "path": "",
    "pointer": "/x-request-id",
    "problems": [{ "code": "required", "message": "x-request-id is required" }]
  },
  {
    "in": "body",
    "path": "items[0].quantity",
    "pointer": "/items/0/quantity",
    "problems": [{ "code": "minimum", "message": "items[0].quantity must be at least 1", "limit": 1 }]
  },
  {
    "in": "body",
    "path": "delivery.address",
    "pointer": "/delivery/address",
    "problems": [{ "code": "required", "message": "delivery.address is required" }]
  },
  {
    "in": "body",
    "path": "delivery.adress",
    "pointer": "/delivery/adress",
    "problems": [{ "code": "unknown", "message": "delivery.adress is not a property. Available: method, address" }]
  }
]
```

The rules that give it:

- **One list, each entry with its place.** The places are not separate lists. The formats organizations map to, RFC 9457's `errors`, Google's `fieldViolations` (AIP-193), JSON:API's `errors` with their `source`, and Microsoft's `details`, are each one list of targets, so one `errors.map(...)` maps ours, and `errors.filter(e => e.in === 'body')` gives one place's. `name` and `pointer` give JSON:API's `parameter`, `header` and `pointer`; `path` gives a field path to show people.
- **One entry for each value, with all of its problems.** A string that is too short and doesn't match its pattern is one entry with two problems.
- **In the order of the request**: the path, the query, the headers, the cookies, then the body. Inside a value, as the schema language orders them (SCH-030): the properties in the order of the schema, the items in order, and then the properties the schema doesn't declare.
- **A missing or an unknown property is the property's own entry**, at its own path, with the codes `required` and `unknown`, rather than a problem of the object that holds it.
- **Codes are the schema language's** where they mean the same (SCH-030): `required`, `unknown`, `type`, `enum`, `format`, `pattern`, `minLength`, `maxLength`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minItems`, `maxItems` and `uniqueItems`. Those of JSON Schema that the schema language doesn't have keep their keyword's name: `const`, `multipleOf`, `minProperties`, `maxProperties`, `dependentRequired`, `contains`, `not`, `oneOf` and `anyOf`. The listener adds `contentType`.
- **Messages never show the value**, as the schema language's don't (SCH-030), and are worded as theirs are. A message can show what the document allows, such as the values of an `enum`.
- **A `oneOf` or an `anyOf` is reported as the alternative the client meant**:
  1. With a `discriminator`, the alternative it names, through its `mapping` or by the name of the schema. A discriminating property that is missing is `required`; a value it doesn't name is `enum`, with `allowed`.
  2. Otherwise, among the alternatives whose `type` fits the value, the one whose problems are deepest inside it, and then the one with the fewest problems.
  3. When no alternative stands out, one problem of the value itself, with the code `oneOf` or `anyOf` and `alternatives`, their number. A `oneOf` that more than one alternative matches is a `oneOf` problem too, with `matches`.

  The problems an `allOf` finds are reported as one schema's would be, and an `if` reports only what its `then` or its `else` finds.

- **The `Content-Type`** that the operation doesn't take is reported in the same form: `{ "in": "header", "name": "content-type", "path": "", "pointer": "/content-type", "problems": [{ "code": "contentType", "message": "content-type must be one of application/json", "allowed": ["application/json"] }] }`.

`errors` is a value of the execution, which the listener-level responders read. It is undefined for a response that has another cause, such as a workflow that rejects its parameters, whose problems have another form (section 15).

## 7. Responses the listener gives itself

The OpenAPI listener gives the HTTP listener's responses (LHTTP-006), which a listener-level responder with the response's id replaces (LHTTP-015), and these:

| Status | Id                       | When                                                                           | Body without a responder                                   |
| ------ | ------------------------ | ------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| 400    | `bad-request`            | The request doesn't match its operation (section 5)                            | `{ "message": "Bad Request", "errors": [...] }`            |
| 400    | None: not replaced       | The body can't be read, such as JSON that isn't valid, before the check        | `{ "message": "Malformed request body" }`                  |
| 415    | `unsupported-media-type` | The operation doesn't take the request's `Content-Type`                        | `{ "message": "Unsupported Media Type", "errors": [...] }` |
| 501    | `not-implemented`        | The document has the operation, and the script has no route for it (section 3) | `{ "message": "Not Implemented" }`                         |

- **The errors are in the body** of the 400 and the 415 when the script gives no responder of its own. They are about the client's own request, against a document the client has, and their messages show no values. This follows the decision of the [schemas proposal](schemas.md) that the HTTP listener's 400 will present the errors of the rules that don't hold, and is the exception LHTTP-006 then needs.
- **A request that matches no operation** is answered with 404, or 405 when the document has its path with another method, as by the HTTP listener (LHTTP-014).
- **The listener never sends 401, 403 or 406 itself.** It doesn't enforce the document's `security`, which handlers do, as in an `HttpListener`, nor check `Accept` against the media types of the responses (section 15). Responders with these ids are reusable, as in an `HttpListener`.

## 8. Responses and the document

The document says what a client gets back, as well as what it may send: each operation's `responses`, by status, each with its headers, and the media types and schemas of its body. The listener holds the script to them in two ways: by the statuses its responders give, when the service starts, and, unless the script turns it off, by each response, when it is sent.

### Checked when the service starts

A responder's `statusCode` is a literal, never an expression, and a responder without one gives 200, or the status of the response it replaces (LHTTP-008, LHTTP-015). So the statuses a route can give are known when the service starts: those of the responders of its handlers, including the handlers and responders it refers to by an alias, which are the same instances (DSL-106, DSL-108). The 401 of the `check-token` handler of section 2 counts for every route that uses it.

`checkOperations` compares them with the keys of the operation's `responses`: statuses, such as `201`; ranges, such as `4XX`; and `default`, which stands for every other status.

- **The script may do less than the document, never more.** A responder that gives a status the operation doesn't document, exactly, by a range or by `default`, stops the service from starting, as a route for an operation the document doesn't have does (section 3). A responder for a 409 in the route of section 2, for an order that exists already, would give: `Cannot build OpenApiListener 'orders-api' at index.tess:1:1: The route 'createOrder' gives 409, which its operation doesn't document. It documents: 201, 400, 401`. The error says which responder, by its id, or by its place among its handler's responders.
  - A listener-level responder that replaces a response of the listener's own, such as `bad-request`, doesn't count, since that status is the listener's to give, not the script's. Nor do the listener's own responses: a 400 or a 500 can happen to any operation.
- **A documented response that nothing gives is a warning**, `response.unanswered`, as an operation without a route is. An API is often built a part at a time, and a documented response can come from elsewhere, such as a 429 or a 503 from a gateway.
  - A response the listener gives itself counts as given: 400 and 500 for every operation, and 415 for one that takes a body. When the document gives that response a body, though, the listener's own body, such as `{ message, errors }` for a 400, isn't that body, so it is reported anyway, with the id of the listener-level responder that would give it, such as `bad-request`.
  - `default` needs no responder.

A responder isn't bound to a documented response by an id: OpenAPI knows a response by its status, and the status is what a responder gives. The check runs once, when the service starts, so it is made whatever `checkResponses` says.

### Checked when sent

With `Config.checkResponses`, which is `true` unless the script says otherwise, the listener checks each response against the document before it sends it:

- **Which responses**: those of a handler's responders, and those of a listener-level responder that replaces a response of the listener's, when the operation documents that status. The listener's own bodies aren't checked, nor a response sent as a stream of events.
- **The status** must be documented, exactly, by a range or by `default`. For a handler's responders, the start has already made sure of it.
- **The headers** that the documented response lists in `headers` must be there if they are `required`, and each must match its schema, read in the `simple` style, as a header parameter is. Other headers are allowed. A `Content-Type` in `headers` is ignored, as OpenAPI says.
- **The body.** A documented response without `content` must have none. One with `content` must be of one of its media types: the responder's `content-type` header, or else what the listener sends, JSON for an object, a list, a number, a boolean or `null`, and text for a string (LHTTP-008). It must then match that media type's schema. `writeOnly` properties aren't required in a response, as `readOnly` ones aren't in a request.

A response that doesn't match is a fault of the script, as a workflow's result that doesn't match its `Result` is (WF-008). It isn't sent: the request is answered with the listener's 500, which an `internal-server-error` responder can replace, and ends as `response.invalid`, an outcome of its own, "The response doesn't match the document", with the responder, the status it gave, and the problems, in the form of `errors` (section 6), with `in` one of `status`, `header` and `body`. The 500 that replaces it isn't checked, so a check can't fail twice.

The check is for development and tests, where it finds a response that strays from the document the first time one does. In production it should never fail, so it only costs time, and the script turns it off there, as section 2 does with `checkResponses = {{ config.env != 'PROD' }}`, which is evaluated when the service starts. Turned off, the listener compiles no validators for responses, and runs none. A request, on the other hand, is always checked: it comes from outside, where nothing makes sure that it is right. [OQ-24](../../SPEC.md#oq-24-checking-results-in-production) asks the same question of a workflow's result, and whether its parameters should stay checked regardless, since they come from outside. When OQ-24 is settled, such as with a switch of the distribution or of the operator, `checkResponses` follows it.

## 9. The listener

| Entry                   | Default   | Meaning                                                                                                                |
| ----------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------- |
| `Config.port`           | required  | The port to listen on                                                                                                  |
| `Config.host`           | `0.0.0.0` | The address to listen on                                                                                               |
| `Config.drainTimeout`   | `10000`   | Milliseconds to let requests in flight finish when the service stops                                                   |
| `Config.keepAlive`      | `15000`   | Milliseconds without an event after which a stream sends a comment                                                     |
| `Config.spec`           | required  | The OpenAPI document, as data: `%yaml(...)%` or `%json(...)%`                                                          |
| `Config.basePath`       | none      | A prefix for the document's paths, such as `/v1`. The document's `servers` are not read                                |
| `Config.checkResponses` | `true`    | Whether each response is checked against the document before it is sent (section 8), evaluated when the service starts |
| `Session`               |           | The session mapping, as in an `HttpListener`                                                                           |
| `Handlers`              |           | Reusable handlers, as in an `HttpListener`                                                                             |
| `Responders`            |           | Responders that replace a built-in response or are reusable; they can read `errors`                                    |
| `Routes`                |           | Required, at least one                                                                                                 |
| A route's `operation`   | Its id    | The operationId of the operation it implements                                                                         |
| A route's `Handlers`    |           | Required, as in an `HttpListener`                                                                                      |

- **The document** is checked when the service starts: it must be valid OpenAPI 3.0 or 3.1, and hold every schema it uses. A `$ref` to another file is an error, which says that the document must be bundled into one file first, as `redocly bundle` does. Swagger 2.0 must be converted to OpenAPI 3.
- **What isn't served yet**, with a warning when the service starts, `operation.unsupported`: operations whose method is `HEAD`, `OPTIONS` or `TRACE`, and media types of request bodies other than JSON (`application/json` and `*/*+json`) and `text/plain`. A request with such a body is answered with 415.
- **When the service starts**, the listener checks the document, its routes against its operations (section 3), and the statuses its responders give against those the operations document (section 8). Every refusal is in the one error that stops the start, so that one start lists them all. Then starting and stopping are the HTTP listener's (LHTTP-001, LHTTP-009).
- **Events** are the HTTP listener's, by the same names (its manifest's), with `operation` beside `route` wherever a route is named, and these:

| Event                     | Level | When                                                                                      | Data                                                                                      |
| ------------------------- | ----- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `operations.checked`      | info  | The document was read and every route matched an operation, when the service starts       | `operations`, `routes`, `unimplemented`                                                   |
| `operation.unimplemented` | warn  | The document has an operation that no route implements, or that has no `operationId`      | `operation` or `method` and `path`                                                        |
| `operation.unsupported`   | warn  | An operation's method, or a media type of its request body, isn't served yet              | `operation`, `method`, `path`, `mediaTypes`                                               |
| `response.unanswered`     | warn  | The operation documents a response that no responder of its route gives (section 8)       | `route`, `operation`, `status`; `builtIn`, for one only the listener's own response gives |
| `request.rejected`        | info  | As in the HTTP listener, and with the reason `validation` for a request the check refuses | Each problem, with its `in`, `name`, `path`, `code` and `message`                         |
| `request.unmatched`       | info  | As in the HTTP listener, and for an operation without a route, with `operation` and 501   | As in the HTTP listener, and `operation` for a 501                                        |
| `response.invalid`        | error | A response the check refuses: the request was answered with 500 instead                   | `route`, `operation`, `responder`, the status the responder gave, and its problems        |

## 10. Using the HTTP listener

The question the draft in the extended example asked is whether the OpenAPI listener inherits from the HTTP listener, or uses it. It uses it: an `OpenApiListener` builds an `HttpListener`, gives it a route for each operation, and starts and stops it.

- **One pipeline.** What happens to a request after the check, sessions, handlers, aliases, `store` and `vars`, responders, streaming, the built-in responses, the events and the drain, is the HTTP listener's code, with its tests. The two listeners can't drift apart, and what the HTTP listener gains, such as the conditions of reused responders ([OQ-25](../../SPEC.md#oq-25-conditions-of-reused-responders)), the OpenAPI listener gains too.
- **Not a subclass.** A subclass would need what the HTTP listener keeps private, how it runs a handler and gives a built-in response, to become a protected interface, which every change to the HTTP listener would then have to keep. And its routes are of another kind, without a method or a path, which the base class's `setRoutes` would not take.

The HTTP listener gains four extensions, which listeners built on it use. They are given in code only, its manifest doesn't change, and they are tested in `@tessere/listener-http`:

- **A route's check.** A `Route` can be given a check, which runs after `request.received` and before the handlers. It gives the request to go on with, which the listener sets as `request`, or a refusal: a status with `errors`, answered with that built-in response and reported as `request.rejected` with the reason `validation`; or 501, reported as `request.unmatched`. A listener whose routes have checks takes a body of any media type, so that the check, rather than the HTTP server, answers one that the operation doesn't take. A check can also check a response, after a responder gives it and before it is sent, for the responses of section 8; one it refuses is answered with the 500, and the request ends as `response.invalid`.
- **More built-in responses**, such as `not-implemented`, and the errors in the body of the 400 and the 415 (section 7).
- **`errors`**, a value of the execution while a refused request is answered.
- **`getStatusCode()`** on `HttpResponder`, so that the statuses a route can give can be read when the service starts.

For scripts, the two listeners are types of their own. A manifest can't refer to the types of another (CORE-029, CORE-031), so the OpenAPI listener's manifest declares its `Handler`, `Workflow`, `Agent`, `Stream`, `Event` and `Responder` as copies of the HTTP listener's, as the MCP listener's does for its `Event`, and its package exports the HTTP listener's classes for them. A test of the OpenAPI listener compares the copies with the HTTP listener's manifest, so that a change to one that misses the other fails.

## 11. How it works

```text
OpenApiListener ──builds──> HttpListener (Fastify) ──request──> OpenApiCheck ──> the route's handlers ──workflowResolver──> Workflow or Agent
       │                                                             │
   Document, Operations                                      Parameters, Errors
```

- **`Document`** reads the document from `Config.spec`. It checks it with [`@seriousme/openapi-schema-validator`](https://github.com/seriousme/openapi-schema-validator), MIT, which validates OpenAPI 3.0 and 3.1 against their official schemas, and refuses a `$ref` to another file. It turns 3.0's schemas into JSON Schema 2020-12, which 3.1's are: `nullable` into a type that allows `null`, boolean `exclusiveMinimum` and `exclusiveMaximum` into numbers.
- **`Operations`** lists each operation with its method, its path, its parameters, those of its path item merged in, and its request body. Fastify's router ends a parameter's name at `-` and `.`, which OpenAPI allows in it, as `{order-id}`, so the routes it registers name their parameters `p0`, `p1`, …, and the check gives them back their names.
- **`OpenApiListener`** is built with the HTTP listener's arguments and `Config.spec`. A call of its manifest, `checkOperations`, which the framework awaits while the service starts, as it does Postgres's `checkQueries`, reads the document, matches the routes to operations, compares the statuses their responders give with those the operations document, and compiles their checks. It then builds its `HttpListener` with a route for each operation, the one the script gives, or one without handlers that answers 501.
- **`OpenApiCheck`** is a route's check. It decodes and converts the parameters (`Parameters`), and checks them and the body with [Ajv](https://ajv.js.org), MIT, already in the repository through `@tessere/manifest` and Fastify: one validator for each place, compiled when the service starts, with `allErrors` and `useDefaults`, and with `discriminator`, `example` and `xml` as keywords that check nothing, with the formats of [`ajv-formats`](https://github.com/ajv-validator/ajv-formats) and `int32`. With `checkResponses`, it also has a validator for the headers and the body of each documented response, compiled when the service starts, and only then.
- **`Errors`** turns Ajv's errors into `errors`, only for a request that fails. A `oneOf` or an `anyOf` that failed is checked again, alternative by alternative, with validators compiled for each, so that which problems belong to which alternative is known rather than guessed from Ajv's paths; then the rules of section 6 choose. It is tested against a corpus of documents and requests, each with the `errors` it must give.
- **`@tessere/validator-jsonschema`** isn't needed: checking a request against OpenAPI is more than checking a body against a schema. It can be dropped before the first release, as the [schemas proposal](schemas.md) decided it would be if the OpenAPI listener didn't need it.

Libraries considered for the errors, and not taken: [`@hyperjump/json-schema-errors`](https://github.com/hyperjump-io/json-schema-errors) gives a flat list of messages, one for each problem, and needs Hyperjump's own JSON Schema validator beside Ajv; `better-ajv-errors` formats errors for a terminal. Neither gives one entry for each value, nor reads a `discriminator`'s `mapping`, which Ajv's own `discriminator` option doesn't support.

## 12. Changes to existing packages

| Package                         | Change                                                                                                                                                    | Files                                                                                                |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `@tessere/listener-http`        | A route's check, of requests and responses; more built-in responses; the errors in the body of a 400 and a 415; `errors`; `HttpResponder.getStatusCode()` | `src/HttpListener.ts`, `src/Route.ts`, `src/Http.ts`, `src/HttpResponder.ts`, `SPEC.md`              |
| `@tessere/listener-openapi`     | Implemented, depending on `@tessere/listener-http`, `ajv`, `ajv-formats` and `@seriousme/openapi-schema-validator`                                        | `packages/components/listener-openapi`                                                               |
| `@tessere/validator-jsonschema` | Dropped, with [the validators of the HTTP listener](http-validators.md)                                                                                   | `packages/components/validator-jsonschema`                                                           |
| `@tessere/runtime`              | The Standard Distribution includes the OpenAPI listener                                                                                                   | `services.yaml`, `package.json`, `tsconfig.json`                                                     |
| Examples                        | `hello-openapi`, the smallest service with a document; the extended example uses every feature                                                            | `examples/hello-openapi`, `examples/extended`                                                        |
| Documentation                   | The Reference, the User Guide, the Internals and the logger SPEC's events                                                                                 | `docs/reference.md`, `docs/user-guide.md`, `docs/internals.md`, `packages/components/logger/SPEC.md` |

## 13. Alternatives considered

- **`Route(@createOrder)`, a reference to the operation**, as the draft wrote it. A block written `Type(@id)` refers to a definition of the script: it is the call of a workflow, or an alias of a handler or a responder (DSL-105 to DSL-107). An operation is in a data file, which the DSL doesn't read, so the DSL would refuse it, as an alias with a body that refers to nothing. Making references reach into data needs the DSL to know where operations are in a document, which it mustn't (DSL-020). A plain id says the same, and the listener checks it.
- **`method` and `path` on the route, beside its operation.** They would say again what the document says, and could disagree with it.
- **OpenAPI as a mode of the `HttpListener`**, with `Config.spec` and an `operation` on its routes. One type fewer, and routes of both kinds in one listener. But the HTTP listener's routes would need a method and a path, or an operation, depending on another part of the listener, which its manifest can't say; and what `request` holds, checked and converted or not, would depend on the route.
- **Fastify's own validation**, with each route's `schema`. Fastify checks a request with Ajv before the route's handler runs, so a request that fails reaches the listener as an error of the HTTP server, as a body that isn't valid JSON does, without its route; and its errors are Ajv's, as in section 6.
- **An OpenAPI framework**, such as `openapi-backend` or `fastify-openapi-glue`. Each routes and checks requests its own way, which would be a second pipeline beside the HTTP listener's, and none gives errors of the form of section 6.
- **Separate lists of errors for the headers and the body.** Every format they are mapped to is one list, so a script would join them again.
- **A responder bound to a documented response by an id**, such as `Responder(created)` with `response = "201"`. OpenAPI knows a response by its status, which a responder already gives, so the id would say it twice.
- **A documented response that nothing gives as an error.** Many documents list responses that the service doesn't give itself, such as a 429 or a 503 from a gateway, and an API is often built a part at a time. The reverse, a status the document doesn't have, is an error, since then the script contradicts the document.
- **Sending a response that doesn't match, with a warning**, rather than answering 500. Clients would go on working, such as in a staging environment, but a response that strays from the document would be easy to miss, and a workflow's result that doesn't match its `Result` fails already (WF-008). A mode that warns is an open question (section 15).
- **Always checking responses.** It would never fail in production, where it costs time for every response, more for large lists.
- **At most one problem for each value**, as the schema language reports (SCH-030). A client would find the second problem of a value only after fixing the first. The schema language has no combinators (SCH-003), which is what lets it give one problem; JSON Schema has them, so a value can fail several of its keywords at once.

## 14. Phases

| Phase                        | Contents                                                                                                                                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The HTTP listener         | A route's check, of requests and responses, more built-in responses, the errors in the body, `errors`, `getStatusCode()`, with their tests                                                                  |
| 2. The component             | `OpenApiListener`, its checks of the document, the parameters and the body, `errors`, the responses of section 7, the statuses and the responses of section 8, its events, and the test of its copied types |
| 3. Distribution and examples | The Standard Distribution includes the listener; `examples/hello-openapi`; the extended example, with an `openapi.yaml`; the Reference, the User Guide and the logger SPEC                                  |
| Later                        | Section 15                                                                                                                                                                                                  |

## 15. Open questions

- **Checking operations when the script is validated.** `tessere validate` can't say that a route's operation isn't in the document, since the DSL doesn't read data files' contents, nor run components' code (CORE-017). An option of `x-tessere` that says where in an attribute's data a block's ids must be found would let it, without the DSL knowing OpenAPI, if the DSL kept the data it reads.
- **Routes outside the document**, such as `/health` or `/metrics`. Today they need an `HttpListener` on another port, or the document has to describe them.
- **The same errors for parameters a workflow rejects.** A `WorkflowParamsError` holds the schema language's problems, or the errors of rules, in another form, so `errors` is undefined for it. The HTTP listener's 400 is to present them once error handling is designed ([OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors)); the form of section 6 could be that design's.
- **Documents in several files.** It needs a value that is a file of the project rather than its data, so that its `$ref`s are read relative to it, both by `tessere validate` and when the service starts, and by `tessere bundle` (DSL-125).
- **Bodies of other media types**: `application/x-www-form-urlencoded`, `multipart/form-data` and files.
- **A mode of `checkResponses` that warns**, sending a response that doesn't match with a warning rather than a 500, such as for a staging environment that other teams use.
- **Following OQ-24.** When a distribution or an operator can turn off the checks of what a script produces ([OQ-24](../../SPEC.md#oq-24-checking-results-in-production)), whether `checkResponses` takes its default from there.
- **Checking bodies when the service starts.** A responder's `body` is an expression, often of a workflow's result, such as `{{ workflow.order }}`. Comparing the workflow's `Result` with the documented schema would find many mismatches before any request, but the DSL would have to read the document, which it can't (CORE-017).
- **`security`**: whether the listener should refuse a request that lacks the credentials the document requires, with 401, before handlers check them.
- **`Accept`**: whether the listener should answer 406 when the client accepts none of the media types of the operation's responses.
- **Serving the document**, such as at `/openapi.json`, for clients and tools.
- **`servers`**: whether `basePath` should come from the document's servers.

## 16. Accepting the proposal

If the proposal is accepted:

- A new section of requirements, `LOAPI-`, is added to the [listener-openapi SPEC](../../packages/components/listener-openapi/SPEC.md): the document and what is refused in it, routes and operations, the check and its order, the conversion of parameters, `errors` and its rules, the responses of section 7, the statuses and the responses of section 8, starting, and the events. They get their ids then, since ids are never reused.
- The [listener-http SPEC](../../packages/components/listener-http/SPEC.md) adds a route's check, of requests and responses, more built-in responses and `errors`, and LHTTP-006 allows the errors of a refused request in the body.
- LSN-006 names `OpenApiListener` among the Standard Distribution's listeners.
- OQ-24 notes that the OpenAPI listener's `checkResponses` is the same question, for responses, and follows its answer.
- The [logger SPEC](../../packages/components/logger/SPEC.md)'s table of events adds the listener's, and DSL-092's table of what expressions read adds `errors`, `request.cookies` and `request.operation`.
- The open questions of section 15 become open questions of the specification.
