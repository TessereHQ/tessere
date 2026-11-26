# @tessere/framework

Loads a Tessere distribution, builds the components a service describes, and runs them. It also holds the runtime engine and the `tessere` command that every distribution is built on.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. Most people use it through a distribution, such as [`@tessere/runtime`](../runtime), and its `tessere` command; use it directly to build a distribution, or to run Tessere services from your own code.

## Installation

```bash
npm install @tessere/framework
```

Requires Node.js 24 or later.

## Building a distribution

A distribution is an npm package that holds a `services.yaml`, depends on this package and on the components it wires, and has a bin that runs the `tessere` command with the distribution. [`tessere-distro init`](../distro) writes them for you, and `tessere-distro update` keeps `services.yaml` in step with the components you install. The bin is:

```js
#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { main, readDistribution } from '@tessere/framework';

// The distribution of this package: its name and version from package.json,
// and the services.yaml beside it.
process.exitCode = await main(readDistribution(fileURLToPath(new URL('..', import.meta.url))));
```

`main` parses the command line and runs the command, `validate`, `run`, `bundle` or `test`, and resolves with the exit code. `tessere --version` prints the distribution's name and version, and the system log names them when a service starts. [Building a distribution](../../docs/distro.md) has the whole package, and its image.

## Running scripts

`Runtime`, the runtime engine, runs scripts on a distribution, as the `tessere` command does:

```ts
import { Runtime } from '@tessere/framework';
import { distribution } from '@tessere/runtime';

const runtime = await Runtime.create(distribution);
const { diagnostics, project } = await runtime.start('index.tess');
for (const diagnostic of diagnostics) console.error(String(diagnostic));
// ...
await runtime.close();
```

`runtime.validate(script)` only checks a script, `runtime.bundle(script, { target })` writes it as one file, and `runtime.test(path)` runs the tests of a path. A distribution must declare a `Logger` shared service, such as `@tessere/logger`'s.

## Usage

Without a script, a service starts in three steps:

```ts
import { once } from 'node:events';
import { Builder, Processor, ServiceLocator } from '@tessere/framework';

// 1. Set up the service locator from a distribution's service definition:
//    the component packages and shared services its services.yaml lists.
const locator = await ServiceLocator.create('./services.yaml');

// 2. Build the components a service model describes, such as one that
//    @tessere/dsl produced from a script.
const project = await new Builder(locator).build(model);

// 3. Start the listeners, which handle each request in a session of the
//    store the components were given. Stop them again on Ctrl+C or SIGTERM.
const processor = new Processor(project, logger, locator.context);
await processor.start();
await Promise.race([once(process, 'SIGINT'), once(process, 'SIGTERM')]);
await processor.stop();
await locator.close();
```

Neither `ServiceLocator` nor `Builder` knows about particular components. The service locator creates each one as its package's `manifest.yaml` says, so a distribution can add components without changing the framework.

### Execution context

Everything that handles one incoming request runs in an execution, which the framework keeps in an `ExecutionContextStore`, on `AsyncLocalStorage`. An execution holds the values expressions read: `config`; `session`, with the `id` the framework makes and what a listener's `Session` block takes from the request; `workflow` and `vars`, which the listener sets as it goes; and the request itself. The service locator creates the store, and gives it to every component and shared service that names `$context` in its arguments, as `IExecutionContext` from `@tessere/core`: the logger reads each record's session, workflow and step from it, and the workflow sets its scope in it. Only the `Processor` starts executions: it gives each listener `execute` in the `ListenerContext` it starts it with, and `workflowResolver`, which runs a workflow by its id. What a listener does with an event, such as running handlers, is its own.

Give the `Processor` the store the components were given, `locator.context`, so that they read the executions the listeners start. When you construct a `ServiceLocator` in code, create the store first, give it to the shared services that need it, such as the logger, and pass it as `context`:

```ts
const context = new ExecutionContextStore();
const logger = new Logger('info', context, [new ConsoleSink(undefined, true, 'stdout', 'json')]);
const locator = new ServiceLocator({ root: 'Project', components, services: { Logger: logger }, engines, context });
```

### Events

A component reports what happens to the application through events, which its manifest declares under `events`, each with a level and a message. A type that names `$events` in its `construct.args` gets an emitter of its own, which accepts only those events. The framework delivers every event to the subscribers that `services.yaml` names, such as the logger, which writes them to the app log:

```yaml
events:
  subscribers: ['@Logger']
```

A subscriber is a shared service with a `receive(event)` method (`IEventSubscriber` in `@tessere/core`). It is called synchronously, so it can read the session context of the code that emitted the event. A subscriber that throws doesn't affect the component or the other subscribers. When you construct a `ServiceLocator` in code, pass the subscribers as `subscribers`.

### Creating components in code

The service locator also creates components without a script. It checks the values against the type's schema first. A string where the schema expects a number, an integer or a boolean is converted if it is written exactly as that value, such as `"8080"`:

```ts
const listener = await locator.instantiate('HttpListener', {
  id: 'api',
  properties: { Config: { port: '8080' }, Routes: [route] },
});
```

A value that doesn't match fails with an error naming the property and the value, such as `Config.port must be an integer, not 'abc'`.

## License

[GPL-3.0-only](LICENSE)
