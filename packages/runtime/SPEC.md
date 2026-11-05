# @tessere/runtime specification

This document specifies `@tessere/runtime`, the Standard Distribution, in detail. It is part of the Tessere specification: read [section 5 of the top-level SPEC.md](../../SPEC.md#5-runtime) first, which explains the runtime's role and holds its requirements. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

> This document is a skeleton. The runtime will be specified here as it is designed.

## 1. Service definition

The Standard Distribution's service definition is [services.yaml](services.yaml) (CORE-022, DIST-007). It lists the component packages the runtime includes, which DIST-003 requires at minimum, and the shared services injected into them. Which further components it includes is open ([OQ-6](../../SPEC.md#oq-6-licensing-model)).

## 2. CLI definition

To be specified: the commands of the `tessere` command and the code that runs each one (RT-014, CLI-001 to CLI-009), built on the CLI component.

## 3. Starting a service

To be specified: how the runtime engine loads the service definition, has the DSL component parse the script, and instantiates and starts its components (RT-015, [OQ-17](../../SPEC.md#oq-17-the-runtime-engine)).

## 4. Docker image

To be specified: the image build, its entrypoint and default command, and its script location (RT-001 to RT-005, RT-013).

## Status

`src/` contains a placeholder `Runtime` class only. `services.yaml` lists the standard components. The package does not provide the `tessere` command yet (RT-011), and the shared `Logger` it names does not exist in the framework yet.
