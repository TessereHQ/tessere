# @tessere/expression-javascript

The JavaScript expression engine of Tessere, registered as `js`. It checks and compiles what is written between `{{ }}` in a script.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere`, which registers it as an expression engine.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/expression-javascript
```

Requires Node.js 24 or later.

## Usage

```ts
import { ExpressionEngine } from '@tessere/expression-javascript';

const engine = new ExpressionEngine();
const resolver = engine.compile('config.env == "PROD"', ['config']);
await resolver.resolve({ config: { env: 'PROD' } }); // true
```

An expression is a single expression, whose result is its value, or a body of statements, whose `return` gives its value. A body that does not return produces `undefined`.

`withUtil` gives an engine whose expressions find helpers on `util`, as a distribution mounts them in its `services.yaml`:

```ts
import { randomUUID } from 'node:crypto';

const helped = new ExpressionEngine().withUtil({
  slugify: { value: (text: string) => text.toLowerCase().replaceAll(' ', '-'), varies: false },
  // A helper whose value differs between runs: a workflow's steps can't call it.
  uuid: { value: () => randomUUID(), varies: true },
});
await helped.compile('util.slugify(params.title)', ['params']).resolve({ params: { title: 'Green Tea' } }); // 'green-tea'
```

```text
total = {{ params.items.length * 2 }}

adults = {{
  const adults = params.users.filter(u => u.age >= 18)
  return util.lodash.groupBy(adults, 'country')
}}
```

## What an expression can use

- The names in its scope, such as `config`, `params` and `state`. They are read-only.
- `Math`, `JSON`, `Number`, `String`, `Boolean`, `parseInt` and `parseFloat`, and `Object` and `Array` with their data helpers, such as `Object.keys`.
- On `util`, Tessere's own helpers, which every distribution gives the engine: `util.std.url.encode(text)` and `util.std.url.decode(text)`, as `encodeURIComponent` and `decodeURIComponent`, `util.std.url.query(object)`, a query string, `util.std.base64.encode(text)` and `util.std.base64.decode(text)`, `util.std.hash.<algorithm>(text, encoding?)`, a digest of text, by SHA-256 or SHA-512, or, for systems that ask for them and not for security, SHA-1 or MD5, `util.std.hmac.<algorithm>(key, text, options?)`, an HMAC of text, by SHA-256 or SHA-512 only, with a key that is text, or bytes written in hex or Base64, and `util.std.date`, dates and times as ISO 8601 text, such as `util.std.date.add(params.day, { days: 30 })` and `util.std.date.format(time, "YYYY-MM-DD HH:mm", "Europe/Amsterdam")`.
- On `util` too, the helpers that the distribution mounts on the engine, and nothing else. `@tessere/tessere` mounts helpers of its own: `util.lodash`, `util.jsonpath` and `util.uuid`. A helper the distribution marks as varying, such as `util.uuid()`, can only be used where an expression runs once, such as in `Config`. An engine given no helpers, as when it is created without a distribution, gives its expressions no `util`.

## What an expression cannot use

Loops other than `for...of` and `for...in`, `function`, `class`, `new`, `this`, `async`, `import`, `delete`, and any name that is not in scope, such as `process` or `eval`. Only local variables can be assigned to. The properties `constructor`, `prototype` and `__proto__` are refused, also when the key is only known at run time.

These limits are a guard rail against mistakes and careless use, not an isolation boundary. Scripts are written by the people who run the service, in the same position as a developer writing code. Data from outside a service still needs validating, for example with a route's validators.

## License

[Apache-2.0](LICENSE)
