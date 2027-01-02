---
description: >-
  Read it before you write a step that calls a gRPC service: the .proto file, which neither validate nor a test reads,
  how int64, enums and times come back, which statuses the step stores and which fail it, retries and a server that
  restarts, and what a mock doesn't show.
---

# Calling a gRPC service

The connector stands directly in the root block, calls one service of a server, and any `ConnectorStep` may use it. `tessere export components --type GrpcConnector` lists its settings, what a step's `options` take, and what the step stores. The other system's `.proto` file lies beside the script. This is from that of an office that keeps the passes of a mountain railway:

```proto
service Passes {
  rpc FindPass(FindPassRequest) returns (Pass) {
    option idempotency_level = NO_SIDE_EFFECTS;
  }
  rpc ChargeRide(ChargeRideRequest) returns (Charge);
}
```

```tess
GrpcConnector(passes)
  Config
    // A host and a port, without a scheme.
    address = {{ config.passes_address }}
    // TLS is on unless this is false, as for a server on your own machine.
    tls = {{ config.passes_tls !== "false" }}
    proto = %file("passes.proto")%
    service = "alpine.v1.Passes"
    timeout = 5_000
    metadata
      authorization = "Bearer {{ config.passes_token }}"
```

```tess
Steps
  ConnectorStep(pass)
    connector = @passes
    options
      method = "FindPass"
      body
        passId = {{ params.pass }}

  HaltStep(unknown)
    condition = {{ state.pass.code === "NOT_FOUND" }}
    resolver
      outcome = "unknown-pass"

  // Any code but OK says nothing about the pass, and body is null.
  HaltStep(unavailable)
    condition = {{ state.pass.code !== "OK" }}
    resolver
      outcome = "unavailable"
  // ...
  ConnectorStep(charge)
    connector = @passes
    options
      method = "ChargeRide"
      body
        passId = {{ params.pass }}
        amountCents = {{ params.cents }}
        rideId = {{ params.ride }}

  DataStep(result)
    resolver = {{
      const { code, body } = state.charge
      if (code === "OK") {
        // An int64 is text.
        return { outcome: "charged", left: Number(body.balanceCents), at: body.chargedAt }
      }
      return { outcome: code === "FAILED_PRECONDITION" ? "too-little" : "unavailable" }
    }}
```

## The contract

**Neither `validate` nor a test with a mock reads the `.proto`.** Both pass with a method, a field or a `service` that it lacks:

- A wrong `service`, or a file that can't be read or lacks a type of another, stops the start. `proto` takes a list for a file that imports others; those of `google/protobuf/` are there already.
- A wrong method, field or type of a value fails the step, before anything is sent, with `GRPC_INVALID_REQUEST`.

So start the service once with `tessere run` and make it run each step. The first call needs no server: the event `call.failed` in the log names each field that is wrong, or says `GRPC_UNAVAILABLE` once the request fits. For the steps after it, a server has to answer.

`method` is its name alone, without the service. A streaming method can't be called. For another service of the same server, declare another connector.

## Values

- **Fields have their JSON names,** `passId` for `pass_id`, in what comes back too: `state.pass.body.pass_id` is `undefined`, and nothing reports it. In `body` both are taken.
- **An `int64` or `uint64` comes back as text:** `body.balanceCents + 1` is `"50001"` for 5000. It takes a number or text.
- An enum is its name, such as `"PASS_KIND_SEASON"`, or a number for a value that your copy of the contract lacks. A timestamp is `"2026-12-14T08:30:00Z"`, and takes no date without a time. A duration is `"90s"`, and bytes are Base64.
- A field that the server didn't set is `0`, `""`, `false`, `[]` or the enum's first name, and a message or a timestamp `null`. One that is `optional` in proto3 or in a oneof is `undefined`.
- **What you give as `undefined` or `null` is sent unset,** so that the server reads `0` or `""`. Nothing reports that either.

## What comes back

- **A status such as `NOT_FOUND` is an answer, and doesn't fail the step.** Check `code` before you read `body`, which is `null` for each but `OK`.
- **Of the statuses, only `UNAVAILABLE`, `DEADLINE_EXCEEDED` and `CANCELLED` fail the step,** and the workflow with it, also when the server itself answered so. So does an `OK` whose message can't be read as the method's response type, with `GRPC_INVALID_RESPONSE`. No step can turn either into an `outcome`: over HTTP, the client gets a 500.
- `UNIMPLEMENTED` is stored too, from a server that lacks the method. So is `RESOURCE_EXHAUSTED` for an answer above `maxMessageSize`, 4 MiB, although the server did its work. Of an error there are only `code`, `message` and `metadata`. The details of gRPC's richer error model are left out.

## When the server doesn't answer

- **Only a method that the `.proto` marks is tried again,** with `idempotency_level` `NO_SIDE_EFFECTS` or `IDEMPOTENT`, and only for `UNAVAILABLE`. If it doesn't say so of a method that is safe to repeat, add the option to your copy. A call of any other, such as the charge above, may have been done although it failed, so it needs an id that stays the same when the caller tries again.
- **By default, the retries bridge an absence of 600 ms.** For a server that takes longer to restart, raise `retryCount` or `retryDelay`, so that the delays, each twice the one before, add up to 2 seconds more than the restart takes: by then, the connector tries to connect only every 2 seconds or so, and calls fail at once in between.
- `timeout`, 30 seconds by default, holds for each attempt. When it has passed, the call isn't tried again.
- An `address` is `host:port`, never a URL: one with `http://` or `https://` keeps the service from starting. A wrong host or port, and TLS where the server has none, show only as `GRPC_UNAVAILABLE` at the first call. With `verify = true`, the service doesn't start then, nor while the server is down.

## In tests

```tess
Connector(@passes)
  Call(charge)
    times = 1
    // As the step writes it, without the connector's own metadata.
    request
      method = "ChargeRide"
      body
        passId = "p-12"
        amountCents = 1800
        rideId = "7f0c5a52-7c1e-4d64-9d2c-0b1a5a1f3c11"
    response
      body
        // Text, as an int64 comes.
        balanceCents = "3200"
```

- **A mock gives what you write, also what no server sends:** `balanceCents = 3200`, or `balance_cents`. Write each field of the `response` as the list above says, those that the server leaves unset too.
- Mock each `code` that the workflow tells apart, as `response`, and no answer as `error`, with a `message` and the `code` `GRPC_UNAVAILABLE`.
