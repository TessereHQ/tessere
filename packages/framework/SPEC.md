# @tessere/framework specification

This document specifies `@tessere/framework`, which makes Tessere easy to use from TypeScript. It is part of the Tessere specification: read [section 4 of the top-level SPEC.md](../../SPEC.md#4-runtime) first, which holds the requirements of using the runtime as a library (FW-009 to FW-012).

## 1. Purpose

A script never wires up its components: the distribution does. Its service definition declares the logger, and the service locator gives each component the execution context (EXC-002), the logger, and an emitter that knows the events of its type (FW-012). A developer who creates components with `new`, without a script, has none of this (FW-009). The runtime offers the parts, but not the choices: it doesn't decide which logger a service uses, or where its log goes (section 4.7 of the top-level SPEC).

This package makes those choices for code, as the Standard Distribution makes them for scripts. Its `Service` holds what a distribution gives the components of a script, and runs a project as `tessere run` does. A component is still created with `new`, with what the service holds as its arguments, so that its constructor's types are checked (FW-010).

Where a script writes an expression, `{{ ... }}`, code gives a TypeScript function, which `resolver` of `@tessere/core` turns into what the component evaluates. The framework offers no expression engines: an expression given as text would give up the type checks the code has. An application that evaluates expressions it reads as data can use an engine's package itself.

It sits beside the distributions: it depends on the runtime, and on the components it chooses, the logger and the console sink. It depends on no other component, since it reads the manifests of the packages it is given, without loading their code (CORE-017). Nothing depends on it.

## 2. The service

- **FW-013** (MUST) `@tessere/framework` MUST provide a service that is created from a list of component packages, as a service definition lists them (CORE-022), found as Node.js finds them for the main script, or for a file it is given. It MUST read their manifests, and fail if two of them provide the same type. It MUST hold the service's execution context (EXC-002) and a logger, which subscribes to every event (CORE-041), and MUST give a component of a type that those packages provide, by its name or its qualified name, the emitter that the service locator would give it (FW-012). It MUST fail for a type that no package provides, or that declares no events.
- **FW-014** (MUST) Unless it is given the system log's sinks, the service's logger MUST write the system log as the Standard Distribution's does (RT-016), at the level that `LOG_LEVEL` names (LOG-013). The app log goes to the same sinks (LOG-027).
- **FW-015** (MUST) The service MUST start a project's listeners in executions of its context, and stop them on `SIGINT` or `SIGTERM`, as `tessere run` does (FW-005, CLI-002). It MUST deliver the log when it stops (LOG-012), and when a listener cannot start. It MUST run one project at a time.

## Status

`Service` ([src/Service.ts](src/Service.ts)) implements FW-013 to FW-015: `Service.create({ components })` reads the manifests, `context`, `logger` and `events(type, id)` give a component what a distribution would, and `start`, `stop` and `run` run a project. `resolver` of `@tessere/core` makes a resolver of a function, for where a script writes an expression. [examples/hello-typescript](../../examples/hello-typescript/index.ts) wires hello-workflow up with it.

It takes a telemetry provider too, `Service.create({ components, telemetry })`, from [the draft proposal for OpenTelemetry](../../docs/proposals/opentelemetry.md): `telemetryOf(type, id)` gives a component the handle a distribution's service locator would give it as `$telemetry`, with the type's package, and `NOOP_TELEMETRY` without a provider; `start` starts the provider with the project's title, before the listeners; and `stop` flushes it after the log. With `@tessere/telemetry-otel` in library mode, the spans go to the SDK the application has set up itself.

Not yet done: a component created by its type's name, with its values checked against its schema (FW-003), as `ServiceLocator.instantiate` does; and constructors with named arguments, in place of positional ones, which a typed API would give (FW-010).
