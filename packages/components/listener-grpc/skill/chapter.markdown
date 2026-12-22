---
description: >-
  Read it before you write or change a gRPC service: what nothing checks against the .proto file, how int64, enums,
  times and unset fields reach the script, refusing a call with a status, what a caller gets when a workflow fails,
  and how to test a method.
---

# gRPC services

`tessere export components --type GrpcListener` lists what the listener takes, and `--type GrpcListener.Route`, `.Handler` and `.Responder` its parts. The contract is a `.proto` file beside the script. This one is of a mountain railway's cable cars:

```proto
message QuoteGroupRequest {
  string line_id = 1;
  Direction direction = 2;
  int32 people = 3;
  int64 pass_number = 4;
  google.protobuf.Timestamp departure = 5;
  optional int32 children = 6;
}
```

```tess
GrpcListener(cable-cars)
  Config
    port = {{ config.port }}
    // The text of the file, and not its name.
    proto = %file("cable-cars.proto")%

  Routes
    Route(quote-group)
      method = "alpine.v1.CableCars/QuoteGroup"
      Handlers
        // The listener's handler, which answers only what it refuses.
        Handler(@check-key)
        // What a caller can get wrong. It calls no workflow.
        Handler
          Responders
            // ...
            Responder
              // Not set, or a value that this contract doesn't have.
              condition = {{ !["DIRECTION_UP", "DIRECTION_RETURN"].includes(request.direction) }}
              code = "INVALID_ARGUMENT"
              message = "direction must be up or return"
            // ...
        Handler
          Workflow(@quote-group)
            params
              line = {{ request.lineId }}
              both = {{ request.direction === "DIRECTION_RETURN" }}
              people = {{ request.people }}
              // Text, since it is an int64.
              pass = {{ request.passNumber }}
              // undefined unless the caller set it.
              children = {{ request.children }}
          Responders
            Responder(unknown)
              condition = {{ workflow.outcome === "unknown-line" }}
              code = "NOT_FOUND"
              message = "No line {{ request.lineId }}"
            // ...
            Responder(quoted)
              body
                priceCents = {{ workflow.cents }}
                cabins = {{ workflow.cabins }}
                departure = {{ request.departure }}
```

## The contract

- **`validate` doesn't read it.** A method that it lacks, a type that is missing, or a `body` beside a `code` other than `OK` stops the service from starting, and fails each test that calls the listener. A misspelt field in an expression shows in neither: `request.line_id` is `undefined`.
- A file that imports others needs them too: `proto = [%file("a.proto")%, %file("b.proto")%]`. Those of `google/protobuf/` are there already, and one of which no type is used may be missing.
- **Its options do nothing,** such as the rules of `buf.validate` and the paths of `google.api.http`.
- **Only unary methods can be served.** A route for a streaming one stops the start. A method without a route answers `UNIMPLEMENTED`, and nothing says so when the service starts.
- There is no gRPC-Web, so a web page can't call the service without a proxy, and no JSON over HTTP.
- One listener serves several services, with a route for each method. Two listeners can't share a port.

## What runs when

The handlers of the route run from top to bottom, until one answers. Each runs its workflow, if it calls one, whose result becomes `workflow`, keeps what its `store` gives in `vars`, and answers with the first of its `Responders` whose `condition` holds. If none holds, the next handler runs, with `vars` but without this one's `workflow`. A call that no handler answers gets `INTERNAL`, so the last responder has no `condition`.

- `code` can't be an expression: write a responder for each status. A `condition` in quotes always holds, since it is text.
- `params` stands alone on its line for a workflow whose `Params` are all optional.
- `Handler(@check-key)` is one of the listener's `Handlers`, which stand beside `Routes` and run only where a route names them. It has one responder, with `condition = {{ metadata["x-office-key"] !== config.office_key }}` and `code = "UNAUTHENTICATED"`.

## What the script reads

`request` has the fields by their JSON names, such as `lineId` for `line_id`:

| In the contract                            | In `request`                                                                                          |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `int64`, `uint64` and others of 64 bits    | Text: `request.passNumber + 1` is `"421"` for 42. Compute with `Number(...)`, and compare with text   |
| An enum                                    | Its name, or a number for a value that this contract lacks                                            |
| A timestamp, a duration                    | `"2026-12-14T08:30:00Z"`, and `"90s"`, which the type `duration` of `Params` refuses: take a `string` |
| `bytes`                                    | Base64                                                                                                |
| A field that isn't set                     | `0`, `""`, `false`, the enum's first name, `[]` or `{}`, so a missing `people` looks like 0           |
| The same, a message or a timestamp         | `null`, which an optional property of `Params` refuses: write `?? undefined`                          |
| The same, `optional` in proto3 or in oneof | `undefined`. The oneof's own name holds the name of the field that is set                             |

`metadata` has names in lower case, with text, or Base64 for a name that ends in `-bin`. A name that was sent twice gives one text, `"a, b"`, but one that ends in `-bin` a list. The caller's deadline, address and certificate aren't there: with `requireClientCert`, whoever has a certificate that `tlsCa` signed gets in, and the script can't tell one from another.

## Checking a call

**The listener only checks that the bytes are a message,** and a caller may leave out every field. So check what it can get wrong in a handler without a workflow, before the one that calls it, as above. What the `Params` of a workflow refuse is the script's mistake, and answered `INTERNAL`, not `INVALID_ARGUMENT`.

## The answer

- **A field of `body` that is `undefined`, `null` or left out is sent unset,** so the caller reads `0` or `""`. Nothing reports it.
- A field that the contract lacks, or a value of another type, such as a number for a `string`, gives `INTERNAL`. So `body = {{ workflow }}` needs a `Result` with the contract's fields and no `outcome`. An `int64` takes a number or text, and a timestamp a time with its zone, not a date.
- **An error is a `code`, a `message` and `metadata`.** The details of gRPC's richer error model can't be sent: `metadata` refuses names that start with `grpc-`, and values outside ASCII.

## What the listener answers itself

- **`INTERNAL`, with the message `Internal error`, for whatever fails:** a step, an expression here, or another system that doesn't answer. The route's responders don't run then, and the reason is only in the log.
- `INVALID_ARGUMENT` for bytes that aren't a message, and `UNIMPLEMENTED` for a method without a route.
- `RESOURCE_EXHAUSTED` for a message above `maxMessageSize`, 4 MiB, before any handler. Neither this nor a call of a service without a route is in the log. An answer has no limit here, but most callers refuse one above 4 MiB.

A responder beside `Routes` replaces one of the first three by its id, `internal`, `invalid-argument` or `unimplemented`. `Responder(internal)` answers every failure, mistakes in the script too, so give it a `message` with `{{ session.id }}`, which each log record of the call has, and its span. While telemetry is on, every span of the call's run holds the values of the listener's `Session`, each as `tessere.session.<name>`: keep credentials and personal data out of it. A `Telemetry` block puts values of your own on the call's span, as `tessere.telemetry.<name>`, such as `client = {{ metadata["x-client"] }}` below it, and a `Route` takes one for its own span, such as `order = {{ request.orderId }}`. Neither reads `vars`, `metadata.authorization` or metadata like it, which `validate` refuses. It may have another `code`, such as `UNAVAILABLE`, on which callers try again, and a `condition` that reads `request`.

gRPC's health service is on, asks for no key, and says `SERVING` while the service runs, also when its database is down. For `grpcurl` without the `.proto`, set `reflection = true`.

**Nothing here limits the time.** When a caller's deadline passes, it has its error, but the workflow runs to its end. A caller that tries again then does it twice, so let what a workflow changes depend on an id in the message.

## In tests

```tess
Test(quotes)
  Listener(@cable-cars)
    event
      method = "alpine.v1.CableCars/QuoteGroup"
      metadata = {{ fixtures.metadata }}
      // The caller's message: what it leaves out, the script reads as unset.
      body
        lineId = "ridge"
        direction = "DIRECTION_RETURN"
        people = 12
        // ...
        departure = "2026-12-14T09:30:00+01:00"
  Expect
    reply
      code = "OK"
      body
        // Text, since it is an int64.
        priceCents = "31320"
```

- Test each responder, and the empty message, an event without a `body`. A `body` that doesn't fit the contract fails the test, since no caller could send it.
- The `reply` has the `message` of an error, or a `body` with each field of the contract, read as in `request`: one that the script forgot is `0` or `""` there, so check each.
- No test sees the port, TLS, a deadline or the size of a message.
