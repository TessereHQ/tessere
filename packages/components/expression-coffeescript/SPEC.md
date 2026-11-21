# @tessere/expression-coffeescript specification

This document specifies the CoffeeScript expression engine. It is part of the Tessere specification: read [the DSL SPEC, section 9](../dsl/SPEC.md#9-expressions) first, CORE-035 in the [Core SPEC](../../core/SPEC.md) for the contract of an engine, and [the JavaScript engine's SPEC](../expression-javascript/SPEC.md), whose rules this engine applies.

> This document is a first draft.

## 1. Language

The engine scans `text` (DSL-090): CoffeeScript seldom needs braces, while its comments, its `//` operator and its multi-line strings would confuse a scan for JavaScript.

- **EXCS-001** (MUST) An expression MUST be compiled to JavaScript that returns the value of its last expression, as the body of a CoffeeScript function does, and the JavaScript MUST be checked and evaluated by the JavaScript engine as compiled code (EXJS-005), with the same names in scope and the same helpers. The compiler MUST NOT declare a name in scope or a helper as a variable of its own, so that assigning to one is refused (EXJS-004).
- **EXCS-002** (MUST) Embedded JavaScript, between backticks, MUST be refused, because the JavaScript engine accepts more from compiled code than from people (EXJS-005).
- **EXCS-003** (MUST) `while`, `until` and `loop` MUST be refused, as the JavaScript engine refuses loops other than over values (EXJS-001).
- **EXCS-004** (MUST) Problems MUST be reported at their place in the CoffeeScript. The DSL trims an expression's source, so its first line has lost the indentation it had in the script: the lines after it MUST be read either beside it or as its block, the first when the first line stands on its own and does not end with `->`, `=>` or `try`, and the other when that does not compile.

## Status

`src/` implements this document. A range or a `by` step can still make a loop run for a long time, such as `for i in [0..1e9]`, which the JavaScript engine's rules do not cover either.
