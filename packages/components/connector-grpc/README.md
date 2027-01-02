# @tessere/connector-grpc

gRPC connector component for Tessere: calls the unary methods of a gRPC service.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/grpc.md).

## Usage

A `GrpcConnector` calls one service of a server, which its `.proto` file declares. Each `ConnectorStep` that uses it names the method and gives the request message in its `options`:

```text
GrpcConnector(inventory)
  Config
    address = %env(INVENTORY_ADDRESS, "localhost:50051")%
    tls = false
    proto = %file("inventory.proto")%
    service = "stock.v1.Inventory"

Workflow(place-order)
  …
  Steps
    ConnectorStep(reserved)
      connector = @inventory
      options
        method = "Reserve"
        body
          orderId = {{ params.orderId }}
          skus = {{ params.items.map((item) => item.sku) }}
```

The request message is written by the JSON names of its fields, such as `orderId` for `order_id`, and must fit the method's request type: a field it doesn't have, or a value of the wrong kind, fails the step before anything is sent. The step stores the server's answer, whatever its status, as [The response](#the-response) says. [examples/hello-grpc](../../../examples/hello-grpc/index.tess) is a small service to try, which calls itself.

## The connector

| Entry                   | Default | Meaning                                                                                                            |
| ----------------------- | ------- | ------------------------------------------------------------------------------------------------------------------ |
| `description`           |         | A description                                                                                                      |
| `Config.address`        |         | Required: the server, as `host:port`, or a target such as `dns:///orders.internal:443`                             |
| `Config.proto`          |         | Required: the `.proto` file, `%file("inventory.proto")%`, or a list of them, for a file that imports others        |
| `Config.service`        |         | Required: the service it calls, with its package, such as `stock.v1.Inventory`                                     |
| `Config.tls`            | `true`  | Whether it connects with TLS, checking the server's certificate against `tlsCa`, or the authorities Node.js trusts |
| `Config.tlsCa`          |         | The certificate of the authority to trust, in PEM                                                                  |
| `Config.tlsCert`        |         | The client's certificate, in PEM, with `tlsKey`, its key, for a server that asks for one                           |
| `Config.serverName`     |         | The name to check the server's certificate against, in place of the address's host                                 |
| `Config.metadata`       |         | Metadata for every call, by name, such as `authorization`                                                          |
| `Config.timeout`        | `30000` | Milliseconds each call may take: its deadline, which the server sees too                                           |
| `Config.retryCount`     | `2`     | Retries of a call that ended `UNAVAILABLE`, for methods its `.proto` marks safe to repeat                          |
| `Config.retryDelay`     | `200`   | Milliseconds before the first retry, doubled for each retry after it                                               |
| `Config.maxMessageSize` | 4 MiB   | The largest response message it takes, in bytes                                                                    |
| `Config.verify`         | `false` | Whether it connects when the service starts                                                                        |

## A step's options

| Field      | Meaning                                                                        |
| ---------- | ------------------------------------------------------------------------------ |
| `method`   | Required: the name of a unary method of the service, such as `Reserve`         |
| `body`     | The request message. The empty message if not given                            |
| `metadata` | Metadata for this call, by name, which replaces the connector's of those names |
| `timeout`  | Milliseconds this call may take, in place of `Config.timeout`                  |

## The response

| `state.<step id>.` | What it holds                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `code`             | The status the call ended with, such as `"OK"` or `"NOT_FOUND"`                             |
| `message`          | The status's message, as the server gave it with a status other than `OK`: `""` with `OK`   |
| `body`             | With `OK`, the response message, read as the request is written. `null` with another status |
| `metadata`         | The response's headers and trailers, by lower-case name                                     |

A status other than `OK`, such as `NOT_FOUND`, is the server's answer, as an HTTP response with status 404 is: it doesn't fail the step, so that the workflow decides what it means. Check `code` where it matters:

```text
HaltStep(unknown_item)
  condition = {{ state.reserved.code === "NOT_FOUND" }}
  resolver = {{ ({ accepted: false, message: state.reserved.message }) }}
```

A call that gets no answer fails the step: one that ends `UNAVAILABLE`, when the server can't be reached or the connection drops, after any retries; `DEADLINE_EXCEEDED`, when it takes longer than its `timeout`; or `CANCELLED`, when the service stops while it's going. A server that answers with one of those statuses itself is taken the same way. A response that can't be read, since it isn't a message of the method's response type, fails the step too, with `GRPC_INVALID_RESPONSE`.

## How calls are made

- **As Protocol Buffers' JSON has them.** A message is an object of its fields, by their JSON names; a 64-bit integer is a text, so that none loses its precision; an enum's value is its name; bytes are Base64; and a `google.protobuf.Timestamp` is a time such as `"2026-12-02T10:00:00Z"`.
- **Tried again only when safe.** A call that ends `UNAVAILABLE` is tried again only for a method that its `.proto` marks `option idempotency_level = IDEMPOTENT;` or `NO_SIDE_EFFECTS`, since gRPC can't say whether the server ran it. Others fail at once.
- **With the trace.** With telemetry on, each call carries the trace of its step on, in its metadata `traceparent` and `tracestate`.

A step that fails, fails with one of the codes `GRPC_INVALID_REQUEST`, `GRPC_INVALID_RESPONSE`, `GRPC_UNKNOWN`, or `GRPC_UNAVAILABLE`, `GRPC_DEADLINE_EXCEEDED` and `GRPC_CANCELLED`, for a call that got no answer, which the [Reference](../../../docs/reference.md#grpcconnector) explains.

## Events

| Event            | Level | When                                                                        |
| ---------------- | ----- | --------------------------------------------------------------------------- |
| `call.completed` | debug | The server answered a call, with any status                                 |
| `call.failed`    | warn  | A call got no answer, or its request couldn't be made, or its response read |

None holds a message or metadata. The [Reference](../../../docs/reference.md#grpcconnector-events) lists their data.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/connector-grpc
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
