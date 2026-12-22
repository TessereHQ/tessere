---
description: >-
  Read it before you write a SOAP service from a WSDL: how its XML becomes values, and which types surprise, faults
  that a caller can act on, the mistakes that only a caller would see, username tokens, and how to test an operation.
---

# SOAP services

`tessere export components --type SoapListener` lists what the listener takes, and `--type SoapListener.Handler` and `.Responder` its parts. In this one, shipping agents declare goods to a port's customs office. In its WSDL, the element of the operation holds these:

```xml
<xs:element name="container" type="c:Container"/>
<xs:element name="arrival" type="xs:date"/>
<xs:element name="item" type="c:Item" maxOccurs="unbounded"/>
```

```tess
SoapListener(customs)
  Config
    port = {{ Number(config.port) }}
    // If it imports others, a list: the WSDL first, then each of them.
    wsdl = %file("customs.wsdl")%
  // ...
  Routes
    Route(declare)
      operation = "DeclareGoods"
      Handlers
        Handler(@known-agent)
        Handler(declare)
          Workflow(@declare-goods)
            params
              agent = {{ vars.agent }}
              container = {{ request.container }}
              arrival = {{ request.arrival }}
              // The item elements, always as a list.
              items = {{ request.item }}
          Responders
            Responder(not-in-tariff)
              condition = {{ workflow.outcome === "unknown-commodity" }}
              fault
                // As the wsdl:fault of the operation is called.
                name = "UnknownCommodity"
                code = "Sender"
                reason = "The tariff doesn't have all of the goods"
                // What is in the fault's element.
                detail
                  commodity = {{ workflow.unknown }}
            Responder(declared)
              body
                declaration = {{ workflow.declaration }}
                duty = {{ workflow.duty }}
```

## The contract

- **The WSDL comes first,** version 1.1 and document/literal or rpc/literal. If the user has none, write it. Nothing is fetched: save each schema that it imports, and list them all.
- **`validate` doesn't compare the script with the WSDL.** An `operation` that it doesn't have, or a schema that the list lacks, stops the service from starting, and fails each test of the listener. A wrong name in `request`, in a `body` or as the `name` of a `fault` shows only in a call that gets there.
- The service is at the path of the WSDL's `soap:address`, whose host and port don't count, or at `path`, and on a port that no other listener has. It answers SOAP 1.1 and 1.2 if the WSDL has a port for each, and `GET <path>?wsdl` only with `publishWsdl = true`.
- **There is no rpc/encoded, no MTOM or attachment, and no WS-Security signature or encryption.** What a WS-Policy in the WSDL asks for is neither done nor reported. If the contract needs one of these, tell the user.

## Values

`request` is what is in the operation's element, by names without prefixes. The `body` and the `detail` of an answer are written the same way.

- **An element that may repeat is a list,** even of one, and `[]` if none came, unless an `xs:choice` took another. Any other that is absent is `undefined`, and one with `xsi:nil` is `null`.
- **`xs:decimal`, `xs:long`, `xs:integer` and `xs:positiveInteger` are text,** such as `"1200.00"`: calculate with `Number(value)`. `xs:int`, `xs:short` and `xs:double` are numbers.
- **Take dates as `string` in `Params`.** `2026-12-14+01:00` is an `xs:date`, and a time without a zone an `xs:dateTime`, but the types `date` and `date-time` refuse them.
- An attribute is a key, as an element is. The text of an element that has attributes is its `$value`, and an `xs:anyType` is its XML, as text.
- `headers` has the SOAP header blocks by name: one that the WSDL declares for the operation is a value, and any other its XML. A call with one that is marked `mustUnderstand`, and that the WSDL doesn't declare, is refused. `httpHeaders` have names in lower case.

## What is checked, and when

**Before any handler runs, the message is checked against the WSDL,** with its patterns and enumerations, and one that doesn't fit gets a `"Sender"` fault. So there are no validators here, and `Params` should refuse nothing that the schema allows: that counts as the script's mistake, and gives a `"Receiver"` fault. For what a schema can't say, let the workflow give an `outcome`, and a responder a fault.

**The answer is checked after the workflow has run.** If it doesn't fit, the caller gets a `"Receiver"` fault for work that was done, and only the log says why, in `request.failed`:

- Write out the keys of `body`. With `body = {{ workflow }}`, a key that the WSDL doesn't have, such as `outcome`, spoils the answer, as a missing one does. `undefined` leaves out an optional element.
- A number is sent as a decimal with all of its digits, such as `0.30000000000000004`, so write `toFixed(2)`. Where the schema has a string, it doesn't fit.
- **A response element without content, or of optional elements only, needs no `body`:** the responder answers with it empty. For a one-way operation, which has no output, leave `body` out too. Its 202 waits for the workflow too.

A caller that stops waiting doesn't stop the workflow, and may call again. If that would do something twice, the message needs an id of the caller's own.

## Faults

- **Without `code = "Sender"`, a fault is a `"Receiver"`,** which says that the service failed. SOAP 1.1 callers get them as `"Client"` and `"Server"`. The HTTP status can't be chosen: it is 500, or 400 for a `"Sender"` in SOAP 1.2.
- One that the WSDL declares has its `name`, and the `detail` that its element needs. Any other has a `code` and a `reason`, and a `detail` only as XML, in a text.

The listener's own faults only say `The request message doesn't fit the operation`, or `The request could not be answered` for all that failed. These, beside `Routes`, give the caller something to go by:

```tess
Responders
  Responder(sender)
    fault
      reason = {{ `The call was refused: ${problems.join("; ")}` }}
  Responder(receiver)
    fault
      reason = {{ `Something went wrong. Give us this reference: ${session.id}` }}
```

`problems` name elements, such as `DeclareGoods/container: doesn't match the pattern of its type`, and not their values. Each log record of the call has the `session.id`, and so does its span. While telemetry is on, every span of the call's run holds the values of the listener's `Session`, each as `tessere.session.<name>`: keep credentials and personal data out of it. A `Telemetry` block puts values of your own on the call's span, as `tessere.telemetry.<name>`, such as `client = {{ httpHeaders["x-client"] }}` below it, and a `Route` takes one for its own span, such as `sku = {{ request.sku }}`. Neither reads `vars`, nor `httpHeaders.authorization` or a header like it, which `validate` refuses. A wrong path, method or media type, and a body above 4 MiB, get a plain HTTP error instead.

## Who is calling

**The listener reads a username token, and checks no password.** A handler beside `Routes` does, which runs only where a route names it, as `Handler(@known-agent)`:

```tess
Handlers
  Handler(known-agent)
    store
      agent = {{ security.usernameToken?.username }}
    Responders
      Responder(refused)
        condition = {{
          const token = security.usernameToken
          return !config.agents.some(({ name, password }) =>
            token?.username === name && token.password === password
          )
        }}
        fault
          code = "Sender"
          reason = "Send the username token of a known agent"
```

- Nothing reports a route that doesn't name it, so test each route without a token.
- A password that comes as a digest can't be checked, and is refused here. As text, it is readable on its way, so serve HTTPS, with `tlsCert` and `tlsKey`, or behind a gateway that does. The listener refuses a timestamp that has expired, but not a call without one.

## In tests

```tess
Listener(@customs)
  event
    operation = "DeclareGoods"
    // Without it, the version of the WSDL's first port.
    version = "1.2"
    body
      // ...
    security
      usernameToken
        username = "harbour-freight"
        password = "quay-7"
Expect
  reply
    status = 400
    fault
      name = "UnknownCommodity"
      code = "Sender"
```

- **Test each responder,** since only that shows whether its answer fits the WSDL. In a test of an answer without a fault, write `fault = null`.
- **A test can't send a message that the WSDL refuses:** the test fails, rather than get the `"Sender"` fault. For that, run the service and post an envelope with `curl`, as `text/xml`, or `application/soap+xml` for SOAP 1.2.
