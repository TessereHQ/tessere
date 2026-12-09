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
- `util.lodash`: [lodash](https://lodash.com), without the functions that compile strings to code, run later or differ between runs.
- `util.jsonpath(data, path)`: a [JSONPath](https://www.npmjs.com/package/jsonpath-plus) query, which returns an array of matches.
- `util.date(value)`: a [Day.js](https://day.js.org) date in UTC. It needs a value, because the current time would differ between runs.
- `util.base64.encode(text)` and `util.base64.decode(text)`: Base64 for strings.
- `util.uuid()`: a random UUID. It differs on every run, so it can only be used where an expression runs once, such as in `Config`.

## What an expression cannot use

Loops other than `for...of` and `for...in`, `function`, `class`, `new`, `this`, `async`, `import`, `delete`, and any name that is not in scope, such as `process` or `eval`. Only local variables can be assigned to. The properties `constructor`, `prototype` and `__proto__` are refused, also when the key is only known at run time.

These limits are a guard rail against mistakes and careless use, not an isolation boundary. Scripts are written by the people who run the service, in the same position as a developer writing code. Data from outside a service still needs validating, for example with a route's validators.

## License

[Apache-2.0](LICENSE)
