# @tessere/graphql

What Tessere's GraphQL listener and connector share: schemas, documents and their checks, values, and GraphQL over HTTP.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You don't normally use it directly: `@tessere/listener-graphql` serves a GraphQL schema with it, and `@tessere/connector-graphql` calls GraphQL APIs with it. It provides no types to scripts.

> A draft: the design is in [the proposal](../../../docs/proposals/graphql.md).

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/graphql
```

Requires Node.js 24 or later. GraphQL's reference implementation, [graphql-js](https://github.com/graphql/graphql-js) 17, is written in JavaScript, so it installs without a script.

## What it holds

- **`loadSchema`** reads a schema from the text of its SDL, or a list of texts, as `%file(...)%` reads them, naming the file and the line of each problem. **`findField`** finds a field by its schema coordinate, such as `Order.customer`, and **`findObjectType`** an object type by its name, such as `Order`.
- **`validateDocument`** validates a document against a schema, with introspection allowed or refused, and the depth of its fields limited. **`selectOperation`** finds the operation a request runs.
- **`checkVariables`** checks a request's variables against its operation, and **`checkOutput`** a field's value against its type, without converting either, naming the path of each problem, such as `items[1].quantity`, never the value.
- **GraphQL over HTTP**: the media types, `chooseMediaType` from a request's `Accept`, `readRequestParams` from its body, `responseStatus` of a response, and `readResponse`, which reads a response as a client.
- **`GraphqlError`** gives a failure one of the codes the components share, such as `GRAPHQL_INVALID_REQUEST`.

## License

[Apache-2.0](LICENSE)
