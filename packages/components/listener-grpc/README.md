# @tessere/listener-grpc

gRPC listener component for Tessere: serves the unary methods of gRPC services, as `.proto` files declare them, and runs a workflow or agent for each call.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/grpc.md).

## Usage

A `GrpcListener` serves the services that its `.proto` file declares, one `Route` for each method it serves. Each call is handled in an execution of its own, with its request message as `request` and its metadata as `metadata`. The route's handlers run in order, as an `HttpListener`'s do: each runs its workflow or agent, if it calls one, keeps what its `store` gives in `vars`, and the first of its responders whose `condition` holds answers, with a status `code` and its `message`, or, with `OK`, the response message as `body`. When none does, the next handler runs, so that a handler, with or without a call, can refuse a call before the handler that answers the others, such as one without a token; after the last one, the call is answered `INTERNAL`. A handler of the listener, such as that check, runs where a route refers to it, as `Handler(@check-token)`.

```text
GrpcListener(orders)
  Config
    port = 50051
    proto = %file("orders.proto")%

  Session
    requestId = {{ metadata["x-request-id"] }}
  traced = ["requestId"]

  Handlers
    Handler(check-token)
      Responders
        Responder(unauthenticated)
          condition = {{ !/^Bearer \S+$/i.test(metadata.authorization ?? "") }}
          code = "UNAUTHENTICATED"
          message = "A bearer token is required"

  Routes
    Route(place-order)
      method = "shop.v1.Orders/PlaceOrder"

      Handlers
        Handler(@check-token)
        Handler
          Workflow(@place-order)
            params
              customerId = {{ request.customerId }}
              items = {{ request.items }}

          Responders
            Responder(out-of-stock)
              condition = {{ workflow.outOfStock.length > 0 }}
              code = "FAILED_PRECONDITION"
              message = "Some items are out of stock"
            Responder(placed)
              body
                orderId = {{ workflow.orderId }}
```

A message is written and read by the JSON names of its fields, such as `customerId` for `customer_id`, and a responder's body must fit the method's response type. [examples/hello-grpc](../../../examples/hello-grpc/index.tess) is a small service to try, which calls itself.

## The listener

| Entry                      | Default   | Meaning                                                                                                                                                                                                                              |
| -------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `description`              |           | A description                                                                                                                                                                                                                        |
| `Session`                  |           | Values of the session of each call, from `request` and `metadata`                                                                                                                                                                    |
| `traced`                   |           | Names of `Session` values that also go on the span of each call, as `tessere.session.<name>`, while telemetry is on, or a map of values of your own for it, as `tessere.traced.<name>`; a route takes a map too. Never personal data |
| `Config.port`              |           | Required: the port to listen on                                                                                                                                                                                                      |
| `Config.host`              | `0.0.0.0` | The address to listen on                                                                                                                                                                                                             |
| `Config.proto`             |           | Required: the `.proto` file, `%file("orders.proto")%`, or a list of them, for a file that imports others                                                                                                                             |
| `Config.drainTimeout`      | `10000`   | Milliseconds the calls in progress get to finish when the service stops                                                                                                                                                              |
| `Config.maxMessageSize`    | 4 MiB     | The largest request message it takes, in bytes                                                                                                                                                                                       |
| `Config.health`            | `true`    | Whether it serves gRPC's health service, `grpc.health.v1.Health`, which Kubernetes' gRPC probes ask                                                                                                                                  |
| `Config.reflection`        | `false`   | Whether it serves server reflection, with which tools such as `grpcurl` call it without the `.proto`                                                                                                                                 |
| `Config.tlsCert`           |           | Its certificate chain, in PEM, with `tlsKey`, its key, to serve TLS                                                                                                                                                                  |
| `Config.tlsCa`             |           | The authority whose client certificates it takes, in PEM                                                                                                                                                                             |
| `Config.requireClientCert` | `false`   | Whether a client must show a certificate that `tlsCa` signed: mutual TLS                                                                                                                                                             |
| `Handlers`                 |           | Reusable handlers, which run where a route refers to one, as `Handler(@my-handler)`                                                                                                                                                  |
| `Responders`               |           | Responders that replace its own answers, `invalid-argument`, `unimplemented` and `internal`, by their ids, or that handlers reuse, as `Responder(@my-responder)`                                                                     |
| `Routes`                   |           | Required: the methods it serves, each as `<package>.<Service>/<Method>`, with its `Handlers`                                                                                                                                         |

## How calls are answered

- **By the route of their method.** A method of a service the listener serves that no route serves is answered `UNIMPLEMENTED`, and so is a streaming method, which a route can't serve yet.
- **By the route's handlers, in order**: the first responder of a handler whose `condition` holds answers, with its `code`, `OK` if it gives none, its `message`, its `body`, with `OK`, and its `metadata`, sent as headers with `OK`, and as trailers with another status. When none of the responders of a handler answers, the next handler runs, which sees `workflow` and `agent` as undefined, and `vars` as the handlers before it kept it; after the last one, the call is answered `INTERNAL`.
- **Or by the listener itself**: `INVALID_ARGUMENT` for a request message it can't read; `INTERNAL` for parameters a handler can't map or that a workflow refuses, which are mistakes in the script, for a run or a store that fails, for no responder of the handler that called answering, or for no handler answering. Its own answers name only their status, never what went wrong. To refuse a call whose values aren't valid, answer `INVALID_ARGUMENT` from a handler's responder, such as in a handler without a call, before the one that runs the workflow.

When the service stops, the listener takes no more calls, and lets those in progress finish, for up to `drainTimeout`. The [Reference](../../../docs/reference.md#grpclistener) describes every entry, and what is checked when.

## Events

| Event               | Level | When                                                                    |
| ------------------- | ----- | ----------------------------------------------------------------------- |
| `session.unmapped`  | warn  | The `Session` failed for a call                                         |
| `request.received`  | debug | A route took a call                                                     |
| `request.completed` | info  | A handler's responder answered, with any status                         |
| `request.unmatched` | info  | No route serves the method: answered `UNIMPLEMENTED`                    |
| `request.rejected`  | info  | The request message can't be read: answered `INVALID_ARGUMENT`          |
| `request.failed`    | error | Answered `INTERNAL`                                                     |
| `request.cancelled` | info  | The client went away, or the deadline passed, before it was answered    |
| `traced.failed`     | warn  | A value of a `traced` map failed, the first time for its block and name |

None holds a message or metadata. While the operator captures `requests`, a call answered with a status that is the client's, such as `NOT_FOUND`, or one that failed, carries the metadata the operator names and the messages of the call and the answer on its span. While the operator captures `conditions`, a responder's span carries what its condition read, masked. The [Reference](../../../docs/reference.md#grpclistener-events) lists their data.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/listener-grpc
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
