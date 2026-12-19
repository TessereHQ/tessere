# @tessere/expression-javascript specification

This document specifies the JavaScript expression engine. It is part of the Tessere specification: read [the DSL SPEC, section 9](../../system/dsl/SPEC.md#9-expressions) first, and CORE-035 in the [Core SPEC](../../system/core/SPEC.md) for the contract of an engine.

> This document is a first draft.

## 1. Language

The engine scans `code` (DSL-090). A source that parses as one JavaScript expression is a single expression. Otherwise it is a body of statements, and a body without a top-level `return` is reported as a warning, unless its end can't be reached: it ends in a `return` or a `throw`, or in a block, an `if` with an `else`, or a `try` each of whose paths does. A loop or a `switch` counts as reaching its end.

- **EXJS-001** (MUST) Only an allowed subset of the syntax MUST be accepted. It MUST NOT include `function`, `class`, `new`, `this`, `async`, `import`, `delete`, or loops other than `for...of` and `for...in`.
- **EXJS-002** (MUST) An expression MUST NOT be able to use a name that is neither local, nor in scope, nor offered by the engine.
- **EXJS-003** (MUST) The properties that lead to the `Function` constructor or to an object's prototype MUST be refused: statically where the key is known, and at run time where it is not. These checks are a guard rail, not an isolation boundary ([OQ-2](../../../SPEC.md#oq-2-expression-language)): helpers that read properties by name, such as lodash's path functions, are not covered.
- **EXJS-004** (MUST) Only local variables MAY be assigned to, also through destructuring. The plain objects and arrays of the context MUST be frozen when an expression is evaluated, so that methods that change their object in place cannot change the context.

- **EXJS-005** (MUST) The engine MAY be created to check JavaScript that another expression language compiles to, such as CoffeeScript (EXCS-001). It MUST then also accept function expressions, `for (;;)` loops, the comma operator, and loops over a local variable declared before them, which compilers emit for closures and loops over arrays and ranges, and MUST still refuse `async` functions, generators and everything else EXJS-001 to EXJS-004 refuse. The language MUST NOT let its authors write that JavaScript directly (EXCS-002).

## 2. Helpers

The engine offers the language's own helpers, `Math`, `JSON`, `Object`, `Array`, `Number`, `String`, `Boolean`, `parseInt` and `parseFloat`, and on `util` those the distribution mounts on it (CORE-051), such as the Standard Distribution's (RT-020), with Tessere's own, `util.std`, which the runtime gives every engine (CORE-053).

- **EXJS-010** (MUST) The engine MUST offer copies of the language's helpers rather than the real objects, without those that differ between runs, such as `Math.random` (DUR-005). `util` MUST hold only the helpers that the engine is given: in a distribution, always `std`, Tessere's own (CORE-053), and those that the distribution mounts on it. An engine given none, such as one created without a distribution, MUST give its expressions no `util`.
- **EXJS-011** (MUST) The engine MUST report an expression that uses a helper the distribution marks as varying, or that uses `util` in a way that could reach one, such as reading it whole or by a key known only at run time, as not deterministic, so that the DSL can refuse it where an expression runs more than once (DSL-102).
- **EXJS-012** (MUST) The engine MUST take helpers (CORE-051): `withUtil` MUST give an engine with them, and `util` describe them. An expression that reads a member of `util` that isn't mounted MUST be an error, which lists those that are, and a scope that holds `util` MUST be refused while the engine has helpers. In the mode of EXJS-005, the engine MUST keep the helpers it has (`compiled()`), so that an engine that runs on it, such as CoffeeScript's, shares them.

## 3. Debugging

The engine reports no debug points (DBG-011): it evaluates the expressions of the definitions that hold them, whose points are their components', and takes no part in an execution's flow, and an expression is no kind of definition, which a breakpoint could go on. In debug mode, the debug session evaluates with it what a debugger asks, in the debug console, in a watch, on hover, or in a breakpoint's condition or a logpoint's message, for an expression written as `(js){{ … }}` in the Standard Distribution, whose default engine this is, so that `{{ … }}` names it too, against the values that the frame's last point exposed and `config`, the names that the definition's own expressions read there (DBG-005). What it gives is masked as everything the session sends is: the values of the script's secrets show as `‹secret›` (NFR-002). Its checks are a guard rail there as in a script, not an isolation boundary (EXJS-003, OQ-2): whoever can evaluate expressions in a session can do what an expression can, with the service's access, which is why a session listens only where it is told to, and wants a token where it is reached from elsewhere (DBG-018).

An expression evaluated while an execution is paused runs in the session, and doesn't let the execution go on.

## Status

`src/` implements this document. As a guard rail rather than an isolation boundary ([OQ-2](../../../SPEC.md#oq-2-expression-language)), it does not stop library functions from reading blocked properties themselves, such as lodash's `get(config, "constructor")`, which a distribution may mount on `util`.
