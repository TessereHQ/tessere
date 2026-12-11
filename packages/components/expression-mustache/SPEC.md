# @tessere/expression-mustache specification

This document specifies the Mustache expression engine. It is part of the Tessere specification: read [the DSL SPEC, section 9](../../system/dsl/SPEC.md#9-expressions) first, and CORE-035 in the [Core SPEC](../../system/core/SPEC.md) for the contract of an engine.

> This document is a first draft.

## 1. Language

The engine scans `text` (DSL-090). A template always produces a string.

- **EXMU-001** (MUST) Partials MUST NOT be supported.
- **EXMU-002** (MUST) Tags that name `constructor`, `prototype` or `__proto__` MUST be refused, because Mustache calls any function it finds.
- **EXMU-003** (MUST) A template MUST only see the names in its scope. A top-level tag that names anything else MUST be an error. A tag inside a section may read the section's value, so it cannot be checked.

## 2. Debugging

The engine reports no debug points (DBG-011): it evaluates the expressions of the definitions that hold them, whose points are their components', and takes no part in an execution's flow, and an expression is no kind of definition, which a breakpoint could go on. In debug mode, the debug session evaluates with it what a debugger asks, in the debug console, in a watch, on hover, or in a breakpoint's condition or a logpoint's message, for an expression written as `(mus){{ … }}` in the Standard Distribution, against the values that the frame's last point exposed and `config`, the names that the definition's own expressions read there (DBG-005). What it gives is masked as everything the session sends is: the values of the script's secrets show as `‹secret›` (NFR-002). Its checks are a guard rail there as in a script, not an isolation boundary (EXJS-003, OQ-2): whoever can evaluate expressions in a session can do what an expression can, with the service's access, which is why a session listens only where it is told to, and wants a token where it is reached from elsewhere (DBG-018).

An expression evaluated while an execution is paused runs in the session, and doesn't let the execution go on.

## Status

`src/` implements this document.
