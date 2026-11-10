# @tessere/validator-jsonschema specification

This document specifies the JSON Schema validator in detail. It is part of the Tessere specification: read [section 3.4 of the top-level SPEC.md](../../../SPEC.md#34-listeners) first, which describes how listeners use validators. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a skeleton. The JSON Schema validator will be specified here as it is designed.

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016). The manifest is a first draft and will be refined with the component's design.

## 2. Behavior

To be specified: what the validator checks, and how a listener rejects an event that fails validation (LSN-009).

## 3. Debugging

To be specified: how the component implements the debug points of the Core interfaces it implements (CORE-011, DBG-011).

## Status

`src/` contains placeholder classes for the types in the manifest: `JsonSchemaValidator`.
