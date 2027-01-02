# @tessere/connector-soap

SOAP connector component for Tessere: calls the operations of a SOAP service, as its WSDL declares them.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/soap.md).

## Usage

A `SoapConnector` calls one endpoint of a service, which its WSDL declares. Each `ConnectorStep` that uses it names the operation and gives the request message in its `options`:

```text
SoapConnector(crm)
  Config
    wsdl = %file("crm.wsdl")%
    endpoint = "CustomerServiceSoap12"
    address = {{ config.crm.address }}
    security
      usernameToken
        username = {{ config.crm.user }}
        password = {{ config.crm.password }}
        passwordType = "digest"

Workflow(get-customer)
  …
  Steps
    ConnectorStep(customer)
      connector = @crm
      options
        operation = "GetCustomer"
        body
          customerId = {{ params.customerId }}
```

The request message is written as a value, by the local names of its elements, and must fit the operation's input: a key its type doesn't have, or a value of the wrong kind, fails the step before anything is sent. The step stores the server's answer, whatever it is, as [The response](#the-response) says. A WSDL that imports schemas is given with them, `wsdl = [%file("crm.wsdl")%, %file("crm.xsd")%]`: imports are found by their namespaces, never fetched.

## The connector

| Entry                                    | Default  | Meaning                                                                                                                                 |
| ---------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `description`                            |          | A description                                                                                                                           |
| `Config.wsdl`                            |          | Required: the WSDL, `%file("crm.wsdl")%`, or a list of it and the WSDLs and schemas it imports                                          |
| `Config.service`                         |          | The WSDL's service, by name, when it has more than one                                                                                  |
| `Config.endpoint`                        |          | The service's port to call, by name, when it has more than one of SOAP over HTTP                                                        |
| `Config.address`                         |          | The URL to call, in place of the endpoint's `soap:address`. `https:` connects with TLS                                                  |
| `Config.headers`                         |          | SOAP header blocks for every call, by local name                                                                                        |
| `Config.httpHeaders`                     |          | HTTP headers for every call, by name                                                                                                    |
| `Config.security.usernameToken`          |          | A username token: `username`, `password`, and `passwordType`, `text`, the default, or `digest`                                          |
| `Config.security.timestamp`              |          | A timestamp, with `ttl`, milliseconds until it expires, 300000 if not given                                                             |
| `Config.auth`                            |          | HTTP authentication: `type`, `basic`, the only one for now, `username` and `password`                                                   |
| `Config.addressing`                      | `false`  | Whether each call carries WS-Addressing's headers, as WCF's `wsHttpBinding` needs                                                       |
| `Config.tlsCa`                           |          | The certificate of the authority to trust, in PEM                                                                                       |
| `Config.tlsCert`, `Config.tlsKey`        |          | The client's certificate and its key, in PEM, for a server that asks for one                                                            |
| `Config.serverName`                      |          | The name to check the server's certificate against, in place of the address's host                                                      |
| `Config.timeout`                         | `30000`  | Milliseconds each call may take                                                                                                         |
| `Config.retryCount`, `Config.retryDelay` | `2`, 200 | Retries of a call that got no answer, but never of one that times out, after `retryDelay` milliseconds, doubled for each retry after it |
| `Config.idempotent`                      | `[]`     | The operations safe to repeat, by name                                                                                                  |
| `Config.maxBodySize`                     | 16 MiB   | The largest response it reads, in bytes                                                                                                 |
| `Config.maxDepth`                        | `64`     | How deep a response may nest elements                                                                                                   |

## A step's options

| Field         | Meaning                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------- |
| `operation`   | Required: the name of an operation of the endpoint, such as `GetCustomer`                   |
| `body`        | The request message. The empty message if not given                                         |
| `headers`     | SOAP header blocks for this call, by local name, which replace the connector's of the names |
| `httpHeaders` | HTTP headers for this call, by name, which replace the connector's of those names           |
| `timeout`     | Milliseconds this call may take, in place of `Config.timeout`                               |

## The response

| `state.<step id>.` | What it holds                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| `status`           | The HTTP status, such as `200`, or `500` with a fault                                                     |
| `httpHeaders`      | The response's HTTP headers, by lower-case name                                                           |
| `headers`          | The response's SOAP header blocks, by local name, or `null` for an answer without an envelope             |
| `body`             | The response message, as a value, or `null` with a fault, for a one-way operation, or without an envelope |
| `fault`            | `null`, or the fault: `name`, `code`, `subcodes`, `reason`, `lang`, `role`, `node` and `detail`, as below |

A fault, such as `CustomerNotFound`, is the server's answer, as an HTTP response with status 404 is: it doesn't fail the step, so that the workflow decides what it means. Its `name` is that of the operation's fault whose element its detail holds, and its `detail` is then a value of that element; its `code` is `Sender`, `Receiver`, `MustUnderstand`, `VersionMismatch` or `DataEncodingUnknown`, by SOAP 1.2's names in both versions, so that SOAP 1.1's `Client` is `Sender`. Check `fault` where it matters:

```text
HaltStep(unknown_customer)
  condition = {{ state.customer.fault?.name === "CustomerNotFound" }}
  resolver = {{ ({ found: false, id: state.customer.fault.detail.customerId }) }}
```

An answer without an envelope, such as a proxy's `401` or a `404` in HTML, is stored too, with `headers`, `body` and `fault` `null`. Redirects are not followed. A call that gets no answer fails the step: `SOAP_UNAVAILABLE`, when the server can't be reached, the connection drops, or a proxy answers `502`, `503` or `504` without an envelope, after any retries; `SOAP_TIMEOUT`, when it takes longer than its `timeout`, which is never tried again; or `SOAP_CANCELLED`, when the service stops while it's going. So does an answer that can't be read, with `SOAP_INVALID_RESPONSE`, such as a `200` that isn't SOAP or a response that doesn't fit the WSDL.

## How calls are made

- **As the schema says.** A message is a value: elements and attributes by their local names, a list for an element that may repeat, `null` for `xsi:nil`, a text for `long`, `decimal` and dates, so that none loses its precision, and a number for `int` and `double`. A response's element or attribute that the schema doesn't declare is left out, since a server may add one in a later version.
- **Tried again only when safe.** A call that couldn't connect is tried again for any operation. One that may have reached the server is tried again only for an operation in `idempotent`, since WSDL can't say which are safe to repeat. A call that times out is never tried again, whatever `retryCount` and `idempotent` say.
- **With WS-Security and WS-Addressing.** Each attempt gets a fresh nonce, timestamp and message id.
- **With the trace.** With telemetry on, each call carries the trace of its step on, in its HTTP headers `traceparent` and `tracestate`.

A step that fails, fails with one of the codes `SOAP_INVALID_REQUEST`, `SOAP_INVALID_RESPONSE`, `SOAP_UNKNOWN`, or `SOAP_UNAVAILABLE`, `SOAP_TIMEOUT` and `SOAP_CANCELLED`, for a call that got no answer.

## Events

| Event            | Level | When                                                                         |
| ---------------- | ----- | ---------------------------------------------------------------------------- |
| `call.completed` | debug | The server answered a call, with the response, a fault, or an answer of HTTP |
| `call.retried`   | info  | A call got no answer, and is tried again                                     |
| `call.failed`    | warn  | A call got no answer, or its request couldn't be made, or its answer read    |

None holds a message, a header or a fault's detail.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/connector-soap
```

Requires Node.js 24 or later. It speaks HTTP with Node.js's own `node:http` and `node:https`, and depends on no HTTP library.

## License

[Apache-2.0](LICENSE)
