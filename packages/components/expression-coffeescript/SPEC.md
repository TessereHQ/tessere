# @tessere/expression-coffeescript specification

This document specifies the CoffeeScript expression engine. It is part of the Tessere specification: read [the DSL SPEC, section 9](../../system/dsl/SPEC.md#9-expressions) first, CORE-035 in the [Core SPEC](../../system/core/SPEC.md) for the contract of an engine, and [the JavaScript engine's SPEC](../expression-javascript/SPEC.md), whose rules this engine applies.

> This document is a first draft.

## 1. Language

The engine scans `text` (DSL-090): CoffeeScript seldom needs braces, while its comments, its `//` operator and its multi-line strings would confuse a scan for JavaScript.

- **EXCS-001** (MUST) An expression MUST be compiled to JavaScript that returns the value of its last expression, as the body of a CoffeeScript function does, and the JavaScript MUST be checked and evaluated by the JavaScript engine as compiled code (EXJS-005), with the same names in scope and the same helpers. The engine MUST be given the distribution's JavaScript engine, as its argument, `args: ['@JavaScriptExpressions']`, which its manifest declares, so that `tessere-distro update` writes it (CORE-044), and MUST share its helpers (CORE-051, EXJS-012); created without it, it MUST fail, saying so. The compiler MUST NOT declare a name in scope or a helper as a variable of its own, so that assigning to one is refused (EXJS-004).
- **EXCS-002** (MUST) Embedded JavaScript, between backticks, MUST be refused, because the JavaScript engine accepts more from compiled code than from people (EXJS-005).
- **EXCS-003** (MUST) `while`, `until` and `loop` MUST be refused, as the JavaScript engine refuses loops other than over values (EXJS-001).
- **EXCS-004** (MUST) Problems MUST be reported at their place in the CoffeeScript. The DSL trims an expression's source, so its first line has lost the indentation it had in the script: the lines after it MUST be read either beside it or as its block, the first when the first line stands on its own and does not end with `->`, `=>` or `try`, and the other when that does not compile.

## 2. Debugging

The engine reports no debug points (DBG-011): it evaluates the expressions of the definitions that hold them, whose points are their components', and takes no part in an execution's flow, and an expression is no kind of definition, which a breakpoint could go on. In debug mode, the debug session evaluates with it what a debugger asks, in the debug console, in a watch, on hover, or in a breakpoint's condition or a logpoint's message, for an expression written as `(pour){{ … }}` in the Standard Distribution, against the values that the frame's last point exposed and `config`, the names that the definition's own expressions read there (DBG-005). What it gives is masked as everything the session sends is: the values of the script's secrets show as `‹secret›` (NFR-002). Its checks are a guard rail there as in a script, not an isolation boundary (EXJS-003, OQ-2): whoever can evaluate expressions in a session can do what an expression can, with the service's access, which is why a session listens only where it is told to, and wants a token where it is reached from elsewhere (DBG-018).

An expression evaluated while an execution is paused runs in the session, and doesn't let the execution go on.

## Status

`src/` implements this document. A range or a `by` step can still make a loop run for a long time, such as `for i in [0..1e9]`, which the JavaScript engine's rules do not cover either.
