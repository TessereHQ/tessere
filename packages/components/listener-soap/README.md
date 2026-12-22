# @tessere/listener-soap

SOAP listener component for Tessere: serves the operations of a SOAP service, as its WSDL declares them, and runs a workflow or agent for each call.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/soap.md).

## Usage

A `SoapListener` serves the service that its WSDL declares, one `Route` for each operation it serves. Each call is handled in an execution of its own, with its request message as `request`, its SOAP header blocks as `headers`, and its WS-Security header as `security`. The route's handlers run in order, as an `HttpListener`'s do: each runs its workflow or agent, if it calls one, keeps what its `store` gives in `vars`, and the first of its responders whose `condition` holds answers, with the response message as `body`, or a `fault`. When none does, the next handler runs, so that a handler, with or without a call, can refuse a call before the handler that answers the others, such as one without a username token; after the last one, the call is answered with a `Receiver` fault. A handler of the listener, such as that check, runs where a route refers to it, as `Handler(@check-user)`.

```text
SoapListener(orders)
  Config
    port = 8080
    wsdl = [%file("orders.wsdl")%, %file("orders.xsd")%]

  Session
    messageId = {{ addressing?.messageId }}
  traced = ["messageId"]

  Handlers
    Handler(check-user)
      store
        username = {{ security.usernameToken?.username }}
      Responders
        Responder(unauthenticated)
          condition = {{ !vars.username }}
          fault
            code = "Sender"
            reason = "A WS-Security username token is required"

  Routes
    Route(place)
      operation = "PlaceOrder"

      Handlers
        Handler(@check-user)
        Handler
          Workflow(@place-order)
            params
              customerId = {{ request.customerId }}
              items = {{ request.item }}

          Responders
            Responder(out-of-stock)
              condition = {{ workflow.missing.length > 0 }}
              fault
                name = "OutOfStock"
                reason = "Some items are out of stock"
                detail
                  sku = {{ workflow.missing }}
            Responder(placed)
              body
                orderId = {{ workflow.orderId }}
```

A message is written and read by the local names of its elements, as the WSDL's schemas declare them, and a responder's body must fit the operation's output. A WSDL that imports schemas is given with them: imports are found by their namespaces, never fetched.

## The listener

| Entry                      | Default   | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description`              |           | A description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `Session`                  |           | Values of the session of each call, from `request`, `headers`, `httpHeaders`, `soap`, `security`, `addressing` and `client`                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `traced`                   |           | Names of `Session` values that also go on the span of each call, as `tessere.session.<name>`, while telemetry is on. Never personal data. Or a map of values of your own for it, as `tessere.traced.<name>`, such as `client = {{ httpHeaders["x-client"] }}`, which a `Route` takes for its own span too. While the operator captures `requests`, a call answered with a fault, or that failed, also carries its message, the HTTP headers the operator names, and its answer; while it captures `conditions`, a responder's span carries what its condition read, masked |
| `Config.port`              |           | Required: the port to listen on                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `Config.host`              | `0.0.0.0` | The address to listen on                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `Config.wsdl`              |           | Required: the WSDL, `%file("orders.wsdl")%`, or a list of it and the WSDLs and schemas it imports                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `Config.service`           |           | The WSDL's service to serve, by name, when it has more than one                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `Config.path`              |           | The path to serve every endpoint at, in place of the paths of their addresses                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `Config.drainTimeout`      | `10000`   | Milliseconds the calls in progress get to finish when the service stops                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `Config.maxBodySize`       | 4 MiB     | The largest body it reads, in bytes: a larger one is answered `413`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `Config.maxDepth`          | `64`      | How deep a message may nest elements                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `Config.publishWsdl`       | `false`   | Whether it answers `GET <path>?wsdl` with its WSDL, as SOAP's tools ask                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `Config.publicUrl`         |           | The URL the published WSDL gives as its address, for a listener behind a proxy                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `Config.clockSkew`         | `300000`  | Milliseconds a WS-Security timestamp may be off from the listener's clock                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `Config.tlsCert`           |           | Its certificate chain, in PEM, with `tlsKey`, its key, to serve HTTPS                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `Config.tlsCa`             |           | The authority whose client certificates it takes, in PEM                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `Config.requireClientCert` | `false`   | Whether a client must show a certificate that `tlsCa` signed: mutual TLS                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `Handlers`                 |           | Reusable handlers, which run where a route refers to one, as `Handler(@my-handler)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `Responders`               |           | Responders that replace its own faults, `sender`, `receiver`, `not-implemented`, `must-understand` and `version-mismatch`, or that handlers reuse                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `Routes`                   |           | Required: the operations it serves, each by its name, such as `PlaceOrder`, with its `Handlers`                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## What a call reads

| Name          | Value                                                                                                                         |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `request`     | The request message, as a value                                                                                               |
| `headers`     | The SOAP header blocks, by local name: those the binding declares as values, others as their XML                              |
| `httpHeaders` | The HTTP headers, by lower-case name                                                                                          |
| `soap`        | The call's `version`, `1.1` or `1.2`, its `action`, and the `endpoint` and `operation` it was dispatched to                   |
| `security`    | Its WS-Security `usernameToken`, with `username`, `password`, `passwordType`, `nonce` and `created`, and `timestamp`, or null |
| `addressing`  | Its WS-Addressing headers, `action`, `messageId`, `to`, `from`, `replyTo` and `relatesTo`, or null                            |
| `client`      | With TLS, the `certificate` its client showed, or null                                                                        |

## How calls are answered

- **By the route of their operation.** An operation of the service that no route serves is answered with a `Receiver` fault, `Not implemented`.
- **By the route's handlers, in order**: the first responder of a handler whose `condition` holds answers, with its `body`, or its `fault`: `name`, one of the operation's faults, whose `detail` is a value of its element, or `code`, `Sender` or `Receiver`, `subcodes` and `reason`, for one the WSDL doesn't declare. Its `headers` and `httpHeaders` go with it. A fault's HTTP status is SOAP's: `500` in SOAP 1.1, and `400` for a `Sender` fault in SOAP 1.2. A one-way operation is answered `202`.
- **Or by the listener itself**: a `Sender` fault for a message it can't read or that doesn't fit the operation, `MustUnderstand` for a header it must understand and doesn't, `VersionMismatch` for another version; the `Receiver` fault for mistakes in the script, a run or a store that fails, or no handler answering. Its own faults name only what went wrong, never a value. A responder of the listener whose id names one replaces it, reading `problems`, what was wrong with the call.

The listener reads WS-Security's username token and timestamp, refusing a message that expired, and a signature it can't check yet; it answers WS-Addressing's headers with `RelatesTo`. When the service stops, the listener takes no more calls, closes the connections that have none in progress, and lets those in progress finish, for up to `drainTimeout`.

## Events

| Event                     | Level | When                                                                                  |
| ------------------------- | ----- | ------------------------------------------------------------------------------------- |
| `session.unmapped`        | warn  | The `Session` failed for a call                                                       |
| `request.received`        | debug | A route took a call                                                                   |
| `request.completed`       | info  | A handler's responder answered, with a message or a fault                             |
| `request.unmatched`       | info  | No route serves the operation, or the path is another                                 |
| `request.rejected`        | info  | A `Sender`, `MustUnderstand` or `VersionMismatch` fault of its own, or `405` to `415` |
| `request.failed`          | error | Answered with the `Receiver` fault                                                    |
| `request.cancelled`       | info  | The client went away before it was answered                                           |
| `operation.unimplemented` | warn  | When it starts, for each operation no route serves                                    |
| `wsdl.served`             | debug | The WSDL, or a file it imports, was published                                         |

None holds a message, a header, a password or a fault's detail.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/listener-soap
```

Requires Node.js 24 or later. It serves HTTP with Node.js's own `node:http` and `node:https`, and depends on no HTTP library.

## License

[Apache-2.0](LICENSE)
