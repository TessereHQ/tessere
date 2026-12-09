# @tessere/soap

What Tessere's SOAP listener and connector share: XML, WSDL and XML Schema, messages as values, envelopes and faults, WS-Security and WS-Addressing, the server and the client.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You don't normally use it directly: `@tessere/listener-soap` serves SOAP operations with it, and `@tessere/connector-soap` calls them with it. It provides no types to scripts.

> A draft: the design is in [the proposal](../../../docs/proposals/soap.md).

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/soap
```

Requires Node.js 24 or later. It speaks HTTP with Node.js's own `node:http` and `node:https`, and reads XML with [saxes](https://github.com/lddubeau/saxes), which is written in JavaScript, so it installs without a script. It depends on no HTTP library.

## What it holds

- **`readXml`** and **`writeXml`** read XML, as UTF-8, UTF-16 or ISO-8859-1, into a tree that keeps every namespace, prefix and text, and the bytes beside it, and write it as UTF-8. Reading refuses a document type declaration, so that no entity is ever expanded, processing instructions, and documents too deep or too large.
- **`readWsdl`** reads a WSDL 1.1, and the WSDLs and schemas it imports, given as texts, as `%file(...)%` reads them, into a `Contract`: its service's endpoints of SOAP 1.1 and 1.2 over HTTP, their operations, document/literal or rpc/literal, and their messages, header blocks, faults and actions. Imports are resolved among the files given, never fetched.
- **`XmlType`** reads a message's XML into a value, and writes a value as XML, by its schema: elements and attributes by their local names, lists for what repeats, `null` for `xsi:nil`, and `"$type"` for `xsi:type`. It refuses what doesn't fit, saying where, such as `body.item[0].quantity`, never with the value.
- **`readEnvelope`**, **`writeEnvelope`**, **`readFault`** and **`writeFault`** read and write SOAP 1.1's and 1.2's envelopes and faults alike, and **`checkMustUnderstand`** applies SOAP's processing model.
- **`IEnvelopeProcessor`s** read and write header blocks, in order: WS-Security's username token, as text or digest, and timestamp, and WS-Addressing 1.0.
- **`IMessageCodec`s** and **`IBodyCodec`s** carry messages by their media type, `text/xml` or `application/soap+xml`, and by their binding's style, document/literal or rpc/literal.
- **`SoapServer`** serves a contract's endpoints over HTTP or HTTPS: it checks each call's envelope, header blocks and message, dispatches it to its operation, answers it or its fault, publishes the WSDL, and stops letting the calls in progress finish.
- **`SoapClient`** calls an endpoint's operations, with an agent of its own that keeps connections open, TLS, timeouts, retries and HTTP authentication, and reads whatever the server answers.
- **`SoapError`** gives a failure one of the codes the components share, such as `SOAP_UNAVAILABLE`.

## License

[Apache-2.0](LICENSE)
