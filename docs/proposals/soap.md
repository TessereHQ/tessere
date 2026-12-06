# Proposal: the SOAP listener and connector

Status: draft, 2026-12-06.

This proposal lets services serve and call [SOAP](https://www.w3.org/TR/soap12-part1/) operations, as a WSDL describes them. Enterprise systems still speak SOAP: ERPs, banks, insurers, government services, and many services written with WCF or JAX-WS. The two components are designed together, with a package they share, as the gRPC and GraphQL components are ([the gRPC proposal](grpc.md), [the GraphQL proposal](graphql.md)):

- `@tessere/listener-soap`, new, provides `SoapListener`, which serves the operations of a service that a WSDL declares, and runs a workflow or agent for each call.
- `@tessere/connector-soap`, new, provides `SoapConnector`, whose steps call the operations of a service that a WSDL declares.
- `@tessere/soap`, new, holds what both need: reading and writing XML, reading WSDL and XML Schema, turning messages into values and back, envelopes and faults, SOAP headers, WS-Security and WS-Addressing, and the HTTP server and client they run on.

They meet more of the SHOULD parts of LSN-006 and CONN-007, which ask the Standard Distribution for further listeners and connectors. Its phases are [#264](https://github.com/TessereHQ/tessere/issues/264), [#269](https://github.com/TessereHQ/tessere/issues/269), [#270](https://github.com/TessereHQ/tessere/issues/270) and [#271](https://github.com/TessereHQ/tessere/issues/271).

Some of what enterprise SOAP services use is left for later, with a ticket each: WS-Security's signatures and encryption ([#265](https://github.com/TessereHQ/tessere/issues/265)), MTOM attachments ([#266](https://github.com/TessereHQ/tessere/issues/266)), NTLM and Kerberos authentication ([#267](https://github.com/TessereHQ/tessere/issues/267)), and SOAP's rpc/encoded style ([#268](https://github.com/TessereHQ/tessere/issues/268)). The first version is designed so that each can be added without changing what a script already says (section 20).

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 24 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Which SOAP](#2-which-soap)
3. [Serving an operation](#3-serving-an-operation)
4. [What a call reads](#4-what-a-call-reads)
5. [Routes](#5-routes)
6. [Responding](#6-responding)
7. [When a call can't be answered](#7-when-a-call-cant-be-answered)
8. [The listener](#8-the-listener)
9. [Publishing the WSDL](#9-publishing-the-wsdl)
10. [Calling an operation](#10-calling-an-operation)
11. [What a step gives and gets](#11-what-a-step-gives-and-gets)
12. [The connector](#12-the-connector)
13. [WSDL and schemas](#13-wsdl-and-schemas)
14. [Messages as values](#14-messages-as-values)
15. [Headers, security and credentials](#15-headers-security-and-credentials)
16. [Tracing and metrics](#16-tracing-and-metrics)
17. [Debugging](#17-debugging)
18. [Testing scripts](#18-testing-scripts)
19. [How it works](#19-how-it-works)
20. [Designed for what comes later](#20-designed-for-what-comes-later)
21. [Alternatives considered](#21-alternatives-considered)
22. [Phases](#22-phases)
23. [Open questions](#23-open-questions)
24. [Accepting the proposal](#24-accepting-the-proposal)

## 1. Summary

A `SoapListener` serves the operations of one service of a WSDL on a port, over HTTP, in SOAP 1.1 or 1.2, as the service's bindings say. Each route serves one operation with its handlers, which run in order for each call, as an HTTP or gRPC route's do: a handler maps the request message, the call's SOAP headers and its security token to the parameters of a workflow or agent, runs it, and answers with the first of its responders whose condition holds, with a response message and headers, or with a fault, one the WSDL declares, with its typed detail, or one of SOAP's own. A call that isn't well-formed XML, isn't an envelope, names no operation, or whose message doesn't fit the WSDL, gets a fault before any workflow runs, which a script may replace. The listener checks WS-Security timestamps, reads username tokens, answers WS-Addressing, serves TLS, with client certificates, and can publish its WSDL.

A `SoapConnector` calls the operations of one endpoint of a WSDL's service. Each step names an operation and gives its request message and headers, and stores the server's answer, whatever it is: the response message, or the fault, with its detail typed by the WSDL when it names one of the operation's faults, so that the workflow decides what a fault such as `CustomerNotFound` means (CONN-009). Only a call that gets no answer fails the step. The connector adds WS-Security's username token and timestamp, WS-Addressing's headers and HTTP Basic authentication, connects with TLS, with a client certificate, and tries a call again only when it surely wasn't sent, or of an operation the script says is safe to repeat.

Both read the WSDL and its XML Schemas as data, with `%file(...)%`, when the service starts, and turn messages into values as the schemas' types say (section 14), so that a script reads `request.customerId`, never XML, prefixes or namespaces, and gets lists where an element may repeat and exact texts for decimals. A value that doesn't fit its type is refused, naming the element, rather than sent changed.

They run on Node.js's own `node:http` and `node:https`, with [saxes](https://github.com/lddubeau/saxes) to read XML: no HTTP library, and so none of the dependencies the usual SOAP packages bring, such as axios (section 21).

## 2. Which SOAP

| Part of SOAP                                           | Here                                                                                                                |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| SOAP 1.1 and SOAP 1.2, over HTTP                       | Served and called                                                                                                   |
| WSDL 1.1, with its SOAP 1.1 and SOAP 1.2 bindings      | Read                                                                                                                |
| document/literal, wrapped or bare; rpc/literal         | Served and called                                                                                                   |
| rpc/encoded, SOAP's section 5 encoding                 | Not yet: refused when the WSDL is read ([#268](https://github.com/TessereHQ/tessere/issues/268), section 20)        |
| Request-response and one-way operations                | Served and called                                                                                                   |
| Solicit-response and notification operations           | Not served or called: WSDL 1.1 declares them, but its SOAP binding over HTTP carries none                           |
| SOAP headers, `mustUnderstand`, faults declared or not | Served and called                                                                                                   |
| WS-Security: username token, text or digest, timestamp | Served and called                                                                                                   |
| WS-Security: X.509 signatures and encryption           | Not yet: a message that holds them is refused ([#265](https://github.com/TessereHQ/tessere/issues/265), section 20) |
| WS-Addressing 1.0, with anonymous replies              | Served and called                                                                                                   |
| MTOM/XOP and SOAP with Attachments                     | Not yet: answered `415` ([#266](https://github.com/TessereHQ/tessere/issues/266), section 20)                       |
| TLS and mutual TLS                                     | Served and called                                                                                                   |
| HTTP Basic                                             | Called; when served, a handler reads it (section 15)                                                                |
| NTLM and Kerberos (Negotiate)                          | Not yet, for the connector ([#267](https://github.com/TessereHQ/tessere/issues/267), section 20)                    |
| WSDL 2.0; SOAP over JMS or AMQP; WS-ReliableMessaging  | Not yet: open questions (section 23)                                                                                |
| WS-Policy                                              | Read past: its assertions are ignored                                                                               |

SOAP 1.1 and 1.2 differ in their envelope's namespace, their media type, `text/xml` and `application/soap+xml`, where the action goes, the names of their fault codes, and the HTTP status of a fault. The components hide the differences where they can: a script writes the same responders and reads the same faults for both (sections 6 and 11).

## 3. Serving an operation

```text
Project
  title = "Orders"

  Config
    soap
      port = %env(SOAP_PORT, "8080")%

  SoapListener(orders)
    Config
      port = {{ Number(config.soap.port) }}
      wsdl = [%file("orders.wsdl")%, %file("orders.xsd")%]
      service = "OrderService"

    Session
      messageId = {{ addressing?.messageId }}

    Handlers
      Handler(check-user)
        store
          username = {{ security.usernameToken?.username }}
          password = {{ security.usernameToken?.password }}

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
            // place-order checks the user, with a workflow it calls.
            Workflow(@place-order)
              params
                username = {{ vars.username }}
                password = {{ vars.password }}
                customerId = {{ request.customerId }}
                items = {{ request.item }}

            Responders
              Responder(not-authorized)
                condition = {{ !workflow.authorized }}
                fault
                  code = "Sender"
                  reason = "The username token could not be authenticated"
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
                  total = {{ workflow.total }}

      Route(get)
        operation = "GetOrder"

        Handlers
          Handler(@check-user)
          Handler
            Workflow(@get-order)
              params
                username = {{ vars.username }}
                password = {{ vars.password }}
                orderId = {{ request.orderId }}

            Responders
              Responder(missing)
                condition = {{ workflow.order === null }}
                fault
                  name = "OrderNotFound"
                  reason = "No such order"
                  detail
                    orderId = {{ request.orderId }}
              Responder(found)
                body
                  order = {{ workflow.order }}
```

with `orders.wsdl` beside the script, whose types are in `orders.xsd`:

```xml
<wsdl:definitions targetNamespace="urn:example:orders"
    xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
    xmlns:tns="urn:example:orders">
  <wsdl:types>
    <xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
      <xs:import namespace="urn:example:orders" schemaLocation="orders.xsd"/>
    </xs:schema>
  </wsdl:types>
  <wsdl:message name="PlaceOrderRequest"><wsdl:part name="parameters" element="tns:PlaceOrder"/></wsdl:message>
  <wsdl:message name="PlaceOrderResponse"><wsdl:part name="parameters" element="tns:PlaceOrderResponse"/></wsdl:message>
  <wsdl:message name="OutOfStock"><wsdl:part name="fault" element="tns:OutOfStock"/></wsdl:message>
  …
  <wsdl:portType name="Orders">
    <wsdl:operation name="PlaceOrder">
      <wsdl:input message="tns:PlaceOrderRequest"/>
      <wsdl:output message="tns:PlaceOrderResponse"/>
      <wsdl:fault name="OutOfStock" message="tns:OutOfStock"/>
    </wsdl:operation>
    …
  </wsdl:portType>
  <wsdl:binding name="OrdersSoap" type="tns:Orders">
    <soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
    …
  </wsdl:binding>
  <wsdl:service name="OrderService">
    <wsdl:port name="OrdersSoap" binding="tns:OrdersSoap">
      <soap:address location="http://localhost:8080/orders"/>
    </wsdl:port>
  </wsdl:service>
</wsdl:definitions>
```

`%file("orders.wsdl")%` reads the file as text when the service starts, relative to the script, inside the project root (DSL-052, DSL-123), so `tessere validate` reports a file that isn't there, and a bundle carries it (DSL-125). The listener serves the service at the path of its port's address, `/orders`.

## 4. What a call reads

Each call is handled in an execution of its own (LSN-007), with:

| Name          | Value                                                                                                                                                                                                                                                        |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `request`     | The request message, as a value (section 14): for a document/literal operation, the content of its body's element, such as `customerId` and `item` of `PlaceOrder`; for an rpc/literal one, its parts by name                                                |
| `headers`     | The SOAP header blocks, by their element's local name: those the binding declares for the operation as values of their types, and others as their XML, a text. A name given more than once is a list. WS-Security's and WS-Addressing's headers are not here |
| `httpHeaders` | The HTTP headers, by lower-case name: a text, or a list of texts for a header given more than once                                                                                                                                                           |
| `soap`        | The call: its `version`, `"1.1"` or `"1.2"`; its `action`, from `SOAPAction` or the media type's `action`, or `""`; and the `endpoint` and `operation` it was dispatched to                                                                                  |
| `security`    | What its WS-Security header holds (section 15): `usernameToken`, with `username`, `password`, `passwordType`, `text` or `digest`, `nonce` and `created`; and `timestamp`, with `created` and `expires`. Each is `null` when the call has none                |
| `addressing`  | Its WS-Addressing headers: `action`, `messageId`, `to`, `from`, `replyTo` and `relatesTo`; `null` when it has none                                                                                                                                           |
| `client`      | With TLS, the `certificate` the client showed, with `subject`, `issuer`, `serialNumber`, `fingerprint256`, `validFrom` and `validTo`, or `null` when it showed none; `null` without TLS                                                                      |

`Session` reads `config` and these; a route's handlers read `session` too, and `vars`, what the handlers before them kept with their `store`, and `workflow` or `agent`, the result of the handler's own call. A run never sees the XML, saxes' objects, or Node.js's request (LSN-008).

## 5. Routes

- **`operation`** is the operation a route serves, by its name in the WSDL's port type, such as `PlaceOrder`. It must be an operation of the endpoints the listener serves (section 8), which the listener checks when it starts, listing the operations it has when it is not one. Where two endpoints bind port types with an operation of the same name but different messages, the route names it as `<endpoint>/<operation>`.
- **One route per operation.** Two routes of the same operation are refused when the listener starts (LSN-003).
- **Dispatch.** A call is matched to its operation by the qualified name of its body's first element: for document/literal, the element of the operation's input part, which WS-I's Basic Profile requires to be unique to the operation; for rpc/literal, the operation's name in the namespace of its `soap:body`. Where two operations have the same element, the call's action tells them apart, and where that doesn't either, the WSDL is refused when the listener starts, naming both. A call whose action names another operation than its body is a `Sender` fault; an empty action, which SOAP 1.1 allows, is taken.
- **Operations without a route.** An operation of a served endpoint that no route serves is answered with a `Receiver` fault, `Not implemented`, in an execution, with `request.unmatched` (LSN-004), and named by `operation.unimplemented` when the listener starts. A body element that is no operation of the endpoint is a `Sender` fault, with `request.rejected`.
- **`mustUnderstand`.** A call with a header block marked `mustUnderstand` and meant for the listener, one without a role, or with SOAP's `next` or `ultimateReceiver` role, that the listener doesn't understand is answered with a `MustUnderstand` fault before any handler runs, as SOAP's processing model requires. The listener understands the header blocks the binding declares for the operation, WS-Security's (section 15) and WS-Addressing's. A block meant for another role is ignored.
- **Handlers.** A route's `Handlers`, of which it has at least one, run in order, as an HTTP or gRPC route's do (LHTTP-012). Each has at least one responder, calls at most one `Workflow(@id)` or `Agent(@id)`, keeps what its `store` gives in `vars`, and tries its responders (section 6). When none of the responders of a handler with a call answers, the call is answered with a `Receiver` fault, and the next handler doesn't run. A handler without a call answers with its responders alone, as for a stub, a fixed answer, or a check of the call's security token; when none of them answers, the next handler runs, and when no handler is left, the call is answered with a `Receiver` fault.
- **The listener's handlers**, in its `Handlers`, each with an id, run only where a route refers to one, as `Handler(@check-user)` (LHTTP-013), so that the routes check their calls the same way. They are the SOAP listener's own, with the HTTP listener's model and none of its code, as the gRPC listener's are. A SOAP handler has no validators: the WSDL's schemas check every request message.

## 6. Responding

A handler's `Responders` are tried in the order written, and the first whose `condition` holds, or that has none, answers (RSP-001):

| Attribute     | Value                                                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `condition`   | When it answers, evaluated with the execution's values. Without it, it always does                                                                                             |
| `body`        | The response message, which must fit the operation's output (section 14). Without it, the empty message, which the output must allow                                           |
| `headers`     | SOAP header blocks to send, by local name: those the binding declares for the operation's output as values of their types, and others as their XML, a text                     |
| `httpHeaders` | HTTP headers to send, by name. `Content-Type` and `Content-Length` are the listener's own                                                                                      |
| `fault`       | A fault, in place of the response message: `name`, `code`, `subcodes`, `reason`, `lang`, `role`, `node` and `detail`, as below. A responder with a `fault` can't have a `body` |

A `fault` has:

| Field      | Value                                                                                                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`     | One of the operation's faults in the WSDL, such as `OutOfStock`, whose `detail` must fit the fault's element. Without it, a fault the WSDL doesn't declare                                                                      |
| `code`     | `Sender` or `Receiver`, the default; SOAP 1.1's names, `Client` and `Server`, are taken too. Each is written in the version of the call: `Sender` as `soap:Client` in SOAP 1.1                                                  |
| `subcodes` | Qualified names, each `{namespace}local` or a local name in the WSDL's target namespace, outermost first: SOAP 1.2's `Subcode`s, and in SOAP 1.1 dotted onto the code, as SOAP 1.1 writes them, such as `Client.Authentication` |
| `reason`   | Required without `name`: the fault's text, SOAP 1.2's `Reason` and SOAP 1.1's `faultstring`. With `name`, the fault's name by default                                                                                           |
| `lang`     | The reason's language, `en` by default                                                                                                                                                                                          |
| `role`     | The role in which the fault arose, SOAP 1.1's `faultactor`. Usually left out                                                                                                                                                    |
| `node`     | SOAP 1.2's `Node`, left out of SOAP 1.1                                                                                                                                                                                         |
| `detail`   | With `name`, the fault's element as a value; without it, XML, a text, or nothing                                                                                                                                                |

- **A body, header or detail that doesn't fit**, such as an element its type doesn't have, or a text where it has a number, is the script's error: the call is answered with a `Receiver` fault, and `request.failed`, with the reason `response`, says what didn't fit, by the element's path.
- **One-way operations** have no output: a responder of one answers `202` with no body, and may give a `fault` instead.
- **WS-Addressing.** When the call carried WS-Addressing headers, the answer carries `wsa:Action`, the output's or the fault's action, and `wsa:RelatesTo`, the call's `messageId`, which WS-Addressing requires, without the script asking.
- **Listener-level responders** whose id names a fault the listener gives itself replace it, as the HTTP and gRPC listeners' do (LHTTP-015): `sender`, `receiver`, `not-implemented`, `must-understand` and `version-mismatch`. They read `problems`, what was wrong with the call, the texts of `request.rejected`, so that a script can put them in its fault's `detail`, which the listener's own faults don't. One whose `condition` doesn't hold leaves the listener's own fault. One that fails, or whose answer doesn't fit, is the script's error: the call is answered with the plain `Receiver` fault, and `request.failed` names the responder. A handler reuses any responder of the listener, as `Responder(@unauthenticated)`.

## 7. When a call can't be answered

The HTTP status of a fault is the binding's: `500` for every fault in SOAP 1.1, as WS-I's Basic Profile says (R1126), and in SOAP 1.2 `400` for a `Sender` fault and `500` for the others, as SOAP 1.2's HTTP binding says.

| Answer                              | When                                                                                                                                                                                                                                                                                    | Event               |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `VersionMismatch` fault             | The envelope's namespace isn't SOAP 1.1's or 1.2's, or isn't that of the endpoints served at the path. In SOAP 1.2, with an `env:Upgrade` header block that names the versions served                                                                                                   | `request.rejected`  |
| `MustUnderstand` fault              | A header block it must understand, and doesn't (section 5)                                                                                                                                                                                                                              | `request.rejected`  |
| `Sender` fault                      | The body isn't well-formed XML, holds a document type declaration or a processing instruction, nests deeper than `maxDepth`, or isn't an envelope; it names no operation, or an action of another; a message, header or the security header doesn't fit, or is refused (section 15)     | `request.rejected`  |
| `Receiver` fault, `Not implemented` | No route serves the operation (LSN-004)                                                                                                                                                                                                                                                 | `request.unmatched` |
| `Receiver` fault                    | A handler's parameters can't be mapped, or its workflow or agent rejects them, mistakes in the script (LSN-009); a workflow or agent failed; a handler's `store` failed; no handler answers; a responder failed, or gave a message that doesn't fit; or a fault the script didn't cause | `request.failed`    |
| `404`                               | A request to a path it doesn't serve                                                                                                                                                                                                                                                    | `request.unmatched` |
| `405`                               | A method other than `POST`, with `Allow: POST`, or `Allow: GET, POST` while it publishes its WSDL (section 9)                                                                                                                                                                           | `request.rejected`  |
| `413`                               | A body larger than `maxBodySize`                                                                                                                                                                                                                                                        | `request.rejected`  |
| `415`                               | A media type that isn't that of a version it serves at the path, such as `multipart/related` of MTOM, which isn't served yet                                                                                                                                                            | `request.rejected`  |

- **The listener's own faults** have a reason that names only what went wrong, such as `The request message doesn't fit the operation`, never a value or an error of the run, which go to the log (RSP-002). The `problems` of a `Sender` fault, which name the elements by their path, are in `request.rejected` and in the scope of the responder that replaces the fault, not in the fault.
- **`404` to `415`** are answered as HTTP, with a short text, since a call that gets them may not be SOAP at all.
- **A call whose client goes away** before it is answered ends as `request.cancelled`: the run goes on to its end, since a run can't be cancelled yet (WF-007), but nothing is sent.

## 8. The listener

| Setting             | Default   | Meaning                                                                                                                                                                                    |
| ------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `port`              |           | Required: the port to listen on                                                                                                                                                            |
| `host`              | `0.0.0.0` | The address to listen on                                                                                                                                                                   |
| `wsdl`              |           | Required: the text of the WSDL and of the schemas it imports, one or a list, each read with `%file(...)%` (section 13)                                                                     |
| `service`           |           | The WSDL's service to serve, by name. Required when the WSDL has more than one                                                                                                             |
| `path`              |           | The path to serve every endpoint at, in place of the paths of their addresses                                                                                                              |
| `drainTimeout`      | `10000`   | Milliseconds the calls in progress get to finish when the service stops                                                                                                                    |
| `maxBodySize`       | 4 MiB     | The largest body it reads, in bytes. A larger one is answered `413`                                                                                                                        |
| `maxDepth`          | `64`      | How deep a message may nest elements. A deeper one is a `Sender` fault                                                                                                                     |
| `publishWsdl`       | `false`   | Whether it answers `GET <path>?wsdl` with its WSDL (section 9)                                                                                                                             |
| `publicUrl`         |           | The URL the published WSDL gives as the service's address, such as `https://api.example.com`, for a listener behind a proxy. Without it, the scheme and `Host` of the request for the WSDL |
| `clockSkew`         | `300000`  | Milliseconds a WS-Security timestamp's times may be off from the listener's clock (section 15)                                                                                             |
| `tlsCert`, `tlsKey` |           | Its certificate chain and key, in PEM, to serve HTTPS. Without them, it serves HTTP                                                                                                        |
| `tlsCa`             |           | The authority whose client certificates it takes, in PEM, with `requireClientCert`                                                                                                         |
| `requireClientCert` | `false`   | Whether a client must show a certificate that `tlsCa` signed: mutual TLS                                                                                                                   |

- **Endpoints.** The listener serves the endpoints, the WSDL's ports, of its service whose binding is SOAP 1.1 or 1.2 over HTTP, each at the path of its `soap:address`, whose host and port are ignored, or all at `path`. A service often has an endpoint of each version, as WCF's and JAX-WS's WSDLs do: both are served, at their paths, or at one, where a call's media type, `text/xml` or `application/soap+xml`, tells them apart. Two endpoints of the same version at one path are refused when the listener starts, unless they bind the same port type. Endpoints of other bindings, such as HTTP GET or SOAP over JMS, are ignored.
- **Starting** (LSN-001). The WSDL and its schemas are read, and the routes checked against them, when the listener is built, so that a file that can't be read, a binding it doesn't support yet, or a route's operation that isn't one of the endpoints', stops the service from starting, naming the listener, the route, and for the WSDL the file, by its place in a list, and the line. `start` resolves once the listener accepts calls, and fails, naming the address, when it can't listen.
- **Stopping** (LSN-002). `stop` takes no more calls, answers those that arrive meanwhile with `Connection: close`, lets those in progress finish, for up to `drainTimeout`, after which it closes their connections, with a warning, and closes, as the HTTP and GraphQL listeners do.
- **Workers.** Its connections are HTTP's, which the cluster module gives to one worker each: the manifest declares `workers: all`, as the HTTP listener's does (the [workers proposal](workers.md)).
- **Events**, none of which holds a message, a header, a password or a fault's detail, and none of whose fields is public, since no client follows a run (RSP-004):

| Event                     | Level | When                                                                    | Data                                                                                                                                                                                                                          |
| ------------------------- | ----- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`        | warn  | The session mapping failed                                              | `route`, `operation`, `error`                                                                                                                                                                                                 |
| `request.received`        | debug | A route took the call, before its handlers run                          | `route`, `endpoint`, `operation`, `version`                                                                                                                                                                                   |
| `request.completed`       | info  | A handler's responder answered                                          | `route`, `endpoint`, `operation`, `version`, `handler`, `workflow` or `agent`, `responder`, `status`, `fault`, the fault's code if it gave one, `duration`                                                                    |
| `request.unmatched`       | info  | No route serves the operation, or the path is another                   | `operation` or `path`, `responder`, `status`, `duration`                                                                                                                                                                      |
| `request.rejected`        | info  | A `Sender`, `MustUnderstand` or `VersionMismatch` fault, `405` to `415` | `reason`: `method`, `media-type`, `size`, `xml`, `envelope`, `version`, `must-understand`, `operation`, `action`, `message`, `header`, `security` or `addressing`; `problems`, `operation`, `responder`, `status`, `duration` |
| `request.failed`          | error | A `Receiver` fault of its own, but `Not implemented`                    | `route`, `operation`, `handler`, `workflow` or `agent`, `status`, `duration`; `reason`: `mapping`, `parameters`, `workflow`, `agent`, `store`, `responder`, `response` or `internal`; `error` or `problems`                   |
| `request.cancelled`       | info  | The client went away before the answer                                  | `route`, `operation`, `handler`, `workflow` or `agent`, `duration`                                                                                                                                                            |
| `operation.unimplemented` | warn  | When it starts, for each operation of a served endpoint without a route | `endpoint`, `operation`                                                                                                                                                                                                       |
| `wsdl.served`             | debug | The WSDL or a schema it imports was published (section 9)               | `document`, `status`, `duration`                                                                                                                                                                                              |

Each call that reaches the listener ends in exactly one of `request.completed`, `request.unmatched`, `request.rejected`, `request.failed`, `request.cancelled` and `wsdl.served`. The `problems` of `request.rejected` name what was wrong, and where, such as `PlaceOrder/item[2]/quantity: not an int`, never a value the call holds.

## 9. Publishing the WSDL

SOAP's clients, such as .NET's `svcutil`, Java's `wsimport` and SoapUI, often read a service's WSDL from the service itself, at `?wsdl`. With `publishWsdl`, the listener answers:

- **`GET <path>?wsdl`** with its WSDL, as `text/xml`, holding only the service it serves, whose endpoints' `soap:address` give `publicUrl`, or the request's scheme and `Host`, with the endpoint's path.
- **`GET <path>?wsdl=<n>`** and **`GET <path>?xsd=<n>`** with the further files of its `wsdl` list, by their place in it, which the WSDL's `wsdl:import` and `xs:import` name in place of the locations they had, so that a client finds them all at the service.

It is off by default, as the gRPC listener's reflection is, since it shows the service's contract to whoever can reach it, and a team that shares its WSDL with its clients has the file. A `GET` of anything else is answered `405`.

## 10. Calling an operation

```text
SoapConnector(crm)
  Config
    wsdl = %file("crm.wsdl")%
    service = "CustomerService"
    endpoint = "CustomerServiceSoap12"
    address = {{ config.crm.address }}
    timeout = 10000
    security
      usernameToken
        username = {{ config.crm.user }}
        password = {{ config.crm.password }}
        passwordType = "digest"
      timestamp
        ttl = 300000

Workflow(get-customer)
  …
  Steps
    ConnectorStep(customer)
      connector = @crm
      options
        operation = "GetCustomer"
        body
          customerId = {{ params.customerId }}
        headers
          CorrelationId = {{ params.requestId }}
```

with `crm.address` and `crm.password` in the project's `Config`, the password from a secret, `%secret(CRM_PASSWORD)%` (CONN-004). A step reads only `config`, `params` and `state`, so a workflow that hands on its caller's message id takes it as a parameter. The workflow then reads `state.customer.fault`, which is `null` when the server answered with the response, such as `state.customer.body.GetCustomerResult`, and else names the fault, such as `state.customer.fault.name === "CustomerNotFound"`.

## 11. What a step gives and gets

The connector declares its request (CONN-008). Each field may be an expression evaluated when the step runs:

| Field         | Value                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `operation`   | Required: the name of an operation of the connector's endpoint, such as `GetCustomer`                                                                   |
| `body`        | The request message, which must fit the operation's input (section 14). Without it, the empty message, which the input must allow                       |
| `headers`     | SOAP header blocks for this call, by local name, added to the connector's, whose names it replaces: those the binding declares as values, others as XML |
| `httpHeaders` | HTTP headers for this call, by name, added to the connector's, whose names it replaces                                                                  |
| `timeout`     | Milliseconds this call may take, in place of the connector's `timeout`                                                                                  |

A step stores the server's answer, whatever it is (CONN-009): `{ status, httpHeaders, headers, body, fault }`:

| Field         | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`      | The HTTP status, such as `200`, or `500` with a fault                                                                                                                                                                                                                                                                                                                                                                                                            |
| `httpHeaders` | The response's HTTP headers, as the listener reads them (section 4)                                                                                                                                                                                                                                                                                                                                                                                              |
| `headers`     | The response's SOAP header blocks, as the listener reads a call's                                                                                                                                                                                                                                                                                                                                                                                                |
| `body`        | The response message, as a value, or `null` with a fault, for a one-way operation, or for an answer without an envelope                                                                                                                                                                                                                                                                                                                                          |
| `fault`       | `null`, or the fault: its `name`, that of the operation's fault whose element its detail holds, or `null`; its `code`, by SOAP 1.2's names for both versions, `Sender`, `Receiver`, `MustUnderstand`, `VersionMismatch` or `DataEncodingUnknown`, or `{namespace}local` for one of the service's own; its `subcodes`, `reason`, `lang`, `role` and `node`; and its `detail`, as a value of the fault's element with a `name`, and else as XML, a text, or `null` |

- **Answers of HTTP.** A response without an envelope, of a status other than `2xx`, such as a proxy's `401` or `404` in HTML, is stored as an answer: its `status` and `httpHeaders`, with `headers`, `body` and `fault` `null`, so that the workflow decides what a `401` means. A `502`, `503` or `504` without an envelope is taken as no answer, as gRPC's `UNAVAILABLE` is: the service behind the proxy can't be reached. A `2xx` without an envelope can't be read, but for a one-way operation's `200` or `202` without a body, which WS-I's Basic Profile allows.
- **Redirects** are not followed: SOAP posts, and a redirected post may not be one the client meant. A `3xx` is stored as an answer of HTTP.

## 12. The connector

| Setting                      | Default    | Meaning                                                                                                                                                                 |
| ---------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wsdl`                       |            | Required: the text of the WSDL and of the schemas it imports, one or a list (section 13)                                                                                |
| `service`                    |            | The WSDL's service, by name. Required when the WSDL has more than one                                                                                                   |
| `endpoint`                   |            | The service's port to call, by name, which says the SOAP version and the binding. Required when the service has more than one of SOAP over HTTP                         |
| `address`                    |            | The URL to call, in place of the endpoint's `soap:address`, which a WSDL often gives for another environment. `https:` connects with TLS                                |
| `headers`                    |            | SOAP header blocks for every call, by local name, as a step's `headers`                                                                                                 |
| `httpHeaders`                |            | HTTP headers for every call, by name                                                                                                                                    |
| `security`                   |            | WS-Security for every call: `usernameToken`, with `username`, `password` and `passwordType`, `text`, the default, or `digest`; and `timestamp`, with `ttl` (section 15) |
| `auth`                       |            | HTTP authentication: `type`, `basic` for now (section 20), with `username` and `password`                                                                               |
| `addressing`                 | `false`    | Whether each call carries WS-Addressing's headers: `wsa:Action`, `wsa:MessageID`, `wsa:To` and an anonymous `wsa:ReplyTo`, as WCF's `wsHttpBinding` requires            |
| `tlsCa`, `tlsCert`, `tlsKey` |            | The authority to trust, in PEM; and the client's certificate and key, for a server that asks for one                                                                    |
| `serverName`                 |            | The name to check the server's certificate against, in place of the address's host                                                                                      |
| `timeout`                    | `30000`    | Milliseconds each call may take                                                                                                                                         |
| `retryCount`, `retryDelay`   | `2`, `200` | Retries of a call that got no answer, after `retryDelay` milliseconds, doubled for each, as below                                                                       |
| `idempotent`                 | `[]`       | The operations safe to repeat, by name                                                                                                                                  |
| `maxBodySize`                | 16 MiB     | The largest response it reads, in bytes                                                                                                                                 |
| `maxDepth`                   | `64`       | How deep a response may nest elements                                                                                                                                   |

- **Outcomes.** A step completes when the server answers, with the response or a fault, as an HTTP connector's does whatever the HTTP status (CONN-009): a fault, such as `CustomerNotFound`, is an outcome the workflow decides about, with a condition on `fault`, or in its result's resolver, and a route maps that result to an answer of its own ([OQ-12](../../SPEC.md#oq-12-workflow-outcomes-and-errors)). Only a call that gets no answer fails the step, with a `SoapError`: `SOAP_UNAVAILABLE`, when the server can't be reached, the connection drops, or a proxy answers `502`, `503` or `504` without an envelope, after any retries; `SOAP_TIMEOUT`, when the call takes longer than its timeout; and `SOAP_CANCELLED`, when the connector closes.
- **Retries** (CONN-003). WSDL 1.1 has no way to say that an operation is safe to repeat, as a `.proto` does. A call that surely wasn't sent, because the connection was refused, the name didn't resolve or TLS failed, is tried again for any operation. A call that may have reached the server, whose connection dropped or whose proxy answered `502`, `503` or `504`, is tried again only for an operation named in `idempotent`. Each attempt has its own timeout, and its own WS-Security nonce, timestamp and WS-Addressing message id.
- **Connections** are kept open between calls, in a pool of the connector's own, and not opened when the service starts, so that a service whose dependency starts later still starts. Closing (CONN-005) closes them, and ends the calls still going with `SOAP_CANCELLED`.
- **Events**: `call.completed` (debug), for a call the server answered, with `operation`, `status`, `fault`, its code if it gave one, and `duration`, and `attempts` after a retry; `call.retried` (info), with `operation`, `attempt` and `error`; `call.failed` (warn), for one that got no answer, or that couldn't be made or read, with `operation`, `code`, `error` and `duration`. None holds a message, a header or a fault's detail.

The codes of `SoapError`, which the listener shares for a WSDL it can't read:

| Code                    | When                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SOAP_INVALID_REQUEST`  | The step's `options` aren't a call it can make: no such operation, or a body or header that doesn't fit                                                                                                                                    |
| `SOAP_INVALID_RESPONSE` | The response can't be read: not well-formed XML, a document type declaration, larger than `maxBodySize` or deeper than `maxDepth`, not an envelope of the endpoint's version, a message or detail that doesn't fit, or a `2xx` without one |
| `SOAP_INVALID_WSDL`     | The WSDL or a schema can't be read, its names don't resolve, or it uses what isn't supported yet, such as rpc/encoded, naming it                                                                                                           |
| `SOAP_UNAVAILABLE`      | The call got no answer, after any retries                                                                                                                                                                                                  |
| `SOAP_TIMEOUT`          | The call took longer than its timeout                                                                                                                                                                                                      |
| `SOAP_CANCELLED`        | The connector closed while the call was going                                                                                                                                                                                              |
| `SOAP_UNKNOWN`          | Anything else, with its cause                                                                                                                                                                                                              |

## 13. WSDL and schemas

- **`wsdl`** is the text of the WSDL and of the XML Schemas it imports, one or a list, which a script reads with `%file("orders.wsdl")%`, so that the files are the project's, checked and bundled as any other file it reads: `wsdl = [%file("orders.wsdl")%, %file("orders.xsd")%]`. The first is the WSDL, whose service is served or called; the others are WSDLs it imports, or schemas.
- **Imports by namespace.** A `wsdl:import`, an `xs:import` or an `xs:include` is resolved by its namespace among the files given, not by its location: every file of the list is read, and the schemas of one target namespace are one schema, inline in a WSDL's `types` or in a file of their own, as WCF's WSDLs spread them. A schema without a target namespace takes that of the schema that includes it. A namespace that none of the files declares is an error that names it, when one of its types is used. XML Schema's own namespace, XML's, for `xml:lang`, and SOAP's are always there, as Protocol Buffers' own files are for gRPC.
- **Never fetched.** A location, such as `http://partner.example.com/types.xsd`, is never fetched: a service that reads its contract from the network when it starts depends on another service to start, may be led to fetch what it shouldn't, and isn't the same on every start. A WSDL that a server publishes is saved into the project once, with its imports.
- **Read once.** The files are read when the service starts, and what they declare is fixed until it stops.
- **What is read.** WSDL 1.1's `types`, `message`, `portType`, `binding` with its SOAP 1.1 and 1.2 extensions, and `service`. Of XML Schema, what WSDLs use: elements, attributes and their groups, complex types with `sequence`, `choice` and `all`, extension and restriction, simple types with their facets, `list` and `union`, `nillable`, `xs:any` and `xs:anyAttribute`. `xs:redefine`, `xs:override` and substitution groups are refused, naming them; identity constraints, `key`, `keyref` and `unique`, are ignored. A pattern facet is checked as a regular expression of XML Schema, which differs from JavaScript's; one that can't be translated is left unchecked, with a warning when the service starts.
- **Validation.** `tessere validate` checks that `wsdl` is text, and that the files exist, but not the operations a route or step names, nor the fields of a `body`, since the DSL doesn't read WSDLs. A route's operation is checked when the service starts, and a step's operation, and each message, when it is sent. Checking them when a script is validated is an open question, as it is for gRPC, OpenAPI and GraphQL.

## 14. Messages as values

A message is a value as its schema's types say, so that what a script reads and writes holds no XML, and is the same whatever prefixes a client or a server chose:

| XML Schema                                                                                    | Value                                                                                                                          |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| An element of a complex type                                                                  | An object, by the local names of its child elements and attributes. The namespaces are the schema's, so a prefix is never seen |
| An element that may repeat, `maxOccurs` above 1                                               | A list, always, even of one, and `[]` when there is none                                                                       |
| An optional element, `minOccurs="0"`, that isn't there                                        | Left out                                                                                                                       |
| `xsi:nil="true"`, of a `nillable` element                                                     | `null`                                                                                                                         |
| An attribute                                                                                  | A key of its local name, as an element's; one whose name an element of the same type has too is `"@name"`                      |
| Simple content with attributes, such as `<amount currency="EUR">12.50</amount>`               | An object of the attributes and `"$value"`: `{ currency: "EUR", "$value": "12.50" }`                                           |
| A `choice`                                                                                    | Only the chosen element's key                                                                                                  |
| `string`, `normalizedString`, `token`, `anyURI`, `language`, `ID`, `IDREF`, `NMTOKEN` and kin | A text                                                                                                                         |
| `boolean`                                                                                     | A boolean. `1` and `0` are read too                                                                                            |
| `int`, `short`, `byte`, `unsignedInt`, `unsignedShort`, `unsignedByte`                        | A number. A whole number in a text is read too                                                                                 |
| `long`, `unsignedLong`, `integer` and its other kinds, such as `nonNegativeInteger`           | A text, such as `"9007199254740993"`, since a number can't hold every one. A whole number is read too                          |
| `decimal`                                                                                     | A text, such as `"12.50"`, exactly as written, since a number would change an amount of money. A number is read too            |
| `float`, `double`                                                                             | A number, or `"NaN"`, `"INF"` and `"-INF"`                                                                                     |
| `dateTime`, `date`, `time`, `duration`, `gYear` and kin                                       | A text in its type's form, checked, as written                                                                                 |
| `base64Binary`, `hexBinary`                                                                   | Its Base64, its hex                                                                                                            |
| `QName`                                                                                       | A text, `{namespace}local`                                                                                                     |
| An enumeration                                                                                | One of its values, a text                                                                                                      |
| `xs:list`                                                                                     | A list                                                                                                                         |
| A type derived by extension, given with `xsi:type`                                            | Its fields, the base's first, and `"$type"`, the derived type's local name, or `{namespace}local` where that isn't enough      |
| `xs:any`, `anyType`, mixed content                                                            | Its XML, a text                                                                                                                |

- **Writing** follows the schema: the elements in the order the type declares, whatever the order of the object's keys; the namespaces and the qualified and unqualified names as the schema's `elementFormDefault` and `attributeFormDefault` say; and `xsi:type` for a value with `"$type"`. It refuses what doesn't fit, naming its path, such as `body.item[1].quantity`: a key the type doesn't have, a value of the wrong kind, a number out of its type's range, a text its facets refuse, two keys of one `choice`, a required element missing, or XML text that isn't well-formed. `null` writes `xsi:nil` for a `nillable` element and leaves out an optional one.
- **Reading by the listener** refuses what doesn't fit its operation, as writing does: the contract is the service's own, and a call that doesn't keep it gets a `Sender` fault that names where.
- **Reading by the connector** refuses a value of the wrong kind or a required element missing, with `SOAP_INVALID_RESPONSE`, but leaves out an element or an attribute the schema doesn't declare: the contract is the server's, and a server that adds an optional element to its answers in a later version shouldn't stop the services that call it. Whether to offer a strict mode is an open question.
- **Text** is read as XML says: entities and character references resolved, `CDATA` as text, whitespace kept, but where the type collapses it, as for numbers. Messages are read in UTF-8, UTF-16 or ISO-8859-1, as their media type or XML declaration says, and written in UTF-8.

## 15. Headers, security and credentials

- **SOAP headers.** A header block that the binding declares for the operation's input or output, as a `soap:header` of a message part, is a value of the part's element, read and written as a message is; any other is its XML, a text, written as given once it is checked to be well-formed. The connector's and the step's `headers` give the header blocks of a call, the listener's `headers` those of the call it answers, and a responder's those of its answer.
- **The WS-Security header**, OASIS's `wsse:Security`, is read and written by the components, not by the script:
  - **Username token.** The connector adds one with `security.usernameToken`: the password as text, which only TLS protects, or, with `passwordType = "digest"`, its digest with a fresh nonce and time, as WS-Security's username token profile says. The listener reads it into `security.usernameToken`, with the password as it came: the text, or the digest, its nonce and time, so that a workflow checks it against its users. Checking a digest needs the password, which only the workflow can get; how the listener could help with that, and keep the nonces it has seen, is an open question.
  - **Timestamp.** The connector adds one with `security.timestamp`, created now and expiring after `ttl` milliseconds. The listener refuses a call whose timestamp expired more than `clockSkew` ago, or is created more than `clockSkew` from now, with a `Sender` fault whose subcode is WS-Security's `wsse:MessageExpired`, and gives the timestamp in `security.timestamp`.
  - **Signatures, encryption and binary tokens.** Until they are supported (section 20), the listener refuses a security header that holds a `ds:Signature`, an `xenc:EncryptedKey` or `EncryptedData`, or a `wsse:BinarySecurityToken`, with a `Sender` fault whose subcode is `wsse:UnsupportedSecurityToken`, whether or not it is marked `mustUnderstand`, so that a client that signs never believes its signature was checked. The connector reads past such a header in a response: it checks no signature of a server until signatures are supported.
- **WS-Addressing**, 1.0, of the W3C's namespace, `http://www.w3.org/2005/08/addressing`. The listener reads a call's headers into `addressing`, answers with `wsa:Action` and `wsa:RelatesTo`, and refuses a `wsa:ReplyTo` or `wsa:FaultTo` that isn't anonymous, since it answers only on the call's own connection, with a `Sender` fault whose subcode is `wsa:OnlyAnonymousAddressSupported`. The connector adds them with `addressing`, its action the operation's `soapAction` or the one WS-Addressing's rules give.
- **HTTP authentication.** The connector sends `auth`'s Basic credentials on every call. The listener leaves it to the script: a handler reads `httpHeaders.authorization`.
- **TLS of the listener**: `tlsCert` and `tlsKey` together, `tlsCa` with `requireClientCert`, all in PEM, with the gRPC listener's names: the certificates usually from files, `%file("certs/server.pem")%`, and the key from a secret, `%secret(SOAP_TLS_KEY)%` in the project's `Config`. With `requireClientCert`, a handler reads the client's certificate in `client.certificate`, as B2B services that know their partners by their certificates do.
- **TLS of the connector**: an `https:` address, which checks the server's certificate and its name, with `tlsCa` for a private authority, `tlsCert` and `tlsKey` for a server that asks for a client certificate, and `serverName` where the address isn't the name in the certificate, with the gRPC connector's names. Over `http:`, a password, of `auth` or of a username token, goes unencrypted, which the connector writes as a warning to the system log when it starts, as the AMQP and Kafka components warn of a password sent so.
- **Secrets** never appear in an event, a log or a fault (NFR-002): a password is masked wherever it goes, and the debugger shows it masked (section 17).
- **XML's own attacks.** A message with a document type declaration is refused, as SOAP forbids one, so no entity of its own is ever expanded, and nothing outside the message is read; neither are processing instructions taken. Depth and size are limited by `maxDepth` and `maxBodySize`.

## 16. Tracing and metrics

OpenTelemetry has conventions for RPC, which name gRPC, Java RMI, WCF and others, but not SOAP: the components follow them, with `soap` as `rpc.system`, which the conventions allow for a system they don't list, and the HTTP status that SOAP's faults have.

- **The listener's span**, `<service>/<operation>`, such as `OrderService/PlaceOrder`, of kind `server`, continues the trace of the call's `traceparent` and `tracestate` HTTP headers. It has `rpc.system` `soap`, `rpc.service`, the WSDL's service, `rpc.method`, the operation, `http.response.status_code`, `server.port`, `tessere.soap.version`, `tessere.soap.fault`, the fault's code when it answered with one, `tessere.route.id`, `tessere.handler.id`, that of the handler that answered, and `tessere.session.id`. It fails for a `Receiver` fault, the server's own, with the code as `error.type`; a `Sender` fault is the client's to handle.
- **The connector's span**, the same name, of kind `client`, writes its trace into the call's HTTP headers, as `traceparent` and `tracestate`, which take the place of a step's of those names. It has `rpc.system`, `rpc.service`, `rpc.method`, `http.response.status_code`, `server.address`, `server.port`, `tessere.soap.version` and `tessere.soap.fault`, and fails for any fault, as OpenTelemetry's conventions for a client's spans say, though the step stores a fault as an answer.
- **Metrics**: `rpc.server.call.duration` of the listener's calls, with `rpc.system`, `rpc.service`, `rpc.method` and `error.type`; `rpc.client.call.duration` of each attempt of the connector's, with the same, and `server.address` and `server.port`.

## 17. Debugging

- **The listener** reports its debug points (CORE-011, DBG-011) through its handle, `$debug`, with the HTTP and gRPC listeners' points, since it has their model. Each call a route takes is a frame of its own, `Route(id)`, at the route, the first of its execution, whose thread is named after the operation, as `OrderService/PlaceOrder`. A workflow or an agent that a handler calls runs in the same execution, so its frames are held by the route's. A call of an operation no route serves has no frame, and reports nothing, as a request no HTTP route takes.

| Point     | At                                                                                                                                                                                                                  | Exposes                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `event`   | The route, once its message is read, before its handlers                                                                                                                                                            | `request`, `headers`, `httpHeaders`, `soap`, `security`, `addressing` and `client`                                                      |
| `call`    | The handler's `Workflow` or `Agent`, once its parameters are mapped, before it is called                                                                                                                            | What the call's expressions read, the call's names above, `session`, `vars` and the results before it, and its `params`                 |
| `reply`   | The responder that answers, or the route for an answer of the listener's own, once it is checked, before it is sent                                                                                                 | What the responder's expressions read, and the `response`: its `status`, its `body` or its `fault`, its `headers` and its `httpHeaders` |
| `failure` | Where a failure of the script is first reported: a call's mapping, or its parameters that what it calls rejects; a handler's `store`; a responder, whose expression fails or whose answer doesn't fit the operation | What the definition's expressions read, the `params` that were rejected, and the `error`                                                |

- **Breakpoints** go on routes, the calls of handlers and responders, whose types take `$source`, as the gRPC listener's do. A breakpoint on a route pauses at its event, and at the reply of an answer of the listener's own; one on a responder, at the reply it gives.
- **A message that can't be read** has no event point: its reply, the `Sender` fault, at the route or at the responder that replaces it, exposes the call's `httpHeaders` and `soap`, and the `request.rejected` event, in the debug console (DBG-017), its problems.
- **Masking.** The listener shows the username token's `password` as `‹sensitive›`, as though a schema marked it so (DBG-014), and `httpHeaders.authorization` too; the session shows the values of the script's secrets as `‹secret›` wherever they appear (NFR-002).
- **While a call is paused,** the listener goes on answering the others, and the client goes on waiting, until its own timeout, which SOAP doesn't send. A client that gives up and closes its connection cancels the call meanwhile: it goes on to its end when it is resumed, and its reply, noted `not sent: the call was cancelled`, isn't sent. A paused call's WS-Security timestamp may expire meanwhile, which isn't checked again. Stopping the listener gives a paused call the drain timeout, after which it is cancelled too.
- **The connector** reports no debug points of its own: its calls are reported by the code that makes them, a workflow's `ConnectorStep` (WF-040) and an agent's tools, in a frame named after the connector as scripts write it, such as `SoapConnector(crm)`, with a point before the operation, `call`, exposing the `request`, and one after it, `response`, exposing the `response`, or the `error` of a call that failed. It masks nothing in what the points expose, since its credentials are in its `Config`, which the points don't expose, and its manifest marks nothing `sensitive`. While an execution is paused at one of these points, the connector is not in the middle of a call for it: its open connections stay in its pool, where a server may close them, which the next call notices and opens another.

## 18. Testing scripts

A test sends the listener one call, as the HTTP and gRPC listeners take one, and gets its answer:

| `event`                                                                                                                                                                                                                              | `reply`                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `operation`, of an endpoint it serves; `version`, of an endpoint it serves, by default the first; `body`, the request message as a value, checked against its type; `headers`; `httpHeaders`; `security` and `addressing`, as values | `status`; `body`, the response message, or `null`; `fault`, as a step stores one; `headers`; `httpHeaders` |

Nothing listens, so no port is needed, and the test writes no XML: the listener writes its envelope from the event, and reads its answer back into the reply, so that what the test checks went through the same reading and writing as a call. A mock of the connector answers its `request` with a `response` of `status`, `200` if not given, `body`, `fault`, `headers` and `httpHeaders`, checked against what the connector declares (TEST-009).

## 19. How it works

- **`@tessere/soap`** holds:
  - `readXml` and `writeXml`, which read a message's bytes into a tree of elements, with their namespaces, their prefixes, every namespace declaration and every text, and write one back, escaping what XML needs. Reading refuses a document type declaration and processing instructions, and stops at `maxDepth` and `maxBodySize`. It decodes the bytes first, by their byte order mark, media type or XML declaration, and keeps them with the tree;
  - `readWsdl`, which reads the WSDL and its schemas into a `Contract`: its services, their endpoints, each with its SOAP version, binding style and address, and their operations, each with its input, output and faults, its header parts, its action, and the element it is dispatched by;
  - `XmlType`, compiled from the schemas, whose `read` and `write` turn an element into a value and back, as section 14 says, giving every problem with its path;
  - `readEnvelope` and `writeEnvelope`, for SOAP 1.1 and 1.2, and `SoapFault`, which reads and writes the faults of both;
  - the `EnvelopeProcessor`s, which run in order on every message, in and out: `UsernameToken`, `Timestamp` and `Addressing`, which read and write their headers, and say which header blocks they understand;
  - the `BodyCodec`s, `document/literal` and `rpc/literal`, which turn a message's body into its parts and back, and the `MessageCodec`s, which turn a request's bytes and media type into a message and back, `text/xml` and `application/soap+xml`;
  - `SoapServer`, on `node:http` or `node:https`, which reads requests up to `maxBodySize`, dispatches them, publishes the WSDL, and drains its connections when it stops, as the GraphQL listener's server does; and `SoapClient`, on `node:http` or `node:https` with an agent that keeps connections open, its TLS settings checked as `@tessere/grpc`'s are, with timeouts, retries and an `HttpAuth`, `BasicAuth` for now;
  - `SoapError` and its codes.
- **Not the HTTP listener and connector.** The SOAP components depend on neither, as the gRPC and GraphQL listeners don't: a SOAP endpoint is one path at which a call's body says its operation, where the HTTP listener routes by method and path, and answers its own errors in JSON; and the HTTP connector calls with `fetch`, which has no settings for a client's certificate and can't keep a connection for an authentication of several legs (section 20).
- **One dependency.** saxes, under ISC, and the one package it depends on, xmlchars, under MIT, are JavaScript without native code and without install scripts, which GPL-3.0 code may use. saxes is strict where SOAP needs it: it checks that a document is well-formed and its namespaces are declared, which sax, from which it was forked, doesn't. Its last release was in 2021, and jsdom still depends on it. Only `readXml` uses it, so that it can be replaced, by another parser or one of Tessere's own, without anything else changing. The components bring no HTTP library: no axios, which the `soap` package depends on, and no undici.
- **Unit tests** (NFR-017) run against servers and clients of the test's own, with XML written in the tests (NFR-018): `@tessere/soap`'s tests read and write messages, WSDLs and schemas, including envelopes as .NET and Java write them, with their prefixes; the connector's call a `node:http` server in the test, on a free port, which answers each test's XML as it says, so that the connector reads XML it didn't write; the listener's are called by a `SoapClient`, and by plain posts of XML, over a real port, and with `inject`. `packages/qa` runs both end to end, the connector calling the listener, in both versions, with a username token, a timestamp and faults (NFR-019).

## 20. Designed for what comes later

Four parts of SOAP that enterprise services use are left for later, each with a ticket of its own. The first version builds the place each fits into, so that adding one adds settings, and changes neither what a script already says nor the components' other code.

### X.509 signatures and encryption

WS-Security's signatures, of XML Signature, and its encryption, of XML Encryption, with certificates, as banks and government services ask for: [#265](https://github.com/TessereHQ/tessere/issues/265).

- **Processors.** WS-Security is a set of `EnvelopeProcessor`s, run in order on each message, in and out. A signature is one more, which runs after the timestamp's processor on the way out and before it on the way in, and references the parts it signs, the body and the timestamp, by their `wsu:Id`, which the processors that write them can give.
- **The message as it came.** A signature is checked over the canonical form of the parts it signs, Exclusive XML Canonicalization, which needs the message as it came. `readXml` keeps every namespace declaration, prefix and text of the tree, and the bytes beside it, so that the form can be computed from either.
- **Settings.** The connector's `security` gains `signature` and `encryption`, with a certificate and a key in PEM, as `tlsCert` and `tlsKey` are; the listener gains the certificates it trusts, and `security` in scope says what was signed and by whom.
- **What changes until then:** nothing a script sees. The listener refuses a signed or encrypted message (section 15), rather than take it without checking it.
- **The library is the ticket's question.** [xml-crypto](https://github.com/node-saml/xml-crypto), on @xmldom/xmldom, is what most of JavaScript uses; it had two critical flaws in 2025 that let a changed message pass its check, [CVE-2025-29774](https://nvd.nist.gov/vuln/detail/CVE-2025-29774) and [CVE-2025-29775](https://nvd.nist.gov/vuln/detail/CVE-2025-29775). Canonicalization of Tessere's own, on `readXml`'s tree, with Node.js's `crypto` for the rest, is the other way.

### MTOM and attachments

MTOM, with XOP, carries binary content, such as documents and images, as parts of a `multipart/related` message beside the envelope, rather than as Base64 inside it; SOAP with Attachments is the older form: [#266](https://github.com/TessereHQ/tessere/issues/266).

- **Message codecs.** A request's bytes become a message through the `MessageCodec` its media type picks. MTOM's reads the MIME parts and puts each `xop:Include` back as the Base64 of the part it names, before any type reads the message; writing does the opposite.
- **The values don't change.** `base64Binary` is a Base64 text (section 14), whether it came inside the envelope or as a part, so that a script reads the same either way.
- **Settings.** An `mtom` setting of the connector, and of the listener for its answers, says when to send content as parts, from what size.
- **What changes until then:** the listener answers `multipart/related` with `415`, and the connector takes such a response as `SOAP_INVALID_RESPONSE`, naming MTOM.
- **Streaming** a large part, rather than holding it in memory as a value, is a question of its own.

### NTLM and Kerberos

Windows-integrated authentication, of services on IIS, with WCF, that know their callers by their Windows accounts, for the connector: [#267](https://github.com/TessereHQ/tessere/issues/267).

- **A transport of the connector's own.** NTLM authenticates a connection, not a request: its three legs must go over one connection, which then carries the calls. `SoapClient` runs on `node:http` and `node:https` with an agent of its own, which can hold a connection for a handshake; `fetch` can't, since it picks the connection of each request itself.
- **`HttpAuth`.** An authentication answers a `401`'s challenge, with as many legs as it needs, on the same connection. `BasicAuth` is the first; `NtlmAuth` and `NegotiateAuth` would be the next. `auth`'s `type` gains `ntlm`, with a `domain` and a `workstation`, and `negotiate`.
- **The cost is the ticket's question.** NTLM's hashes, MD4 among them, are not in OpenSSL 3's default provider, which Node.js uses, so they need code of their own; Kerberos needs GSS-API, usually a native library, which costs what [the Kafka proposal](kafka.md) says a native client costs.

### rpc/encoded

SOAP's own encoding, of its section 5, which WS-I's Basic Profile forbids, but older services, of Axis 1 and early .NET, still use: [#268](https://github.com/TessereHQ/tessere/issues/268).

- **Body codecs.** A body becomes its parts through the `BodyCodec` of its binding's style and use. rpc/encoded is a third: `soapenc:Array` with its `arrayType` as a list, references by `href` and `id`, and `xsi:type` on every value.
- **The values don't change.** An encoded message is a value as section 14 says, so that a script doesn't see whether a service is encoded.
- **What changes until then:** a binding with `use="encoded"` is refused when the WSDL is read, naming the operation, with `SOAP_INVALID_WSDL`. SOAP's encoding namespace is already among those always there (section 13), so that WSDLs that import it for their literal types are read.

## 21. Alternatives considered

- **[soap](https://www.npmjs.com/package/soap)**, the most used SOAP package of JavaScript. Its version 1.14 depends on axios, axios-ntlm and follow-redirects, which it calls on its user's behalf; its `httpClient` option replaces the client it calls, but axios is still installed with it. It also maps XML to values by its own conventions, which don't check against the schema, and can fetch a WSDL and its imports from the network when it starts.
- **[strong-soap](https://www.npmjs.com/package/strong-soap)**, LoopBack's. Its version 6 depends on `@cypress/request`, httpntlm, node-rsa, an older xml-crypto, lodash and strong-globalize.
- **[fast-xml-parser](https://github.com/NaturalIntelligence/fast-xml-parser)**, which keeps an element's prefix rather than its namespace, while SOAP lets each client choose its prefixes, so that the components would resolve namespaces themselves; it had a flaw in 2026 that let entities expand without limit, [CVE-2026-26278](https://nvd.nist.gov/vuln/detail/cve-2026-26278).
- **[@xmldom/xmldom](https://github.com/xmldom/xmldom)**, a DOM, which holds more than the components need, and has had advisories of its own. It may come back with signatures, should xml-crypto be chosen (section 20).
- **An XML parser of Tessere's own.** No dependency, but every case of well-formedness, and every attack on a parser, would be Tessere's to get right. saxes is kept behind `readXml`, so that this stays open.
- **XML Schema validation by libxml2, compiled to WebAssembly**, such as xmllint-wasm and libxml2-wasm. It checks all of XML Schema, but is a large binary, and checks only: the components still need a model of the types to turn messages into values, which checks them as it does.
- **Generated code**, as .NET's `svcutil` and Java's `wsimport` make from a WSDL. It needs a build step and a compiler, which a script that is run as it is written doesn't have, as the gRPC proposal says of `protoc`.
- **The HTTP listener, as the OpenAPI listener builds on it.** Its routes are matched by method and path, while a SOAP endpoint is one path, whose calls the body tells apart, and its own errors are JSON.
- **The HTTP connector, as the OpenAPI and GraphQL connectors build on it.** It calls with `fetch`, which takes no client certificate, and can't keep a connection for NTLM.
- **A WSDL from a URL**, the service's `?wsdl`, rather than a file. Not every server publishes it, often not in production, the script couldn't be read without the server, and a service would fetch from the network when it starts (section 13). It is an open question for a WSDL that changes often.

## 22. Phases

| Phase                                                                                  | Contents                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The shared package ([#264](https://github.com/TessereHQ/tessere/issues/264))        | `@tessere/soap`: XML, WSDL and schemas, values, envelopes and faults, the username token, timestamp and addressing processors, `SoapServer` and `SoapClient`                                                           |
| 2. The connector ([#269](https://github.com/TessereHQ/tessere/issues/269))             | `SoapConnector`, with its tests against a server of their own                                                                                                                                                          |
| 3. The listener ([#270](https://github.com/TessereHQ/tessere/issues/270))              | `SoapListener`, its routes, handlers and responders, its faults, publishing its WSDL, and TLS, with its tests against a client of their own                                                                            |
| 4. Distribution and examples ([#271](https://github.com/TessereHQ/tessere/issues/271)) | The Standard Distribution and `packages/qa` include both; `examples/hello-soap`; the reference, user guide and testing guide; the logger SPEC's events; the root SPEC's package table and its paragraphs on the drafts |
| Later                                                                                  | Section 20's tickets, #265 to #268, and section 23                                                                                                                                                                     |

## 23. Open questions

- **WSDL 2.0**, which few services use, and which names its ports endpoints, as the components already do.
- **A WSDL from a URL**, read when the service starts, for a contract that changes often (section 21).
- **Checking operations and bodies when a script is validated**, which would need the DSL to read WSDLs, as for gRPC, OpenAPI and GraphQL.
- **A WSDL written from the script**, code first, from the listener's routes and the schemas of the workflows they call, for a team that has no WSDL yet.
- **Checking a username token's digest**, and keeping the nonces the listener has seen, so that a token can't be sent twice.
- **WS-Addressing's older namespace**, of 2004, which older WCF and WSE clients use, and **replies that aren't anonymous**, sent to a `ReplyTo` later, as asynchronous services do.
- **WS-Policy**, such as turning `addressing` on where the WSDL's policy asks for it.
- **SOAP over JMS or AMQP**, which some enterprise services use.
- **Answering a one-way operation before its workflow ends** (RSP-003), as `202` says it was only accepted.
- **Typed `xs:any`**, substitution groups, `xs:redefine` and `xs:override`.
- **A strict mode of the connector's reading**, which refuses elements the schema doesn't declare.
- **An HTTP proxy for the connector**, which enterprise networks often require for calls out.
- **Health and readiness** (CONN-006, RT-006), from whether an endpoint answers.
- **Several services in one listener**, of one WSDL or several.
- **Large messages**, read and written as streams rather than values.

## 24. Accepting the proposal

Accepting it would add requirement sections to the SPECs of `@tessere/soap` (`SOAP-`), `@tessere/listener-soap` (`LSOAP-`) and `@tessere/connector-soap` (`CSOAP-`), from sections 4 to 18; and add the three packages to the package table of 1.4. LSN-006 and CONN-007 would name the components among what the Standard Distribution includes. DSL-092's scopes gain the SOAP listener's, with `request`, `headers`, `httpHeaders`, `soap`, `security`, `addressing` and `client` beside `session`, `workflow`, `agent` and `vars`; Appendix B gains SOAP among the protocols that carry the trace, and the logger SPEC the components' events. The open questions of section 23 become open questions of the specification; section 20's parts stay tickets of their own.
