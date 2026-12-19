# @tessere/expression-mustache

The [Mustache](https://mustache.github.io) expression engine of Tessere, registered as `mus`. Use it to produce documents such as HTML and XML.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere`, which registers it as an expression engine.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/expression-mustache
```

Requires Node.js 24 or later.

## Usage

```text
body = (mus){{
  <ul>
    {{#params.users}}<li>{{name}}</li>{{/params.users}}
  </ul>
}}
```

A template always produces a string. `{{name}}` escapes HTML, which suits HTML and XML. For other formats, use `{{{name}}}`, which does not. Partials are not supported, and the properties `constructor`, `prototype` and `__proto__` are refused.

A tag inside a section may read the section's value rather than the context, so only names at the top level of a template are checked against the names in scope.

## Helpers

A template finds on `util` the helpers that the distribution mounts on the engine in its `services.yaml`, and calls them as Mustache's lambdas: `{{util.today}}` writes what the function gives, and a section, `{{#util.upper}}…{{/util.upper}}`, calls the function that it gives with the section's text and a function that renders it.

```js
// lib/mustache.js, a file of the distribution's own
export function upper() {
  return (text, render) => render(text).toUpperCase();
}
```

```yaml
services:
  MustacheExpressions:
    class: '@tessere/expression-mustache#ExpressionEngine'
    util:
      upper: './lib/mustache.js#upper'
```

```text
title = (mus){{
  {{#util.upper}}Order {{params.id}}{{/util.upper}}
}}
```

In a distribution, the engine also has `util.std`, Tessere's own helpers, as every engine has. Its functions take their values as arguments, which a tag can't give, so compute such a value in JavaScript first. `@tessere/tessere` mounts no helpers of its own on Mustache. An engine given no helpers, as when it is created without a distribution, gives its templates no `util`.

## License

[Apache-2.0](LICENSE)
