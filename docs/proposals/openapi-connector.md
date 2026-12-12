# Proposal: the OpenAPI connector

Status: accepted and implemented, 2026-12-12. The specification now holds its requirements: COAPI-001 to COAPI-011 in the [connector-openapi SPEC](../../packages/components/connector-openapi/SPEC.md), and CONN-007, amended, in [section 3.3 of SPEC.md](../../SPEC.md#33-connectors). What `@tessere/openapi` gives the connector is in the [openapi SPEC](../../packages/components/openapi/SPEC.md). Where the implementation differs from this text, the specification is authoritative.

Of the open questions of section 12, nine are now [OQ-93](../../SPEC.md#oq-93-checking-the-requests-a-mock-answers) to [OQ-101](../../SPEC.md#oq-101-large-openapi-documents). Three were open questions of the specification already, which now name this connector: checking an operation's name before its step runs is [OQ-39](../../SPEC.md#oq-39-checking-a-steps-request-when-the-service-starts), the outcomes for a refused request [OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors), and operations as tools for agents [OQ-37](../../SPEC.md#oq-37-queries-as-tools-for-agents). How the HTTP connector reads responses, and what it gives a connector built on it, are for its own specification to settle ([issue #350](https://github.com/TessereHQ/tessere/issues/350)). One is decided: the listener's `operation` and the connector's `operationId` keep their names, since each component's names are its own.

This proposal adds a client for APIs that publish an OpenAPI document. A new component, `@tessere/connector-openapi`, calls the operations of such a document for workflows, through a `ConnectorStep`: a step names an operation and gives its parameters and its body, and the connector checks the request against the document before it sends anything. It is the counterpart of `@tessere/listener-openapi`, which serves the operations of a document and checks the requests it receives.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Section 13 says what accepting it changed in the specification.

## Contents

1. [Summary](#1-summary)
2. [Calling an operation](#2-calling-an-operation)
3. [The request](#3-the-request)
4. [What is checked](#4-what-is-checked)
5. [A request that doesn't match](#5-a-request-that-doesnt-match)
6. [The connector](#6-the-connector)
7. [Using the HTTP connector](#7-using-the-http-connector)
8. [How it works](#8-how-it-works)
9. [Changes to existing packages](#9-changes-to-existing-packages)
10. [Alternatives considered](#10-alternatives-considered)
11. [Phases](#11-phases)
12. [Open questions](#12-open-questions)
13. [Accepting the proposal](#13-accepting-the-proposal)

## 1. Summary

Most HTTP APIs a service calls have a contract, written as an OpenAPI document. With an `HttpConnector`, a script doesn't use it: each step writes a method, a path and a body by hand, and nothing compares them with the contract. A parameter that is missing, a body with a misspelt property, or a number where the API wants text is found when the other system answers 400, in a running service, and the answer says as much or as little as that system chooses to.

The proposal adds:

- **`OpenApiConnector`**, whose `Config` holds the document of the API it calls, read from a file of the project with `%yaml(...)%` or `%json(...)%`, beside the settings of an `HttpConnector`. OpenAPI 3.0 and 3.1 are supported.
- **Steps that name an operation**, by its `operationId`, or by its method and path for an operation without one, and give its parameters and its body as values.
- **Requests written by the document**: each parameter goes into the path, the query, a header or a cookie the way its `style` and `explode` say. A script gives a list as a list, and never builds a query string.
- **Requests checked before they are sent**: the parameters and the body, against the document's schemas. A request that doesn't match isn't sent, and its step fails with every problem, each in a sentence that shows no value.
- **A shared package, `@tessere/openapi`**, which holds what the listener and the connector both need of a document. The listener's code moved there, so the two read a document, and report what is wrong with a request, in one way.

Core, the runtime and the DSL don't change. The HTTP connector gains a small extension for connectors built on it (section 7), which changes nothing for its own scripts.

## 2. Calling an operation

The document is a file of the project: a copy of the one the other system publishes, here `warehouse.yaml`. The connector is declared once, with the document and where the API is:

```text
OpenApiConnector(warehouse)
  Config
    spec = %yaml("warehouse.yaml")%
    baseUrl = {{ config.warehouse_url }}
    headers
      Authorization = "Bearer {{ config.warehouse_token }}"
```

A `ConnectorStep` names an operation by the `operationId` the document gives it, and gives the request:

```text
ConnectorStep(stock)
  connector = @warehouse
  options
    operationId = "getStock"
    params
      item = {{ params.item }}
    query
      warehouses = ["north", "south"]
```

For the document's `GET /stock/{item}`, whose `warehouses` is a list in the query, the connector sends `GET /stock/green%20tea?warehouses=north&warehouses=south`.

An operation without an `operationId` is named by its method and its path, as the document writes it:

```text
ConnectorStep(reservation)
  connector = @warehouse
  options
    method = "POST"
    path = "/stock/{item}/reservations"
    params
      item = {{ params.item }}
    body
      quantity = {{ params.quantity }}
```

The step stores the response, as an `HttpConnector`'s step does: its `status`, `statusText`, `headers` and `data`. A response with an error status is an answer, and doesn't fail the step.

## 3. The request

A step gives its connector's request in `options`, and only there (CONN-008), so everything about a call is in one place: which operation it is, and what is sent to it.

| Field         | What it holds                                                           | Expression |
| ------------- | ----------------------------------------------------------------------- | ---------- |
| `operationId` | The operationId of the operation, as the document gives it              | No         |
| `method`      | The method of an operation that is named by its `path`                  | No         |
| `path`        | The path as the document writes it, with the names of its parameters    | No         |
| `params`      | The path parameters, by name                                            | Per step   |
| `query`       | The query parameters, by name                                           | Per step   |
| `headers`     | Header names and values, which replace the connector's of the same name | Per step   |
| `cookies`     | The cookie parameters, by name, sent in one `Cookie` header             | Per step   |
| `body`        | Any value, sent as the media type the operation documents               | Per step   |

- **One way to name an operation.** A request gives `operationId`, or `method` and `path`, not both: the manifest declares `exactlyOne: [operationId, path]`, which `tessere validate` checks. That `method` goes with `path` can't be declared (CORE-029), so the connector checks it when the step runs.
- **Fixed in the script.** `operationId`, `method` and `path` are not expressions, as the SQL of a Postgres connector isn't: data can't choose which operation a step calls, and what a step calls can be read from the script.
- **The path is the document's.** It is written `/stock/{item}`, not `/stock/tea`: the values of its parameters are in `params`. A path written with its values isn't found, and the error says how the document writes it.
- **The names an `OpenApiListener` handler reads.** `params`, `query`, `headers`, `cookies` and `body` are what a handler of an OpenAPI listener reads of a request, so the two sides of a call are written alike.
- **Values, not text.** Every value is first turned into the JSON it would be sent as, so that what is checked is what is sent: a date is its text, and a property that is undefined isn't there.

## 4. What is checked

Before a call, the connector writes the request as the document says, and checks it as a server that follows the document would read it:

- **Parameters.** Each parameter the operation declares, and each its path item declares, is written by its `style` and `explode`: `simple`, `label` and `matrix` in a path, `form`, `spaceDelimited`, `pipeDelimited` and `deepObject` in a query, `simple` in a header, and `form` in a cookie; a parameter with `content` as JSON. The text is then read back with the code the OpenAPI listener reads a request with, converted to the types of its schema, and checked against it. So the connector accepts what the server would: `"2"` for an integer, which is `2` on the wire either way. A value must have the shape its schema gives it, a list, an object or a single value; and a value its style can't carry, such as an item with a comma in a list that is separated by commas, is a problem rather than a request the server reads otherwise.
- **Required parameters** that are missing are problems. A header parameter may come from the connector's `headers`.
- **Names the operation doesn't declare.** A name in `params`, `query` or `cookies` that the operation doesn't declare is a problem: it is most often a typo, and the server would ignore it silently. The names of the document's API keys in the query or a cookie, its security schemes of type `apiKey`, are the exception, since the connector doesn't apply `security` (section 12). A header the operation doesn't declare is sent as it is: every call has headers no document lists.
- **Path values.** A value is percent-encoded as a whole, so it can't add a segment. One that is empty, `.` or `..` is a problem: a URL resolves those as steps in the path, also when they are percent-encoded, so `/stock/..` would call another operation.
- **The body.** A body the operation requires must be there, and an operation that documents none takes none. Its media type is the `content-type` the step or the connector gives; without one, the operation's first JSON media type, or else the first the connector can send. The body is checked against that media type's schema. A property the schema marks `readOnly` isn't required of a request.
- **Not the defaults.** A server applies the defaults of its schemas to what it reads; a client mustn't add them to what it sends. The request is sent as the script wrote it.

When each check happens:

| When                            | What                                                                                                 |
| ------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `tessere validate`              | The fields of `options`, that the operation is named one way, and that its names are not expressions |
| The service starts              | The document: OpenAPI 3.0 or 3.1, valid, in one file, with operationIds that each name one operation |
| A step first calls an operation | That the document has the operation, and that its schemas compile                                    |
| Every call                      | The request                                                                                          |

An operation is checked when it is first called, rather than when the service starts, because a connector never sees its steps: it is given a request when a step runs. This is the cost of naming the operation in the step (section 10), and section 12 says how it could be lifted.

## 5. A request that doesn't match

A request with a problem is not sent, and not tried again. The connector emits `call.rejected`, and the step fails with an `OpenApiConnectorError`, whose code is `OPENAPI_INVALID_REQUEST`, whose message says every problem, and whose `errors` hold them in the form the OpenAPI listener gives a client:

```json
{
  "in": "body",
  "path": "quantity",
  "pointer": "/quantity",
  "problems": [{ "code": "minimum", "message": "quantity must be at least 1", "limit": 1 }]
}
```

One entry for each value that is wrong, in the order path, query, headers, cookies, body. The codes are the listener's, with two more: `unknown` for a name the operation doesn't declare, and `style` for a value its parameter's style can't carry. No message shows a value.

| Code                            | When                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `OPENAPI_INVALID_REQUEST`       | The request doesn't match the document, or doesn't name its operation one way. Nothing was sent                    |
| `OPENAPI_UNKNOWN_OPERATION`     | The document has no such operation. The message lists those it has, or how it writes the path                      |
| `OPENAPI_UNSUPPORTED_OPERATION` | The connector can't call the operation: no media type of its body can be sent, or a schema of it can't be compiled |
| `OPENAPI_CALL_FAILED`           | The request was sent and got no answer, after the retries                                                          |

A step that fails fails its workflow: a workflow can't catch a failed step yet (WF-030). For a request a client made, an HTTP listener then answers 500, not 400, though the mistake may be the client's. Until workflows have outcomes of their own ([OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors)), a handler checks what a client gives with its validators, which answer with a 400, before the workflow runs. A workflow's own `Params` are what it requires of the script, whose mistakes are answered with 500 (LSN-009).

## 6. The connector

| Setting      | Default | Meaning                                                                        |
| ------------ | ------- | ------------------------------------------------------------------------------ |
| `spec`       |         | The document, as data: `%yaml(...)%` or `%json(...)%` of a file of the project |
| `baseUrl`    |         | The URL every call's path is added to                                          |
| `headers`    |         | Headers sent with every call, each an expression at start                      |
| `timeout`    | `30000` | Milliseconds a call may take before it fails                                   |
| `retryCount` | `0`     | How many times a call that gets no answer is tried again                       |
| `retryDelay` | `0`     | Milliseconds to wait before each retry                                         |

- **The document** is the listener's kind: OpenAPI 3.0.x or 3.1.x, valid against the specification's schema, in one file, never an expression, so that it is the same on every start. A document in several files is bundled first, and Swagger 2.0 converted. An operationId that two operations have is refused, since it would name either; this is checked for the listener too, which used the last of them silently.
- **`baseUrl`, not `servers`.** Every call goes to `baseUrl`, also for an operation that lists servers of its own. Where a service calls is the environment's to say: a document's servers are often several, relative or templated, and a test environment mustn't call production because a data file names it.
- **The HTTP connector's settings** mean what they mean there. A request that isn't sent is never retried, whatever its method.
- **Events**: the HTTP connector's `call.completed` (debug), `call.retried` (info) and `call.failed` (warn), with the `operationId`; `call.rejected` (warn), with each problem's `in`, `name`, `path`, `code` and `message`; and `document.checked` (info), when the service starts. The `url` of an event is the base URL and the path as the document writes it, `/stock/{item}`: the values of path parameters can be personal data, which the log shouldn't hold.
- **Only what is called costs.** The document is validated as a whole when the service starts. The schemas of an operation are compiled when it is first called, and kept, so a document with hundreds of operations costs a service the few it uses.

## 7. Using the HTTP connector

The OpenAPI connector uses the HTTP connector as the OpenAPI listener uses the HTTP listener: an `OpenApiConnector` holds an `HttpConnector`, and calls through it.

- **One pipeline.** What happens once a request is checked, the timeout, the retries by method, how a body is sent for its content type, how a response is read, and the events of a call, is the HTTP connector's code, with its tests. What the HTTP connector gains, the OpenAPI connector gains too.
- **Not a subclass.** A subclass would make the HTTP connector's inner workings a protected interface that every change to it must keep, as [the OpenAPI listener's proposal](openapi-listener.md#10-using-the-http-listener) found for listeners.

The HTTP connector gains one extension, in code only: `do` takes, beside the request, what a connector built on it adds to a call. Its manifest and its scripts don't change.

- **Query keys that repeat**: keys and values in order, added after the request's `query`, which is an object and can give a key once.
- **The path its events report**, in place of the request's: the document's, with the names of the parameters.
- **More data for its events**: the operation.

Two faults of the HTTP connector were fixed with it: it reported a query string that a request wrote in its `path`, which its manifest says it never does, and its package didn't declare its dependency on Core.

For scripts, the two connectors are types of their own. A manifest can't refer to the types of another (CORE-029, CORE-031), so the OpenAPI connector's manifest copies the HTTP connector's settings, response and events, and a test compares the copies.

## 8. How it works

```
Workflow ──ConnectorStep──> OpenApiConnector ──> HttpConnector ──HTTP──> the API
                                  │
                            @tessere/openapi <── OpenApiListener
```

- **`@tessere/openapi`** is a package without types for scripts, as `@tessere/schema` is. It holds what moved out of the listener: `Document`, which checks a document; `Operations`, which lists its operations; `Schemas`, which reads OpenAPI 3.0's schemas as JSON Schema 2020-12 for each direction; `Compiler` and `Explain`, which compile the schemas with Ajv and say what is wrong with a value; `Parameters`, which reads a parameter; and the check of a request's parameters and body, in `Check`. New in it is `Serialize`, which writes a parameter, and which `Parameters` reads back in its tests, case by case. `Compiler` no longer applies defaults unless it is asked to, and makes each direction's copy of the document when it is first needed.
- **`@tessere/listener-openapi`** keeps what is a listener's: its routes, the statuses its responders give, the check of responses, and the adapter that gives a route's check to the HTTP listener.
- **`@tessere/connector-openapi`** has `OpenApiConnector`, which reads the document when the service starts, through `construct.calls`, as the listener and the database connectors check what they are given; `Request`, which finds the operation, writes the request and checks it; and its errors.

Its unit tests run against an HTTP server of their own, which records what arrives, so that a refused request is shown never to arrive (NFR-017). End to end, in `packages/qa`, one service is both sides: an `OpenApiListener` serves a document, and an `OpenApiConnector` calls it by the same document, over a socket.

## 9. Changes to existing packages

| Package                      | Change                                                                                                   | Files                                                           |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `@tessere/openapi`           | New: the listener's reading of documents, and the writing of parameters                                  | `packages/components/openapi`                                   |
| `@tessere/listener-openapi`  | Uses `@tessere/openapi`; refuses an operationId that two operations have                                 | `src/Check.ts`, `src/OpenApiListener.ts`, `package.json`        |
| `@tessere/connector-http`    | What a connector built on it adds to a call; no query string in an event's `url`; its dependency on Core | `src/index.ts`, `package.json`                                  |
| `@tessere/connector-openapi` | New                                                                                                      | `packages/components/connector-openapi`                         |
| `@tessere/tessere`           | The Standard Distribution includes the connector                                                         | `services.yaml`, `package.json`                                 |
| `@tessere/qa`                | The connector, end to end                                                                                | `src/OpenApiConnector.test.ts`, `services.yaml`, `package.json` |
| Examples                     | `hello-openapi-client`, which calls `hello-openapi`; a connector, a workflow and a test in `extended`    | `examples/hello-openapi-client`, `examples/extended`            |

## 10. Alternatives considered

- **Operations declared in the connector**, as `Operation(getStock)` blocks that a step refers to with `operation = @getStock`, as a Postgres connector's queries are. The connector would then know its operations when the service starts: one the document doesn't have would stop the start, `tessere validate` would catch a step that names an undeclared one, and only declared operations would be compiled. It was not chosen because it puts what a step calls in one place and what it sends in another: reading a step would mean looking up its operation in the connector, and every new call would be two edits. Naming the operation in the step keeps a call whole. The price is the timing of section 4, and section 12 has a way to win it back.
- **One connector for each operation**, with the operation in its `Config`. Checked at start too, but an API with ten operations would need ten connectors that repeat the document, the base URL and the headers.
- **`operation`, as the listener's routes say, rather than `operationId`.** In a step it stands beside `method` and `path`, and its value is the document's `operationId`, so the document's own word is the clearer one. The listener's attribute is an open question (section 12).
- **A path with its values**, `path = "/stock/{{ params.item }}"`, as an `HttpConnector` takes. The connector would have to find the operation a path belongs to, which can be ambiguous, and the values would escape the check and the encoding.
- **Checking the values a script gives, rather than what is on the wire.** Stricter, `"2"` would not be an integer, but it would refuse what the server accepts, and many values reach a workflow as text, such as those of an incoming path. And it would miss what only the wire shows: a value its style can't carry.
- **Applying the document's defaults.** It would send what the server would assume anyway, and make a request differ from what the script wrote.
- **The connector depending on `@tessere/listener-openapi`**, or a copy of its code. The first would install an HTTP server with every client; the second would let the two drift apart in what they accept and how they say what is wrong.
- **The document from a URL**, fetched when the service starts. The start would depend on the network and on another system, and a document could change under a deployed service. A file of the project is reviewed, versioned and bundled with the script. It is an open question (section 12).
- **A document that needn't be valid.** Documents of other parties often have small faults. But a fault is found once, when the copy is added, and can be fixed in the copy; a connector that reads past faults would have to say which it reads past.
- **Refusing headers the operation doesn't declare.** Authorization, tracing and content negotiation are headers no operation lists.
- **A refused request as a response**, such as a status of its own, so that a workflow could branch on it. A request that doesn't match the document is a fault of the script or of what it was given, not an answer of the other system, and a step that seems to succeed would hide it.

## 11. Phases

| Phase                        | Contents                                                                                                          |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 1. `@tessere/openapi`        | The listener's code moved, with its tests; the compiler's options; the check of operationIds                      |
| 2. The HTTP connector        | What a connector built on it adds to a call                                                                       |
| 3. Writing parameters        | `Serialize`, tested against `Parameters`                                                                          |
| 4. The component             | `OpenApiConnector`, its request, its errors and its events                                                        |
| 5. Distribution and examples | The Standard Distribution includes the connector; the examples; the Reference, the User Guide and the logger SPEC |
| Later                        | Section 12                                                                                                        |

## 12. Open questions

- **Checking an operation's name before its step runs.** `operationId`, `method` and `path` are fixed in the script, so they are known when the service starts. An optional `IConnector.prepare`, which [the Postgres proposal](postgres.md#15-open-questions) leaves open for the SQL of a step, would let a `ConnectorStep` give its connector the fixed part of its request then, and a misspelt operation would stop the start. Checking it in `tessere validate` needs the DSL to read a document, which it mustn't (CORE-017), as for the listener's routes.
- **Checking in tests.** In `tessere test`, a mock stands in for the connector, so a test's requests aren't checked against the document, and a mock's response only against the HTTP connector's form. A mock could ask the connector it replaces.
- **Outcomes for a refused request.** A step that fails is a 500 to a client (section 5). The `errors` of a refused request have the form the OpenAPI listener answers with, so a workflow could pass them on, once it can catch them (WF-030, [OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors)).
- **Checking responses**, as the listener's `checkResponses` does. The other system's response may stray from its own document, and failing a step after the call succeeded invites a retry that repeats it; so off by default, or a warning. The HTTP connector's reading of responses has limits of its own to settle first: a body that isn't valid JSON counts as a call that failed, and is retried; large integers lose precision; redirects are followed; no `Accept` is sent.
- **`security`.** The connector doesn't apply the document's security schemes: credentials are headers of the connector, or API keys a step gives. Should it add them from named settings, and refuse a call without them?
- **`servers`**: whether `baseUrl` may be left out for a document with one absolute server, and what an operation's own servers mean.
- **The document from a URL**, with a timeout, credentials, a cache, and a rule for a document that changed.
- **Documents in several files**, as for the listener.
- **Other bodies**: `multipart/form-data` and files, which the HTTP connector can't send, and forms with nested values.
- **`allowReserved`**, and the encoding of a `spaceDelimited` list, which is sent with `+` for its spaces.
- **Operations as tools for agents.** A document's operations have names, descriptions and input schemas: what a tool provider gives (`IToolProvider`). `Connector(@id)` in an agent's `Tools` could offer them, as an MCP connector's tools are.
- **`operation` or `operationId` in the listener.** A route's `operation`, and `request.operation`, hold an operationId. Renaming them would make the two components say the same.
- **Large documents.** The whole document is validated and copied when the service starts, though few of its operations are called.

## 13. Accepting the proposal

What accepting the proposal meant for the specification, as it was proposed:

- A new section of requirements, `COAPI-`, is added to the [connector-openapi SPEC](../../packages/components/connector-openapi/SPEC.md): the document and what is refused in it, how a request names its operation, how parameters are written, the check and its order, the media type of a body, the errors and their codes, starting, and the events. They get their ids then, since ids are never reused.
- The [openapi SPEC](../../packages/components/openapi/SPEC.md) says what the package gives the listener and the connector, and the listener's requirements (`LOAPI-`) refer to it for the document and the check of a request.
- The [connector-http SPEC](../../packages/components/connector-http/SPEC.md) adds what a connector built on it gives a call.
- CONN-007 says that the Standard Distribution includes the OpenAPI connector.
- The [logger SPEC](../../packages/components/logger/SPEC.md)'s table of events adds the connector's.
- The open questions of section 12 become open questions of the specification.
