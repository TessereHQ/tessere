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

## License

[Apache-2.0](LICENSE)
