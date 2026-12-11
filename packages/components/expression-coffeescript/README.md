# @tessere/expression-coffeescript

The [CoffeeScript](https://coffeescript.org) expression engine of Tessere, registered as `pour`, as in "pour some coffee". It compiles CoffeeScript to JavaScript, which the [JavaScript engine](../expression-javascript) then checks and evaluates.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere`, which registers it as an expression engine.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/expression-coffeescript
```

Requires Node.js 24 or later.

## Usage

```text
names = (pour){{ (u.name for u in params.users when u.age >= 18).join ", " }}

summary = (pour){{
  # The last expression is the value, as in a CoffeeScript function.
  adults = (u for u in params.users when u.age >= 18)
  count: adults.length
  byCountry: util.lodash.groupBy adults, "country"
}}
```

An expression's last expression gives its value, so it needs no `return`. Start a multi-line expression on the line after `{{`. Its lines are read as they are indented in the script.

The engine runs on the distribution's JavaScript engine, which it is given as its argument in `services.yaml`, and whose helpers it shares. It can be the default engine all the same:

```yaml
services:
  JavaScriptExpressions:
    class: '@tessere/expression-javascript#ExpressionEngine'
    util:
      slugify: './lib/util.js#slugify'
  CoffeeScriptExpressions:
    class: '@tessere/expression-coffeescript#ExpressionEngine'
    args: ['@JavaScriptExpressions']

expressions:
  default: pour
  engines:
    pour: '@CoffeeScriptExpressions'
```

`tessere-distro update` writes its `args` when it adds the engine to a distribution.

## What an expression can use

The same as a JavaScript expression: the names in its scope, which are read-only, the language's helpers, such as `Math`, and the helpers the distribution mounts on its JavaScript engine, such as `util.lodash` in `@tessere/tessere`. Comprehensions, ranges, destructuring, the existential operator `?`, string interpolation and functions with `->` or `=>` all work.

## What an expression cannot use

What the JavaScript engine refuses, such as `new`, `class`, `@`, `delete`, `await` and any name that is not in scope, and also:

- `while`, `until` and `loop`. Use `for`.
- Embedded JavaScript between backticks.

These limits are a guard rail against mistakes and careless use, not an isolation boundary, as for the JavaScript engine.

The end of an expression is its first `}}`, wherever it is, so write nested braces as `{a: {b: 1} }`, or leave the braces out, as CoffeeScript lets you do.

## License

[Apache-2.0](LICENSE)
