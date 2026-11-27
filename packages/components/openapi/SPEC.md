# @tessere/openapi specification

This document specifies `@tessere/openapi`, the package that reads OpenAPI documents for the components that serve or call their operations. It is part of the Tessere specification. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

It has no requirements of its own yet: its behavior is specified by the components that use it, the [OpenAPI listener](../listener-openapi/SPEC.md) and the [OpenAPI connector](../connector-openapi/SPEC.md), whose proposals are drafts ([the listener's](../../../docs/proposals/openapi-listener.md), [the connector's](../../../docs/proposals/openapi-connector.md)).

## Status

Implemented: reading a document (`Document`), its operations (`Operations`), its schemas as JSON Schema 2020-12 for each direction (`Schemas`), validators and explanations (`Compiler`, `Explain`), reading and writing parameters (`Parameters`, `Serialize`), and the check of a request's parameters and body (`Check`). A document in several files, Swagger 2.0, and the `allowReserved` of a parameter are not supported.
