# @tessere/openapi specification

This document specifies `@tessere/openapi`, the package that reads OpenAPI documents for the components that serve or call their operations. It is part of the Tessere specification. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

It has no types for scripts, and no requirements of its own: its behavior is specified by the components that use it. Those of the [OpenAPI connector](../connector-openapi/SPEC.md) are COAPI-001 to COAPI-011. The [OpenAPI listener](../listener-openapi/SPEC.md) gets its requirements when [its proposal](../../../docs/proposals/openapi-listener.md), a draft, is accepted.

## 1. What it gives the connector

- **The document** (COAPI-001): `readDocument` checks it, and gives its version and its data, or throws `OpenApiDocumentError` with what is wrong with it. `operationsOf` lists its operations, with each one's parameters and body.
- **Schemas** (COAPI-004, COAPI-006): `Compiler` compiles the schemas of requests as JSON Schema 2020-12, each when it is first asked for. `compileOperation` compiles those of one operation, without the defaults that a server applies, when it is asked to.
- **Writing a request** (COAPI-005, COAPI-008): `encode` writes a parameter as its `style` and `explode` say, or says why it can't; `queryPairs`, `expandPath` and `cookieHeader` put what it wrote in the query, the path and the `Cookie` header. `encodeForm` writes a form body, each property as a query parameter, as its media type's `encoding` says.
- **Checking a request** (COAPI-006, COAPI-008): `checkParameter` reads a parameter back and checks it, and `checkBody` checks a body and its media type, for the media types its caller can send or read. Both give their errors in the form of COAPI-009, without the values.

## Status

Implemented: reading a document (`Document`), its operations (`Operations`), its schemas as JSON Schema 2020-12 for each direction (`Schemas`), validators and explanations (`Compiler`, `Explain`), reading and writing parameters (`Parameters`, `Serialize`), and the check of a request's parameters and body (`Check`). A document in several files, Swagger 2.0, and the `allowReserved` of a parameter or of a form's `encoding` are not supported.
