---
description: >-
  Read it before you write a call of a SOAP service: its WSDL, the values of a message, telling its answers apart, also
  those that are neither a message nor a fault, what is tried again, credentials, and the mistakes that a test with a
  mock doesn't see.
---

# Calling a SOAP service

The connector stands directly in the root block, and any `ConnectorStep` may call it. `tessere export components --type SoapConnector` names its settings, and lists what a step sends and stores. With this one, a customs office books inspections at a container terminal:

```tess
SoapConnector(terminal)
  Config
    // The WSDL first, then each file that it imports, and that those do.
    wsdl = [%file("terminal.wsdl")%, %file("terminal.xsd")%]
    // The name of a wsdl:port, if the service has more than one.
    endpoint = "TerminalSoap12"
    // In place of the address in the WSDL.
    address = {{ config.terminal_url }}
    // For each attempt. It is 30 seconds without this.
    timeout = 5_000
    // Does no harm twice, so it may be tried again when its answer is lost.
    idempotent = ["FindContainer"]
    security
      usernameToken
        username = "customs"
        password = {{ config.terminal_password }}
```

- **Save the WSDL and all that it imports,** such as each `schemaLocation`, beside the script. Nothing is fetched, also not later, when the service changes.
- The service doesn't start if a schema, the `endpoint` or an operation of `idempotent` is missing. It does if the terminal is down.
- **What a WS-Policy in the WSDL asks for is neither done nor reported.** Read it, and the service's manual, for what to set: `usernameToken`, with `passwordType = "digest"` if it wants that, `timestamp`, `auth` for HTTP Basic, or `addressing = true` for WS-Addressing. A password as text needs an `https:` address: otherwise anyone on the way reads it, and only the log warns.
- There are no signatures or encryption of WS-Security, no NTLM or Kerberos, no MTOM or attachments, and no rpc/encoded. If the service needs one, tell the user.

## A call

```tess
Steps
  ConnectorStep(found)
    connector = @terminal
    options
      operation = "FindContainer"
      // What is in the FindContainer element.
      body
        number = {{ params.container }}

  // A fault is an answer, so the step didn't fail.
  HaltStep(unknown)
    condition = {{ state.found.fault?.name === "ContainerNotFound" }}
    resolver
      outcome = "unknown-container"

  // Any other fault, or an answer that isn't SOAP, such as a 401.
  HaltStep(unavailable)
    condition = {{ state.found.body === null }}
    resolver
      outcome = "unavailable"

  ConnectorStep(booked)
    connector = @terminal
    options
      operation = "BookInspection"
      body
        reference = {{ params.reference }}
        number = {{ params.container }}
        day = {{ params.day }}
        // An element that may repeat: a list, even of one.
        check
          - kind = "scan"
            // tonnes is an xs:decimal, and so a text.
            minutes = {{ Number(state.found.body.tonnes) > 20 ? 60 : 30 }}
        // Left out if there is none.
        note = {{ params.note }}
```

- **That `fault` is `null` doesn't say that the call worked.** A 401, a 404 or a redirect, which isn't followed, often isn't SOAP, and has neither a `fault` nor a `body`. So check `body`, after the faults that you tell apart. A one-way operation never has a `body`: check its `fault` and its `status`.
- A fault has a `name` if the WSDL declares it for the operation, and its `detail` is then a value, such as `fault.detail.nextDay`. The `detail` of any other is XML, as text.

## Values

A message is written and read by the names of its elements, without prefixes.

- **`xs:decimal`, `xs:long`, `xs:integer` and `xs:positiveInteger` come as text,** such as `"24.50"`: calculate with `Number(value)`, but keep a long id as it is. `xs:int` and `xs:double` are numbers. You may send a number for each of them, but not where the schema has a string.
- Dates are text, with or without a time zone, so a `Result` takes them as `string`.
- An element that may repeat comes as a list, `[]` if there is none, unless an `xs:choice` has another. Any other that is absent is `undefined`.
- An attribute is a key, as an element is. The text of an element that has attributes is its `$value`, and an `xs:anyType` is its XML, as text.
- **An operation whose element is empty, or holds only optional elements, needs no `body`:** the step sends the element empty. Without `body`, an element with a required one fails the step.
- `headers` are SOAP header blocks: one that the WSDL declares for the operation is a value, and any other its XML, as text. Put a declared one in the step, since in `Config` it fails the operations that don't have it.

## When the step fails

**The workflow fails with it, and no step can turn that into an `outcome`:**

- `SOAP_INVALID_REQUEST`: the WSDL doesn't have the operation, or the message doesn't fit it. Nothing was sent. **`validate` doesn't report it, nor does the start.**
- `SOAP_UNAVAILABLE`: no connection, a lost one, or a 502, 503 or 504 without a fault. If it couldn't connect, the connector tries twice more, and otherwise only what is `idempotent`.
- `SOAP_TIMEOUT`: never tried again, even if `idempotent`.
- `SOAP_INVALID_RESPONSE`: a 200 that isn't SOAP, or a message that lacks what the WSDL requires or has a value of another type. What the WSDL doesn't have is left out of `body` without an error.

After the last two, and a lost connection, the service may have done what you asked. So send an id that stays the same when the caller tries again, as `reference` here, if the operation takes one.

## In tests

```tess
Connector(@terminal)
  Call
    request
      operation = "BookInspection"
    response
      status = 500
      fault
        name = "DayIsFull"
        code = "Receiver"
        reason = "The day is full"
        detail
          nextDay = "2026-12-16"
```

- **A mock knows nothing of the WSDL.** It takes an operation, a key or a number that the connector refuses, and gives a `tonnes` that is a number if you write it so. Write decimals as text, and lists as lists.
- So run the script too. Even with nothing at the `address`, the log tells, in `call.failed`, whether the first request fits: `SOAP_INVALID_REQUEST`, with each problem, or `SOAP_UNAVAILABLE`. For the later ones, a stand-in server has to answer.
- Mock also an answer without `body` and `fault`, such as `status = 401` alone, and no answer, as an `error` with a `code`.
