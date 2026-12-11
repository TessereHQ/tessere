# @tessere/schema

The schema language of Tessere scripts: checks values against the schemas a script writes in its `Params`, `Result` and `Output` blocks, and exports them as JSON Schema.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You don't normally use it directly: workflows, agents and the DSL use it. Use it to check values against a schema in code, or to describe a schema to a system that takes JSON Schema.

```ts
import { checkValue, toJsonSchema } from '@tessere/schema';
import type { Schema } from '@tessere/schema';

const params: Schema = {
  type: 'object',
  properties: [
    { name: 'weight', schema: { type: 'number', exclusiveMinimum: 0 }, required: true },
    { name: 'country', schema: { type: 'string', enum: ['NL', 'DE', 'FR'] }, required: true },
    { name: 'express', schema: { type: 'boolean' }, default: false },
  ],
};

checkValue(params, { weight: 2, country: 'DE' }, { what: 'The parameters' });
// { ok: true, value: { weight: 2, country: 'DE', express: false } }

checkValue(params, { weight: 0, country: 'BE' }, { what: 'The parameters' });
// { ok: false, problems: [
//   { path: 'weight', code: 'exclusiveMinimum', message: 'weight must be greater than 0' },
//   { path: 'country', code: 'enum', message: 'country must be one of NL, DE, FR' },
// ] }

toJsonSchema(params);
// { type: 'object', properties: { ... }, required: ['weight', 'country'], additionalProperties: false }
```

- **`checkValue`** checks a value, on a copy to which the schema's defaults are applied. It reports every problem, one for each value, at the path an expression reads it at, and never shows the value.
- **`toJsonSchema`** gives the JSON Schema, draft 2020-12, that accepts exactly the values the schema does, as MCP clients and model providers take it.
- **`validateSchema`** says what is wrong with a schema written in code.
- **`redact`** leaves the values a schema marks `sensitive` out of a value, for logs and events.

How a script writes schemas is described in the [Reference](../../../docs/reference.md#schemas).

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/schema
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
