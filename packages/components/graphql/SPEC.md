# @tessere/graphql specification

This document specifies `@tessere/graphql`, the package that the GraphQL listener and the GraphQL connector share. It is part of the Tessere specification. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The design is in [the GraphQL proposal](../../../docs/proposals/graphql.md), a draft. Its requirements get ids, under the prefix `GQL-`, when it is accepted; until then, this document describes what is implemented. The package provides no types to scripts: what it does shows through the [listener](../listener-graphql/SPEC.md) and the [connector](../connector-graphql/SPEC.md).

## 1. The library (`index`)

[graphql-js](https://github.com/graphql/graphql-js) 17, GraphQL's reference implementation, in JavaScript, under the MIT license, parses, validates and executes. The components load it only through this package, which re-exports what they use of it beside its own, such as `execute` and `GraphQLError`, so that they share one copy, whose classes `instanceof` recognizes.

## 2. Schemas (`Schema`)

`loadSchema(sdl, what)` reads a schema. Its errors start with `what`, the component, such as `GraphqlListener 'api'`, and have the code `GRAPHQL_INVALID_SCHEMA`.

- **`sdl`** is the text of a schema in GraphQL's schema language, or a list of at least one, as `%file(...)%` reads a file; anything else is refused. The texts are parsed one by one and read as one document, so that a type of one may refer to a type of another, and `extend type` adds to it.
- **Failures.** A text that can't be parsed, the schema language's rules that a document breaks, such as a type that none of the texts declares, and a schema that isn't valid, such as one without a query type, or a type that lacks a field of its interface, are refused, with every problem: its line, and for a list the file, by its place in the list, from 1, and graphql-js's message.
- **`findField(schema, coordinate)`** finds a field by its schema coordinate, `<Type>.<field>`, of an object type, or says what is wrong: not a coordinate, a type the schema doesn't have, or that isn't an object type, or a field the type doesn't have, listing those it has.
- **`findObjectType(schema, name)`** finds an object type by its name, whose fields are resolved, or says what is wrong: a type the schema doesn't have; an interface, whose fields are resolved on the object types that implement it, which it lists; a union, which has no fields of its own, listing its types; or a type of another kind.

## 3. Documents (`Document`)

- **`parseDocument`** parses a document, and throws GraphQL's error, with its location, for one that can't be parsed.
- **`validateDocument(schema, document, rules)`** gives GraphQL's errors of a document, up to 100, with graphql-js's specified and recommended rules, the latter of which limit how deep introspection nests. With `introspection` false, the fields of introspection, those whose type is one of introspection's, such as `__schema`, `__type` and `queryType` below `__schema`, are refused, and the messages don't suggest names. With `maxDepth`, an operation whose fields nest deeper is refused, once the document passes the other rules: each field counts one, and fragments, inline or spread, count none, where their fields are; the fields of introspection, whose names start with `__`, aren't counted. A fragment's depth is reckoned once, however often it is spread.
- **`selectOperation(document, operationName)`** gives the operation a request runs: the one `operationName` names, or else the document's only one; or GraphQL's error, with graphql-js's message, for a name no operation has, a document of several without a name, or one without operations. `operationTypeOf` gives its kind.

## 4. Values (`Values`)

- **Kinds.** A value is checked as JSON holds it, unconverted: an `Int`, a whole number from -2147483648 to 2147483647; a `Float`, a finite number; a `String`, a text; a `Boolean`, a boolean; an `ID`, a text or a whole number; an enum's value, the name of one of its values; a scalar of the schema's own, anything.
- **Variables** (`checkVariables(schema, operation, variables, rules)`). Each variable the operation defines is checked: one that is missing, without a default, for a type that can't be `null`, is required; `null` for such a type is refused; a list's items are checked, and a value that isn't a list is checked as its one item; an input object must be an object, without fields it doesn't have, with those it requires, which have no default, and for a `@oneOf` object exactly one field, which isn't `null`. Each problem is GraphQL's error, at the variable's definition, `Variable "$name"`, with ` at "<path>"` inside the value, and what is wrong, never the value; with `hideNames`, an enum's values aren't listed. Variables the operation doesn't define are left alone. It stops at 50 problems.
- **Output** (`checkOutput(schema, value, type, path)`). A field's value is checked against the field's type, as the listener checks each where it is given: `null` or `undefined` for a type that can't be `null`; a list, whose items are checked; a leaf of its kind; an object for an object type, whose fields aren't checked, since each is checked as it is read; and for an interface or a union, an object whose `__typename` names one of its object types, listing them. Each problem has its path, starting with `path`.
- **Paths** (`formatPath`) are written as `items[1].quantity`.

## 5. GraphQL over HTTP (`Http`)

The rules of [GraphQL over HTTP](https://graphql.github.io/graphql-over-http/draft/), the GraphQL Foundation's draft, that both components follow:

- **Media types.** `application/graphql-response+json`, and `application/json`. `chooseMediaType(accept)` gives the one to answer with: the former when `Accept` names it, by name and not by a range, at a quality no lower than the latter's; else the latter when `Accept` takes it, by name or by a range, such as `*/*`, or there is no `Accept`; else the former, when only a range takes it; else none, for `406`. A range with a charset other than UTF-8's, or a quality that isn't a number, is ignored. `CLIENT_ACCEPT` is what a client sends: `application/graphql-response+json, application/json;q=0.9`.
- **Requests.** `isJsonRequest` takes a `Content-Type` of `application/json`, with `charset=utf-8` or none. `readRequestParams(body)` reads `query`, a text, `operationName`, a text or `null`, and `variables` and `extensions`, objects or `null`, from a body that is a JSON object, ignoring other keys, or gives every problem of one that isn't a GraphQL request.
- **Status.** `responseStatus(errors, mediaType)` gives an operation's response's status: `294` for one with errors with `application/graphql-response+json`, as the draft says, and `200` otherwise, also for one with errors with `application/json`, as the draft's notes recommend.
- **Responses.** `readResponse(contentType, body)` reads a response as a client, as GraphQL's when it is JSON, with either media type, whatever its status, and an object with `data`, an object or `null`, or `errors`, a list, or both, and `extensions`, an object, if any; it gives `data` `null`, `errors` `[]` and `extensions` `{}` for those it leaves out, and nothing for any other response, such as a proxy's page.

## 6. Failures (`Errors`)

A `GraphqlError` is a `DomainError`, whose `code` is one the components share: `GRAPHQL_INVALID_SCHEMA`, a schema that can't be read; `GRAPHQL_INVALID_QUERY`, a query of the connector's that can't be parsed, or doesn't match its schema; `GRAPHQL_INVALID_REQUEST`, a request the connector can't send; `GRAPHQL_INVALID_RESPONSE`, a response it can't read as GraphQL's; and `GRAPHQL_CALL_FAILED`, a call that got no response. Its `problems` list each thing that is wrong, when its message sums up several.

## Status

Implemented as above, and tested on its own: schemas of one text and of several, and each kind of failure; finding fields; documents, validation with and without introspection, depth through fragments and its cost, and choosing operations; every kind of variable and output value, each problem, and paths; and GraphQL over HTTP's media types, parameters, status and responses. Not yet done: what the [proposal's open questions](../../../docs/proposals/graphql.md#21-open-questions) leave open, such as subscriptions, and checking the schema's own scalars.
