# @tessere/openapi

Reads OpenAPI 3.0 and 3.1 documents for Tessere: their operations, how each parameter is written and read, and what is wrong with a request that doesn't match.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You don't normally use it directly: `@tessere/listener-openapi` checks the requests it receives with it, and `@tessere/connector-openapi` the requests it sends. It provides no types to scripts.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/openapi
```

Requires Node.js 24 or later.

## What it holds

- **`readDocument`** checks that a value is an OpenAPI 3.0 or 3.1 document, in one file, whose operationIds each name one operation.
- **`operationsOf`** lists a document's operations, with their parameters, body and responses.
- **`Compiler`** compiles the document's schemas with Ajv, when each is first asked for, and explains the values they refuse.
- **`compileOperation`**, **`checkParameter`** and **`checkBody`** check a request against an operation, and give errors in one form: where each value is, and every problem it has, without showing the value.
- **`encode`** writes a parameter's value as its `style` and `explode` say, and **`decode`** reads it back.

## License

[Apache-2.0](LICENSE)
