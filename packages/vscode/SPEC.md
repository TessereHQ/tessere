# Tessere VS Code extension specification

This document specifies the Tessere VS Code extension in detail. It is part of the Tessere specification: read [section 6 of the top-level SPEC.md](../../SPEC.md#6-vs-code-extension) first, which explains the extension's role and holds its user-facing requirements. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

> This document is a skeleton. The extension will be specified here as it is designed. The package itself does not exist yet.

## 1. Debugging

To be specified: how the extension connects to a service's debug session (DBG-012) over the Debug Adapter Protocol, locally and in a container (DBG-001, DBG-007), and how it presents breakpoints, stepping and inspection (DBG-002 to DBG-006).

## 2. Editing

To be specified: diagnostics from the distribution's exported service wiring (DBG-010, DIST-005), the language server, syntax highlighting and formatting (EXT-001), and commands and launch configurations (EXT-002).

## 3. Packaging and dependencies

To be specified: which Tessere packages the extension builds on, for example to reuse the DSL component's script validation, and how it is published.

## Status

Nothing exists yet.
