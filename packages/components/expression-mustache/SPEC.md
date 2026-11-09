# @tessere/expression-mustache specification

This document specifies the Mustache expression engine. It is part of the Tessere specification: read [the DSL SPEC, section 9](../dsl/SPEC.md#9-expressions) first, and CORE-035 in the [Core SPEC](../../core/SPEC.md) for the contract of an engine.

> This document is a first draft.

## 1. Language

The engine scans `text` (DSL-090). A template always produces a string.

- **EXMU-001** (MUST) Partials MUST NOT be supported.
- **EXMU-002** (MUST) Tags that name `constructor`, `prototype` or `__proto__` MUST be refused, because Mustache calls any function it finds.
- **EXMU-003** (MUST) A template MUST only see the names in its scope. A top-level tag that names anything else MUST be an error. A tag inside a section may read the section's value, so it cannot be checked.

## Status

`src/` implements this document.
