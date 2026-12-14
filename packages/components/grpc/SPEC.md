# @tessere/grpc specification

This document specifies `@tessere/grpc`, the package that the gRPC listener and the gRPC connector share. It is part of the Tessere specification. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The design is in [the gRPC proposal](../../../docs/proposals/grpc.md), a draft. Its requirements get ids, under the prefix `GRPC-`, when it is accepted; until then, this document describes what is implemented. The package provides no types to scripts: what it does shows through the [listener](../listener-grpc/SPEC.md) and the [connector](../connector-grpc/SPEC.md).

## 1. The libraries (`Libraries`)

- **Which.** [grpc-js](https://github.com/grpc/grpc-node/tree/master/packages/grpc-js) 1.14, gRPC's implementation in JavaScript, on Node.js's own `http2`; [protobuf.js](https://github.com/protobufjs/protobuf.js) 7, which reads `.proto` files and encodes and decodes messages; [proto-loader](https://github.com/grpc/grpc-node/tree/master/packages/proto-loader), only to describe the services to reflection; and gRPC's [reflection](https://github.com/grpc/grpc-node/tree/master/packages/grpc-reflection) service. All are written in JavaScript, under the Apache 2.0 or BSD licenses. None needs its install script: protobuf.js's only checks the versions of optional dependencies, and the root `package.json` doesn't run it.
- **Loading.** They are CommonJS modules, loaded with `require` through `createRequire`.
- **Types.** No declaration the package publishes holds a type of the libraries', but `ProtoSchema.root` and `MessageType.type`, protobuf.js's objects, which the package's own modules use.
- **Their log.** grpc-js writes its own errors to the console. The package turns that off, since the components log only through their logger, unless `GRPC_VERBOSITY` is set, with which an operator asks grpc-js for its log.

## 2. Schemas (`Protos`)

`loadProtos(proto, what)` reads the `.proto` files of a component into a `ProtoSchema`. Its errors start with `what`, the component, such as `GrpcConnector 'inventory'`, and have the code `GRPC_INVALID_PROTO`.

- **`proto`** is the text of a `.proto` file, or a list of at least one, as `%file(...)%` reads a file; anything else is refused. Each text is parsed with protobuf.js, keeping the fields' names as written. An `import` is resolved by the types it names, not by the file it names, so the files' names don't matter. Protocol Buffers' own files, such as `google/protobuf/timestamp.proto`, are always there.
- **Failures.** A text that can't be parsed names the file, by its place in a list, with protobuf.js's error, which gives the line. A type that resolves to none of the files' types, such as one of a file it imports that `proto` doesn't hold, asks for every file it imports.
- **Services.** The schema holds each service of the files, at any depth, by its full name, such as `shop.v1.Orders`, and each of its methods: its full name, `shop.v1.Orders/PlaceOrder`; its path in HTTP/2, `/shop.v1.Orders/PlaceOrder`; its kind, `unary`, `server-streaming`, `client-streaming` or `bidi-streaming`; its request and response types, as `MessageType`s; and whether it is `idempotent`, which its option `idempotency_level` says with `IDEMPOTENT` or `NO_SIDE_EFFECTS`.
- **Finding.** `method` finds a method by its full name, with or without a first `/`, and `service` a service by its name. One the files don't declare fails, listing those they do.

## 3. Messages as values (`Values`)

A `MessageType` encodes values as messages of its type, and decodes messages into values, as [Protocol Buffers' JSON mapping for proto3](https://protobuf.dev/programming-guides/json/) has them, strictly:

- **Fields** are named by their JSON name: their option `json_name`, or their name in lower camel case, such as `customerId` for `customer_id`. Writing takes the name as the `.proto` writes it too, but not both names of one field.
- **Reading** gives every field: one that isn't set as its default, `0`, `""`, `false`, its enum's first value, `[]` or `{}`, and a message that isn't set as `null`. A field of a `oneof`, or one marked `optional`, is given only when it is set, and a `oneof` gives the JSON name of its field that is set under its own name in lower camel case, such as `payment: "card"`, which writing takes too, when it names one of its fields.
- **Scalars.** A 64-bit integer is read as a text, so that none loses its precision, and written from a text of its digits or a number that is a safe integer. A float or a double is a number, or `"NaN"`, `"Infinity"` or `"-Infinity"`, and is written from a text of a number too. Bytes are Base64, written in its standard or URL-safe alphabet. An enum's value is its name; a number that names none of its values is read as the number, and written when it is an int32.
- **Maps** are objects, whose keys are texts, also those of integers and booleans.
- **Well-known types** take their JSON form: `Timestamp` a time in RFC 3339, such as `"2026-12-02T10:00:00Z"`, read with 0, 3, 6 or 9 digits of fractions, from the year 1 to 9999, and written from any offset; `Duration` seconds, such as `"1.5s"`; `Struct`, `Value` and `ListValue` any JSON value; a wrapper, such as `StringValue`, the value it wraps, or `null`; `Empty` `{}`; and `FieldMask` its paths in lower camel case, with commas between them. `Any` is the message it is, `{ typeUrl, value }`, its value in Base64.
- **Writing refuses**, with a `ValueError` that lists every problem, each with the path of its value, such as `body.items[0].quantity`, and what it is, such as `a text`, never the value: a field the type doesn't have; a value of the wrong kind; an integer out of its type's range, or a float out of a float's; bytes that aren't Base64; a name that isn't one of the enum's, listing up to ten that are; two fields of one `oneof`; `null` in a list or as a map's value; and a time or a duration out of its range or not in its form. `null` for a field leaves it unset, but for a `Value`, where it is JSON's `null`. Nothing undefined is written: `undefined` and `null` as the whole value are the empty message.
- **Reading refuses**, with a `ValueError`, bytes that aren't a message of the type, and a time or a duration out of its range.

## 4. Metadata (`Metadata`)

- **Reading** (`readMetadata`) gives a call's metadata by lower-case name: a text, or a list of texts for a name given more than once. A binary value, whose name ends in `-bin`, is its bytes in Base64. gRPC's own, whose names start with `grpc-` or `:`, and HTTP's `content-type`, `te`, `user-agent`, `host`, `connection`, `transfer-encoding` and `date`, are left out.
- **Writing** (`writeMetadata`) checks an object of names and values. A name is letters, digits, `-`, `_` and `.`, and is written in lower case; one that reading leaves out, gRPC's own or HTTP's, is refused, since gRPC sets it. A value is a text, a number or a boolean, as its text, or a list of them, in printable ASCII; under a name that ends in `-bin`, bytes in Base64. `null` and `undefined` leave the name out. Every problem is in one `ValueError`, each naming where it is, such as `metadata.x-tenant`.
- **Merging** (`mergeMetadata`): the names of the later metadata replace those of the earlier. `metadataValues` gives checked metadata as reading gives it.

## 5. Status codes (`Status`)

`STATUS_NAMES` holds gRPC's seventeen status codes, by name, in the order of their numbers, from `OK`, 0, to `UNAUTHENTICATED`, 16. `statusName` gives a number's name, and `UNKNOWN` for a number gRPC doesn't define; `statusCode` gives a name's number. `isServerFault` holds for the statuses OpenTelemetry's conventions for RPC count as the server's errors: `UNKNOWN`, `DEADLINE_EXCEEDED`, `UNIMPLEMENTED`, `INTERNAL`, `UNAVAILABLE` and `DATA_LOSS`.

## 6. Serving (`Server`, `Health`)

`GrpcServer` serves methods for the listener, which never sees grpc-js's objects.

- **Settings.** `maxMessageSize`, 4 MiB if not given, is the largest request message it takes: a larger one is answered `RESOURCE_EXHAUSTED` by grpc-js. `checkServerTls` checks TLS's settings, which `credentialsOf` turns into the server's credentials: `tlsCert` and `tlsKey` go together, and serve TLS; `tlsCa` and `requireClientCert` need them; and `requireClientCert`, which asks each client for a certificate that `tlsCa` signed, needs `tlsCa`. Without `tlsCert`, it serves without TLS.
- **Methods** (`serve`). Each method of a service is served with its handler, which receives the call's request message, as bytes, its metadata, as `readMetadata` gives it, a signal, and when it arrived, and gives the answer: a status, a message, the response message, as bytes, and metadata, checked. The messages pass as bytes, which the components decode and encode themselves, so that a message that can't be read is theirs to answer. With `OK`, the metadata is sent as the response's headers; with another status, as its trailers, with the message. A handler that throws is answered `INTERNAL`, `Internal error`.
- **Streaming methods** are served as unary ones are, with no request message, and answered with the handler's status, or `UNIMPLEMENTED` when it gives `OK`, since the components serve unary methods only.
- **Cancellation.** The signal is aborted when the client cancels the call, or its deadline passes, before it is answered. An answer that comes after is not sent.
- **Health** (`serveHealth`). It serves [gRPC's health service](https://github.com/grpc/grpc/blob/master/doc/health-checking.md), `grpc.health.v1.Health`, for the whole server, the service `""`, and a list of services, which are `NOT_SERVING` until the listener says otherwise. `Check` answers their status, and `NOT_FOUND` for any other service; `Watch` writes their status, and each change of it, and `SERVICE_UNKNOWN` for any other service, until the client cancels it or the server shuts down.
- **Reflection** (`serveReflection`) serves [server reflection](https://github.com/grpc/grpc/blob/master/doc/server-reflection.md), `v1` and `v1alpha`, describing only the services it is given, from the schema.
- **Listening** (`listen`) binds a host and a port, which is any free one for 0, and gives the port. It listens on a socket of its own, and hands grpc-js each connection through its connection injector, so that it can close them when it shuts down. One it can't bind fails, naming the address.
- **Shutting down** (`shutdown`) says `NOT_SERVING` to the health service, ends its watches, takes no more calls, closes the connections that have sent nothing, whose sessions grpc-js can't close when their clients read nothing, and waits for those in progress for up to the drain timeout, after which it cancels them and closes every connection, which grpc-js's own `forceShutdown` doesn't always do. It gives whether they finished in time.

## 7. Calling (`Client`)

`GrpcClient` calls a server's unary methods for the connector, over one channel, which connects when it is first needed and again when it is lost, as grpc-js does.

- **Connecting again.** After a connection it can't make, the channel tries again by itself, after 150 milliseconds at first, and then after intervals that are each 1.6 times the one before, give or take 20%, up to 2 seconds, so 2.4 at most. Until it is connected, every call fails at once with `GRPC_UNAVAILABLE`. gRPC's own intervals, from 1 second to 120, are longer than the retries of a call, and leave calls failing long after a server is back. A name that can't be resolved is looked up at the same intervals, and only while there are calls.
- **Settings.** `address` is the server, as `host:port`, or any target grpc-js takes, such as `dns:///orders.internal:443`. `maxMessageSize`, 4 MiB if not given, is the largest response message it takes. `checkClientTls` checks TLS's settings: `tls` is true if not given; `tlsCa`, `tlsCert`, `tlsKey` and `serverName` are refused without it; and `tlsCert` and `tlsKey` go together, for a server that asks for a client certificate. With TLS, the server's certificate is checked against `tlsCa`, or the authorities Node.js trusts, and against `serverName`, when it is given, in place of the address's host, which is also sent as the call's authority.
- **A call** (`call`) sends a request message, as bytes, with metadata and a deadline, and gives the response message, as bytes, and its headers and trailers, together, the trailers' names replacing the headers'. A call that ends with any other status fails with a `GrpcError` of the code `GRPC_<status>`, such as `GRPC_NOT_FOUND`, with the status, and a message that names the client and the method, with the server's message. As grpc-js's errors do, the error has the server's message as `details` too, and the call's headers and trailers, together, as `metadata`, so that its owner can take the status as the server's answer, as the gRPC connector does (CONN-009).
- **Connecting** (`waitForReady`) connects, and fails with `GRPC_UNAVAILABLE` when it can't within the timeout, or when the client is closed meanwhile, naming the address.
- **Closing** (`close`) closes the channel, and cancels the calls still going, which fail with `GRPC_CANCELLED`.

## 8. Failures (`Errors`)

A `GrpcError` is a `DomainError`, whose `code` is one the components share: `GRPC_INVALID_REQUEST`, a request the connector can't make; `GRPC_INVALID_RESPONSE`, a response it can't read; `GRPC_INVALID_PROTO`, `.proto` files that can't be read, or don't declare what they must; and `GRPC_<status>`, a call that ended with a status other than `OK`, which it holds too, as `status`, with the status's message as `details`, and the call's metadata as `metadata`. A `ValueError` lists the problems of a value that can't be a message or metadata.

## Status

Implemented as above. The package is tested on its own: the schemas, every kind of field and well-known type both ways, and each problem writing and reading refuse; metadata; the status codes; the server, called by a client of grpc-js's own, with its methods, metadata, failures, deadlines, streaming methods, the message size, TLS and mutual TLS, health, reflection, a port it can't bind, and shutting down, with a connection that has sent nothing and one cut off after the drain timeout; and the client, against a server of grpc-js's own, with headers and trailers, failures, deadlines, a server it can't reach, connecting, the intervals at which it connects again in a long outage, on a fake clock, TLS, mutual TLS and closing, also while it waits for the connection. Not yet done: what the [proposal's open questions](../../../docs/proposals/grpc.md#21-open-questions) leave open, such as streaming and errors in detail.
