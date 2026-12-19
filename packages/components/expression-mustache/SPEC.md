# @tessere/expression-mustache specification

This document specifies the Mustache expression engine. It is part of the Tessere specification: read [the DSL SPEC, section 9](../../system/dsl/SPEC.md#9-expressions) first, and CORE-035 in the [Core SPEC](../../system/core/SPEC.md) for the contract of an engine.

> This document is a first draft.

## 1. Language

The engine scans `text` (DSL-090). A template always produces a string.

- **EXMU-001** (MUST) Partials MUST NOT be supported.
- **EXMU-002** (MUST) Tags that name `constructor`, `prototype` or `__proto__` MUST be refused, because Mustache calls any function it finds.
- **EXMU-003** (MUST) A template MUST only see the names in its scope, and `util` when the engine has helpers (EXMU-004). A top-level tag that names anything else MUST be an error. A tag inside a section may read the section's value, so it cannot be checked.
- **EXMU-004** (MUST) The engine MUST take helpers (CORE-051): `withUtil` MUST give an engine whose templates find them on `util`, and `util` describe them. A template calls a helper as Mustache calls a function, a lambda: a tag with the function's value, called with the template's view as `this`, and a section with what the function gives, when that is a function, called with the section's text, unrendered, and a function that renders text. A top-level tag that reads a member of `util` that isn't mounted MUST be an error, which lists those that are. What a tag reads of `util` MUST NOT be reported among the template's reads, and a template whose tag, at any depth, can reach a helper the distribution marks as varying MUST be reported as not deterministic (DSL-102). A scope that holds `util` MUST be refused while the engine has helpers. In a distribution, the engine always has `util.std`, Tessere's own (CORE-053), whose functions take their values as arguments, which a tag can't give: a template that needs them uses another engine. An engine given no helpers, such as one created without a distribution, MUST give its templates no `util`.

## 2. Debugging

The engine reports no debug points (DBG-011): it evaluates the expressions of the definitions that hold them, whose points are their components', and takes no part in an execution's flow, and an expression is no kind of definition, which a breakpoint could go on. In debug mode, the debug session evaluates with it what a debugger asks, in the debug console, in a watch, on hover, or in a breakpoint's condition or a logpoint's message, for an expression written as `(mus){{ … }}` in the Standard Distribution, against the values that the frame's last point exposed and `config`, the names that the definition's own expressions read there (DBG-005). What it gives is masked as everything the session sends is: the values of the script's secrets show as `‹secret›` (NFR-002). Its checks are a guard rail there as in a script, not an isolation boundary (EXJS-003, OQ-2): whoever can evaluate expressions in a session can do what an expression can, with the service's access, which is why a session listens only where it is told to, and wants a token where it is reached from elsewhere (DBG-018).

An expression evaluated while an execution is paused runs in the session, and doesn't let the execution go on.

## Status

`src/` implements this document.
