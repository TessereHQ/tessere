# Proposal: the gRPC listener and connector

Status: draft, 2026-12-02. Its phases 1 to 4 are implemented (section 20): `@tessere/grpc`, the connector and the listener, which the Standard Distribution includes, and [examples/hello-grpc](../../examples/hello-grpc/index.tess), which runs on them. The [listener-grpc](../../packages/components/listener-grpc/SPEC.md), [connector-grpc](../../packages/components/connector-grpc/SPEC.md) and [grpc](../../packages/components/grpc/SPEC.md) SPECs say what is implemented. The specification's requirements wait for the proposal to be accepted (section 22).

This proposal lets services serve and call [gRPC](https://grpc.io) methods. The two components are designed together, with a package they share, as the Kafka and AMQP components are ([the Kafka proposal](kafka.md), [the AMQP proposal](amqp.md)):

- `@tessere/listener-grpc`, which held a scaffold, provides `GrpcListener`, which serves the methods of the services a `.proto` file declares, and runs a workflow or agent for each call.
- `@tessere/connector-grpc`, which held a scaffold, provides `GrpcConnector`, whose steps call the methods of a service.
- `@tessere/grpc`, new, holds what both need: reading `.proto` files, turning messages into values and back, metadata, credentials, the status codes and the failures.

They meet more of the SHOULD parts of LSN-006 and CONN-007, which ask the Standard Distribution for further listeners and connectors, and close [#172](https://github.com/TessereHQ/tessere/issues/172).

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 22 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Which calls](#2-which-calls)
3. [Serving a method](#3-serving-a-method)
4. [What a call reads](#4-what-a-call-reads)
5. [Routes](#5-routes)
6. [Responding](#6-responding)
7. [When a call can't be answered](#7-when-a-call-cant-be-answered)
8. [The listener](#8-the-listener)
9. [Health and reflection](#9-health-and-reflection)
10. [Calling a method](#10-calling-a-method)
11. [What a step gives and gets](#11-what-a-step-gives-and-gets)
12. [The connector](#12-the-connector)
13. [Schemas](#13-schemas)
14. [Messages as values](#14-messages-as-values)
15. [Metadata and credentials](#15-metadata-and-credentials)
16. [Tracing and metrics](#16-tracing-and-metrics)
17. [Testing scripts](#17-testing-scripts)
18. [How it works](#18-how-it-works)
19. [Alternatives considered](#19-alternatives-considered)
20. [Phases](#20-phases)
21. [Open questions](#21-open-questions)
22. [Accepting the proposal](#22-accepting-the-proposal)

## 1. Summary

A `GrpcListener` serves the services of its `.proto` files on a port. Each route serves one method with its handlers, which run in order for each call, as an HTTP route's do: a handler maps the request message and the call's metadata to the parameters of a workflow or agent, runs it, and answers with the first of its responders whose condition holds, with a status code, a response message and metadata; when none does, the call is answered `INTERNAL`. A handler without a call answers only the calls it refuses, keeps what later handlers need, and lets the next handler run for the others. So a handler of the listener checks every call of the routes that refer to it, such as whether it has a token, before the route's own handler runs. A call that matches no route, whose request can't be mapped, or whose workflow fails, gets a status of its own, which a script may replace. The listener can also serve gRPC's standard health service and server reflection, and serve TLS, with client certificates.

A `GrpcConnector` calls the methods of one service of a server. Each step names a method and gives its request message, and stores the server's answer, whatever its status: the status, its message, the response message and metadata, so that the workflow decides what a status such as `NOT_FOUND` means (CONN-009). Only a call that gets no answer fails the step, with a code for the status. Calls are given a deadline, and only methods that their `.proto` marks safe to repeat are tried again.

Both read the `.proto` files as data, with `%file(...)%`, when the service starts, and turn messages into values as [proto3's JSON mapping](https://protobuf.dev/programming-guides/json/) says, so that what a script reads and writes is what `grpcurl` and gRPC gateways show. A value that doesn't fit its message is refused, naming the field, rather than sent changed.

They run on [@grpc/grpc-js](https://github.com/grpc/grpc-node) and [protobuf.js](https://github.com/protobufjs/protobuf.js), which are JavaScript without native code.

## 2. Which calls

gRPC has four kinds of method:

| Kind                    | `.proto`                                    | Here                                |
| ----------------------- | ------------------------------------------- | ----------------------------------- |
| Unary                   | `rpc Get(Req) returns (Res)`                | Served and called                   |
| Server streaming        | `rpc Watch(Req) returns (stream Res)`       | Not yet: a route or step refuses it |
| Client streaming        | `rpc Upload(stream Req) returns (Res)`      | Not yet: a route or step refuses it |
| Bidirectional streaming | `rpc Chat(stream Req) returns (stream Res)` | Not yet: a route or step refuses it |

A unary call is a request and a response, which is what a workflow is: parameters and a result. The streaming kinds need more of the design: a server stream could carry the progress of a run (RSP-004), as the HTTP listener's server-sent events do, and a client stream doesn't map to one set of parameters. They are open questions (section 21). A route for a streaming method is refused when the service starts, and a step that calls one fails with `GRPC_INVALID_REQUEST`, since a step names its method when it runs, both naming the method and its kind.

## 3. Serving a method

```text
Service
  name = "Orders"

  Config
    grpc
      port = %env(GRPC_PORT, "50051")%

  GrpcListener(orders)
    Config
      port = {{ Number(config.grpc.port) }}
      proto = %file("orders.proto")%
      reflection = true

    Session
      requestId = {{ metadata["x-request-id"] }}

    Handlers
      Handler(check-token)
        store
          token = {{ metadata.authorization?.match(/^Bearer (\S+)$/i)?.[1] }}

        Responders
          Responder(unauthenticated)
            condition = {{ !vars.token }}
            code = "UNAUTHENTICATED"
            message = "A bearer token is required"

    Routes
      Route(place)
        method = "shop.v1.Orders/PlaceOrder"

        Handlers
          Handler(@check-token)
          Handler
            // place-order checks the token, with a workflow it calls.
            Workflow(@place-order)
              params
                token = {{ vars.token }}
                items = {{ request.items }}

            Responders
              Responder(not-authorized)
                condition = {{ !workflow.authorized }}
                code = "UNAUTHENTICATED"
                message = "A valid bearer token is required"
              Responder(out-of-stock)
                condition = {{ workflow.outOfStock }}
                code = "FAILED_PRECONDITION"
                message = "Some items are out of stock"
              Responder(placed)
                body
                  orderId = {{ workflow.orderId }}
                  status = "ORDER_STATUS_PLACED"

      Route(get)
        method = "shop.v1.Orders/GetOrder"

        Handlers
          Handler(@check-token)
          Handler
            Workflow(@get-order)
              params
                token = {{ vars.token }}
                orderId = {{ request.orderId }}

            Responders
              Responder(not-authorized)
                condition = {{ !workflow.authorized }}
                code = "UNAUTHENTICATED"
                message = "A valid bearer token is required"
              Responder(missing)
                condition = {{ workflow.order === null }}
                code = "NOT_FOUND"
                message = "No such order"
              Responder(found)
                body = {{ workflow.order }}
```

with `orders.proto` beside the script:

```proto
syntax = "proto3";
package shop.v1;

service Orders {
  rpc PlaceOrder(PlaceOrderRequest) returns (PlaceOrderReply);
  rpc GetOrder(GetOrderRequest) returns (Order) {
    option idempotency_level = NO_SIDE_EFFECTS;
  }
}
```

`%file("orders.proto")%` reads the file as text when the service starts, relative to the script, inside the project root (DSL-052, DSL-123), so `tessere validate` reports a file that isn't there, and a bundle carries it (DSL-125).

## 4. What a call reads

Each call is handled in an execution of its own (LSN-007), with:

| Name       | Value                                                                                                                                                                                                                                                                                                                             |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request`  | The request message, as a value (section 14): its fields by their JSON names, such as `customerId` for `customer_id`                                                                                                                                                                                                              |
| `metadata` | The call's metadata, by lower-case name: a text, one given more than once joined with `, `, such as `"a, b"`, as HTTP/2 gives it. A binary value, whose name ends in `-bin`, is its Base64, and a list of them for a name given more than once. gRPC's own headers, such as `content-type`, `te` and `grpc-timeout`, are left out |

`Session` reads `config`, `request` and `metadata`; a route's handlers read `session` too, and `vars`, what the handlers before them kept with their `store`, and `workflow` or `agent`, the result of the handler's own call. A run never sees grpc-js's own objects (LSN-008).

## 5. Routes

- **`method`** is the method a route serves, as `<package>.<Service>/<Method>`, such as `shop.v1.Orders/PlaceOrder`, which is also the path of the call in HTTP/2 without its first `/`. It must be a unary method of a service of the listener's `.proto` files, which the listener checks when it starts, listing the methods it has when it is not one.
- **One route per method.** Two routes of the same method are refused when the listener starts (LSN-003).
- **The services served** are those of which a route serves a method. A method of one of them that no route serves is answered `UNIMPLEMENTED`, in an execution, with `request.unmatched` (LSN-004). A call of any other method, outside the services the listener serves, is answered `UNIMPLEMENTED` by gRPC itself, before the listener sees it, so it is not logged: grpc-js has no hook for it.
- **Handlers.** A route's `Handlers`, of which it has at least one, run in order, as an HTTP route's do (LHTTP-012). Each has at least one responder, calls at most one `Workflow(@id)` or `Agent(@id)`, keeps what its `store` gives in `vars`, and tries its responders (section 6). When none of the responders of a handler with a call answers, the call is answered `INTERNAL`, and the next handler doesn't run: the handlers of a route never chain workflows, and a call that needs several runs one workflow that calls the others. A handler without a call answers with its responders alone, as for a stub, a fixed answer, or a check of the call's metadata; when none of them answers, the next handler runs, and when no handler is left, the call is answered `INTERNAL`.
- **The listener's handlers**, in its `Handlers`, each with an id, run only where a route refers to one, as `Handler(@check-token)` (LHTTP-013), so that the routes check their calls the same way, as middleware does. They are the gRPC listener's own, with the HTTP listener's model and none of its code, since the two components don't depend on each other. A gRPC handler has no validators: the `.proto` checks every request message.

## 6. Responding

A handler's `Responders` are tried in the order written, and the first whose `condition` holds, or that has none, answers (RSP-001):

| Attribute   | Value                                                                                                                                                                                                           |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `condition` | When it answers, evaluated with the execution's values. Without it, it always does                                                                                                                              |
| `code`      | The status, one of gRPC's seventeen, by name: `OK`, the default, `NOT_FOUND`, `FAILED_PRECONDITION` and so on                                                                                                   |
| `message`   | The status message, a text, which a client sees beside a status that isn't `OK`                                                                                                                                 |
| `body`      | The response message, for `OK`, which must fit the method's response type (section 14). Without it, the empty message. A responder with another `code` can't have a `body`: gRPC sends no message with an error |
| `metadata`  | Metadata to send, by name, each a text, or the Base64 of the bytes for a name that ends in `-bin`: with `OK`, as the response's headers; with another status, as its trailers, which are all an error has       |

- **A body that doesn't fit**, such as a field the response type doesn't have, or a text where it has a number, is the script's error: the call is answered `INTERNAL`, and `request.failed`, with the reason `response`, says what didn't fit, by the field's path.
- **Listener-level responders** whose id names a status the listener gives itself replace it, as the HTTP listener's do (LHTTP-015): `invalid-argument`, `unimplemented` and `internal`, with their code unless they set one of their own. One whose `condition` doesn't hold leaves the listener's own answer. One that fails, or whose answer doesn't fit, is the script's error: the call is answered the plain `INTERNAL`, and `request.failed` names the responder. A handler reuses any responder of the listener, as `Responder(@unauthenticated)`.
- **Errors in detail**, Google's `google.rpc.Status` with its `details`, are an open question.

## 7. When a call can't be answered

| Status             | When                                                                                                                                                                                                                                                                                 | Event               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| `UNIMPLEMENTED`    | No route serves the method (LSN-004)                                                                                                                                                                                                                                                 | `request.unmatched` |
| `INVALID_ARGUMENT` | The request message can't be read                                                                                                                                                                                                                                                    | `request.rejected`  |
| `INTERNAL`         | A handler's parameters can't be mapped, or its workflow or agent rejects them, mistakes in the script (LSN-009); a workflow or agent failed; a handler's `store` failed; no handler answers; a responder failed, or gave a body that doesn't fit; or a fault the script didn't cause | `request.failed`    |

Each is answered with its code, and a message that names only it, such as `Internal error`, never the error itself, which goes to the log (RSP-002). A call whose client goes away, or whose deadline passes, before it is answered, ends as `request.cancelled`: the run goes on to its end, since a run can't be cancelled yet (WF-007), but nothing is sent.

## 8. The listener

| Setting             | Default   | Meaning                                                                                                 |
| ------------------- | --------- | ------------------------------------------------------------------------------------------------------- |
| `port`              |           | Required: the port to listen on                                                                         |
| `host`              | `0.0.0.0` | The address to listen on                                                                                |
| `proto`             |           | Required: the `.proto` files' text, one or a list, each read with `%file(...)%` (section 13)            |
| `drainTimeout`      | `10000`   | Milliseconds the calls in progress get to finish when the service stops                                 |
| `maxMessageSize`    | 4 MiB     | The largest request message it takes, in bytes, as gRPC's default; a larger one is `RESOURCE_EXHAUSTED` |
| `health`            | `true`    | Whether it serves `grpc.health.v1.Health` (section 9)                                                   |
| `reflection`        | `false`   | Whether it serves server reflection (section 9)                                                         |
| `tlsCert`, `tlsKey` |           | Its certificate chain and key, in PEM, to serve TLS. Without them, it serves without TLS                |
| `tlsCa`             |           | The authority whose client certificates it takes, in PEM, with `requireClientCert`                      |
| `requireClientCert` | `false`   | Whether a client must show a certificate that `tlsCa` signed: mutual TLS                                |

- **Starting** (LSN-001). The `.proto` files are read, and the routes checked against them, when the listener is built, so that a file that can't be read, or a route's method that isn't a unary method of them, stops the service from starting, naming the listener and the route. `start` resolves once the listener accepts calls, and fails, naming the address, when it can't listen.
- **Stopping** (LSN-002). `stop` marks the services `NOT_SERVING` in the health service, stops taking calls, lets those in progress finish, for up to `drainTimeout`, after which it cancels them, with a warning, and closes.
- **Workers.** gRPC's clients keep one HTTP/2 connection open, which the cluster module gives to one worker: the manifest declares `workers: all`, as the HTTP listener's does, and the [workers proposal](workers.md#5-balance) says what that means for balance.
- **Events**, none of which holds a message or metadata, and none of whose fields is public, since no client follows a run (RSP-004):

| Event               | Level | When                                                                  | Data                                                                                                                             |
| ------------------- | ----- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`  | warn  | The session mapping failed                                            | `route`, `method`, `error`                                                                                                       |
| `request.received`  | debug | A route took the call, before its handlers run                        | `route`, `method`                                                                                                                |
| `request.completed` | info  | A handler's responder answered                                        | `route`, `method`, `handler`, `workflow` or `agent`, `responder`, `code`, `duration`                                             |
| `request.unmatched` | info  | No route serves the method                                            | `method`, `responder`, `code`, `duration`                                                                                        |
| `request.rejected`  | info  | `INVALID_ARGUMENT`                                                    | …, `reason`: `decoding`; `problems`                                                                                              |
| `request.failed`    | error | `INTERNAL`                                                            | …, `reason`: `mapping`, `parameters`, `workflow`, `agent`, `store`, `responder`, `response` or `internal`; `error` or `problems` |
| `request.cancelled` | info  | The client went away, or the call's deadline passed, before an answer | `route`, `method`, `handler`, `workflow` or `agent`, `duration`                                                                  |

Each call that reaches the listener ends in exactly one of the last five. `handler` is the id of the handler that answered, or that was running, when it has one, and `workflow` or `agent` what that handler called.

## 9. Health and reflection

- **Health.** With `health`, the listener serves [gRPC's health service](https://github.com/grpc/grpc/blob/master/doc/health-checking.md), `grpc.health.v1.Health`, whose `Check` and `Watch` say `SERVING` for the whole server, the service `""`, and for each service it serves, while it is started, and `NOT_SERVING` from the moment it stops. Kubernetes' gRPC probes and load balancers ask it. A service it doesn't serve is `NOT_FOUND`, or `SERVICE_UNKNOWN` for `Watch`. Its calls are not executions: they log nothing, as a probe should.
- **Reflection.** With `reflection`, the listener serves [server reflection](https://github.com/grpc/grpc/blob/master/doc/server-reflection.md), versions `v1` and `v1alpha`, so that `grpcurl`, Postman and similar tools can list its services and call them without the `.proto`. It describes only the services it serves, and is off by default, since it shows the service's contract to whoever can reach it.

## 10. Calling a method

```text
GrpcConnector(inventory)
  Config
    address = {{ config.inventory.address }}
    proto = %file("inventory.proto")%
    service = "stock.v1.Inventory"
    tls = false
    metadata
      authorization = {{ "Bearer " + config.inventory.token }}

Workflow(place-order)
  …
  Steps
    ConnectorStep(reserve)
      connector = @inventory
      options
        method = "Reserve"
        body
          items = {{ params.items }}
        metadata
          x-request-id = {{ params.requestId }}
```

A step reads only `config`, `params` and `state`, so a workflow that hands on its caller's request id takes it as a parameter, as `requestId = {{ session.requestId }}` in the route that calls it.

## 11. What a step gives and gets

The connector declares its request (CONN-008). Each field may be an expression evaluated when the step runs:

| Field      | Value                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------- |
| `method`   | Required: the name of a unary method of the connector's `service`, such as `Reserve`         |
| `body`     | The request message, which must fit the method's request type. Without it, the empty message |
| `metadata` | Metadata for this call, by name, added to the connector's, whose names it replaces           |
| `timeout`  | Milliseconds this call may take, in place of the connector's `timeout`                       |

A step stores the server's answer, whatever its status (CONN-009): `{ code, message, body, metadata }`, the status's name, such as `OK` or `NOT_FOUND`; its message, as the server gave it with a status other than `OK`, and `""` with `OK`; the response message, as a value, with `OK`, and `null` with any other status; and the response's metadata, its headers and trailers together, as the listener reads metadata (section 4).

## 12. The connector

| Setting                      | Default    | Meaning                                                                                                                        |
| ---------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `address`                    |            | Required: the server, as `host:port`, or any target gRPC takes, such as `dns:///orders.internal:443`                           |
| `proto`                      |            | Required: the `.proto` files' text, one or a list (section 13)                                                                 |
| `service`                    |            | Required: the service it calls, as `<package>.<Service>`                                                                       |
| `tls`                        | `true`     | Whether it connects with TLS, checking the server's certificate against `tlsCa`, or the authorities Node.js trusts             |
| `tlsCa`, `tlsCert`, `tlsKey` |            | The authority to trust, in PEM; and the client's certificate and key, for a server that asks for one                           |
| `serverName`                 |            | The name to check the server's certificate against, in place of the address's host                                             |
| `metadata`                   |            | Metadata for every call, by name, such as a token from a secret                                                                |
| `timeout`                    | `30000`    | Milliseconds each call may take: its deadline, which the server sees too                                                       |
| `retryCount`, `retryDelay`   | `2`, `200` | Retries of a call that ended `UNAVAILABLE`, after `retryDelay` milliseconds, doubled for each, for methods safe to repeat only |
| `maxMessageSize`             | 4 MiB      | The largest response message it takes, in bytes                                                                                |
| `verify`                     | `false`    | Whether it connects when the service starts, so that a server it can't reach stops the start                                   |

- **Outcomes.** A step completes when the server answers, whatever the status, as an HTTP connector's does whatever the HTTP status (CONN-009): a status other than `OK`, such as `NOT_FOUND`, is an outcome the workflow decides about, with a condition on `code`, or in its result's resolver, and a route maps that result to an answer of its own ([OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors)). Only a call that gets no answer fails the step, with a `GrpcError` whose `code` is the status's, with the status's message, and the status's name as `status` (the table below): `UNAVAILABLE`, when the server can't be reached, or the connection drops, after any retries; `DEADLINE_EXCEEDED`, when the call takes longer than its deadline; and `CANCELLED`, when the connector closes. A server that answers with one of those itself is taken the same way, since a client can't tell the two apart.
- **Retries** (CONN-003). A call that ended `UNAVAILABLE`, which gRPC uses for a server that can't be reached, or that won't take the call now, is tried again, but only for a method that its `.proto` marks `idempotency_level = IDEMPOTENT` or `NO_SIDE_EFFECTS`. A method that isn't marked may have run before the call failed, so it is never tried again. Each attempt has its own deadline.
- **Not connecting at start**, by default: a gRPC channel connects when it is first used, and connects again when it loses the server, so a service whose dependency starts later still starts. `verify = true` asks for the connection when the service starts, within `timeout`.
- **Closing** (CONN-005) closes the channel, which ends the calls still going with `CANCELLED`.
- **Events**: `call.completed` (debug), for a call the server answered, with `method`, `code`, the status, and `duration`, and `attempts` after a retry; `call.failed` (warn), for one that got no answer, or that couldn't be made or read, with `method`, `code`, `status`, gRPC's name for it, `error` and `duration`. None holds a message or metadata.

The codes of `GrpcError`, which the listener shares for `.proto` files it can't read:

| Code                                        | When                                                                                                                                |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `GRPC_INVALID_REQUEST`                      | The step's `options` aren't a call it can make: no such method, a streaming one, or a body or metadata that doesn't fit             |
| `GRPC_INVALID_RESPONSE`                     | The response message can't be read as the method's response type                                                                    |
| `GRPC_INVALID_PROTO`                        | A `.proto` file can't be read, or its types don't resolve                                                                           |
| `GRPC_<status>`, such as `GRPC_UNAVAILABLE` | The call got no answer: `GRPC_UNAVAILABLE`, `GRPC_DEADLINE_EXCEEDED` for one that took longer than its timeout, or `GRPC_CANCELLED` |
| `GRPC_UNKNOWN`                              | Anything else, with its cause                                                                                                       |

## 13. Schemas

- **`proto`** is the text of the `.proto` files, one or a list, which a script reads with `%file("orders.proto")%`, so that the files are the project's, checked and bundled as any other file it reads. Their `import`s of each other are resolved by the names of the types: every file of the list is read, and a type that none of them, or of Protocol Buffers' own (`google/protobuf/*.proto`, such as `timestamp.proto`), declares is an error that names it. An import of a file that isn't given is ignored, unless one of its types is used.
- **Read once.** The files are read when the service starts, and the services and types they declare are fixed until it stops, as they are compiled into every client. A list from data, such as the enum values of [#116](https://github.com/TessereHQ/tessere/issues/116), can't change what a `.proto` declares: a value that must match live data is checked by a step.
- **Validation.** `tessere validate` checks that `proto` is text, and that the file exists, but not the methods a route or step names, nor the fields of a `body`, since the DSL doesn't read `.proto` files. A route's method is checked when the service starts, and a step's method, and each message, when it is sent. Checking them when a script is validated is an open question.

## 14. Messages as values

Messages are values as [proto3's JSON mapping](https://protobuf.dev/programming-guides/json/) has them, which `grpcurl`, gRPC-Gateway and Envoy's transcoder use too:

| Protocol Buffers                                    | Value                                                                                                         |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| A message                                           | An object, by the fields' JSON names: lowerCamelCase, or `json_name`. Both that and the field's name are read |
| `string`, `bool`                                    | A text, a boolean                                                                                             |
| `int32`, `uint32`, `sint32`, `fixed32`, `sfixed32`  | A number. A whole number in a text is read too                                                                |
| `int64`, `uint64`, `sint64`, `fixed64`, `sfixed64`  | A text, such as `"9007199254740993"`, since a number can't hold every one. A whole number is read too         |
| `float`, `double`                                   | A number, or `"NaN"`, `"Infinity"` and `"-Infinity"`                                                          |
| `bytes`                                             | Its Base64                                                                                                    |
| An enum                                             | The value's name, such as `"ORDER_STATUS_PLACED"`; a number it doesn't name, as a number                      |
| `repeated`, `map`                                   | A list; an object, its keys texts                                                                             |
| `google.protobuf.Timestamp`                         | A text in RFC 3339, in UTC, such as `"2026-12-02T10:00:00Z"`                                                  |
| `google.protobuf.Duration`                          | A text of seconds, such as `"1.5s"`                                                                           |
| `google.protobuf.Struct`, `Value`, `ListValue`      | The JSON value                                                                                                |
| The wrappers, such as `google.protobuf.StringValue` | The value it wraps, or `null`                                                                                 |
| `google.protobuf.Empty`, `FieldMask`                | `{}`; a text of paths with commas between them                                                                |

- **Reading** gives every field: one not set has its default, `0`, `""`, `false`, the first enum value or `[]`, as proto3 has it, and a message not set `null`. A field of a `oneof`, or one declared `optional`, that isn't set is left out, and a `oneof` gives the name of the field that is set under its own name, such as `payment: "card"`.
- **Writing** refuses what doesn't fit, naming its path, such as `body.items[1].quantity`: a field the type doesn't have, a value of the wrong kind, a number out of the field's range, a name its enum doesn't have, Base64 that isn't, two fields of one `oneof`. `null` leaves a field unset, and a field left out is unset. proto3's own parsers drop unknown fields; refusing them catches a misspelled field, which would otherwise be sent as nothing.
- **`google.protobuf.Any`** is `{ "@type": …, …fields }` in the JSON mapping, which needs the type named. It is read and written as `{ typeUrl, value }`, `value` in Base64, for now.

## 15. Metadata and credentials

- **Metadata** names are lower case, of letters, digits, `-`, `_` and `.`. A value is a text of printable ASCII, unless its name ends in `-bin`, whose value is the Base64 of its bytes. A value of a list sends the name once for each. Names that gRPC keeps for itself, `grpc-*`, and HTTP/2's own, are refused.
- **TLS of the listener**: `tlsCert` and `tlsKey` together, `tlsCa` with `requireClientCert`, all in PEM: the certificates usually from files, `%file("certs/server.pem")%`, and the key from a secret, `%secret(GRPC_TLS_KEY)%` in the service's `Config`.
- **TLS of the connector**: `tls`, which checks the server's certificate and its name, with `tlsCa` for a private authority, `tlsCert` and `tlsKey` for a server that asks for a client certificate, and `serverName` where the address isn't the name in the certificate. Without TLS, metadata such as a token goes unencrypted, which the connector writes as a warning to the system log when it has `metadata`, as the AMQP and Kafka components warn of a password sent so.

## 16. Tracing and metrics

The components follow OpenTelemetry's conventions for RPC, which are still in development:

- **The listener's span**, `<package>.<Service>/<Method>`, of kind `server`, continues the trace of the call's `traceparent` and `tracestate` metadata. It has `rpc.system` `grpc`, `rpc.service`, `rpc.method`, `rpc.grpc.status_code`, `server.port`, `tessere.route.id`, `tessere.handler.id`, that of the handler that answered, and `tessere.session.id`. As the conventions say for a server, it fails for `UNKNOWN`, `DEADLINE_EXCEEDED`, `UNIMPLEMENTED`, `INTERNAL`, `UNAVAILABLE` and `DATA_LOSS`, the faults of the server, with the status's name as `error.type`.
- **The connector's span**, the same name, of kind `client`, writes its trace into the call's metadata, as `traceparent` and `tracestate`, which take the place of a step's metadata of those names. It has `rpc.system`, `rpc.service`, `rpc.method`, `rpc.grpc.status_code`, `server.address` and `server.port`, and fails for every status but `OK`, as OpenTelemetry's conventions for a client's spans say, though the step stores such a status as an answer.
- **Metrics**: `rpc.server.call.duration` of the listener's calls, with `rpc.system`, `rpc.service`, `rpc.method`, `rpc.grpc.status_code` and `error.type`; `rpc.client.call.duration` of each attempt of the connector's, with the same, and `server.address` and `server.port`.

## 17. Testing scripts

A test sends the listener one call, as the HTTP listener takes a request, and gets its answer:

| `event`                                                                                                        | `reply`                                                                                                                |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `method`, of a service it serves; `body`, the request message as a value, checked against its type; `metadata` | `code`, the status's name; `message`, for a status that isn't `OK`; `body`, the response message, for `OK`; `metadata` |

Nothing listens, so no port is needed. A mock of the connector answers its `request` with a `response` of `code`, `OK` if not given, `message`, `body` and `metadata`, checked against what the connector declares.

## 18. How it works

- **`@tessere/grpc`** holds:
  - `loadProtos`, which reads the `.proto` texts with protobuf.js into one set of types, and gives its services and their methods, each with its kind, its request and response types and its idempotency level;
  - `MessageType`, whose `encode` and `decode` turn a value into a message's bytes and back, as section 14 says;
  - `readMetadata`, `writeMetadata` and `mergeMetadata`;
  - `GrpcServer`, which serves methods, the health service and reflection, and `GrpcClient`, which calls them, each with its TLS settings checked;
  - the status codes, and `GrpcError` and its codes.
- **grpc-js** does the protocol. The components give it service definitions of their own, whose serializers pass bytes through, so that a message is encoded and decoded by `@tessere/grpc`, where what can't be read becomes the listener's `INVALID_ARGUMENT` or the connector's `GRPC_INVALID_RESPONSE`, rather than grpc-js's `INTERNAL`.
- **Reflection** is `@grpc/reflection`, given the descriptors that `@grpc/proto-loader` makes from the types.
- **No native code.** grpc-js, proto-loader and reflection are JavaScript, under Apache-2.0, and protobuf.js under BSD-3-Clause, all of which GPL-3.0 code may use. None needs an install script; protobuf.js's postinstall only checks versions, and is left out (`allowScripts`).
- **Unit tests** (NFR-017) run grpc-js against servers and clients of the test's own: `@tessere/grpc`'s tests encode and decode against protobuf.js; the connector's call a `GrpcServer` in the test, on a free port, which answers as each test says; the listener's are called by a `GrpcClient` in the test, over a real port, and with `inject`. `packages/qa` runs both end to end, the connector calling the listener (NFR-019).

## 19. Alternatives considered

- **Generated code**, with `protoc` and `ts-proto` or `@bufbuild/protobuf`. It needs a build step and a compiler, which a script that is run as it is written doesn't have. Reading `.proto` files when the service starts needs neither.
- **`@grpc/proto-loader`'s conversion**, which grpc-js's examples use. It converts what doesn't fit rather than refuse it, such as a text to `0`, drops unknown fields, and gives a `Timestamp` as `{ seconds, nanos }`, so that a misspelled field of a response is sent as nothing. `@tessere/grpc` converts as proto3's JSON mapping says, and checks.
- **A path, rather than the file's text**, as `proto = "orders.proto"`. The component would read the file itself, outside the project root's checks (DSL-123), and a bundle wouldn't carry it. `%file(...)%` is the DSL's way to read a file.
- **Server reflection in place of the connector's `proto`**, asking the server for its services. Not every server offers it, often not in production, and the script couldn't be read without the server.
- **One call per route**, with the route's responders, as a first draft had. A gRPC method has one request and one response type, which a single call answers, but a check that every route needs, such as a token, would then be repeated in each route's workflow, or need a workflow that calls the others. Handlers write it once, as the HTTP listener's do.
- **The HTTP listener's handlers themselves**, shared by both listeners. The model is shared, not the code: each listener is a component of its own, which doesn't depend on another's, and a gRPC handler has no validators and answers with statuses, not HTTP responses.
- **[Connect](https://connectrpc.com)'s server and client**, which speak gRPC, gRPC-Web and Connect. They work with generated code, and gRPC-Web is a question of its own (section 21).

## 20. Phases

| Phase                        | Contents                                                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 1. The shared package        | `@tessere/grpc`: the `.proto` files, values, metadata, credentials, status codes and errors, the health service               |
| 2. The connector             | `GrpcConnector`, with its tests against a server of their own                                                                 |
| 3. The listener              | `GrpcListener`, its routes, handlers and responders, health, reflection and TLS, with its tests against a client of their own |
| 4. Distribution and examples | The Standard Distribution includes both; `examples/hello-grpc`; the documentation and the logger SPEC                         |
| Later                        | Section 21                                                                                                                    |

Phases 1 to 4 are implemented.

## 21. Open questions

- **Streaming methods**: a server stream that sends the progress of a run (RSP-004), or a list result one message at a time; client and bidirectional streams.
- **Handlers for every route**: a listener's handler runs only where a route refers to it, as an HTTP listener's does. A handler that runs before every route's own, without each route naming it, such as a token's check, would be a question for both listeners, the HTTP and OpenAPI listeners too.
- **Rich errors**: `google.rpc.Status` with its `details`, such as `BadRequest` with each field's violation, in a responder, and read by the connector.
- **Checking methods and bodies when a script is validated**, which would need the DSL to read `.proto` files.
- **`google.protobuf.Any`** in its JSON form, which needs the types it may hold.
- **gRPC-Web and Connect**, for browsers, which need a proxy for gRPC today.
- **Retrying methods that aren't marked**, for a `.proto` the team doesn't own, as a setting of the connector or a step.
- **The call's deadline in scope**, so that a workflow could stop in time.
- **Health and readiness** (CONN-006, RT-006), from the channel's state and the health service.
- **Load balancing** across a server's addresses, which grpc-js does with a service config, such as `round_robin`.

## 22. Accepting the proposal

Accepting it would add requirement sections to the SPECs of `@tessere/grpc` (`GRPC-`), `@tessere/listener-grpc` (`LGRPC-`) and `@tessere/connector-grpc` (`CGRPC-`), from sections 4 to 16; and add `@tessere/grpc` to the package table of 1.4. LSN-006 and CONN-007 would name the components among what the Standard Distribution includes. DSL-092's scopes gain the gRPC listener's, with `request` and `metadata` beside `session`, `workflow`, `agent` and `vars`; Appendix B gains gRPC among the protocols that carry the trace, and the logger SPEC the components' events. The open questions of section 21 become open questions of the specification.
