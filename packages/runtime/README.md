# @tessere/runtime

Loads a Tessere distribution, builds the components a service describes, and runs them. It holds the service locator, the builder and the runtime engine that the `tessere` command of every distribution runs scripts on.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. Most people use it through a distribution, such as [`@tessere/tessere`](../tessere), and its `tessere` command, which comes from [`@tessere/distro`](../distro), the package a distribution is built on. Use it directly to run Tessere services from your own code.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/runtime
```

Requires Node.js 24 or later.

## Running scripts

`Runtime`, the runtime engine, runs scripts on a distribution, as the `tessere` command does:

```ts
import { Runtime } from '@tessere/runtime';
import { distribution } from '@tessere/tessere';

const runtime = await Runtime.create(distribution);
const { diagnostics, project } = await runtime.start('index.tess');
for (const diagnostic of diagnostics) console.error(String(diagnostic));
// ...
await runtime.close();
```

`runtime.validate(script)` only checks a script, `runtime.bundle(script, { target })` writes it as one file, and `runtime.test(path)` runs the tests of a path. A distribution must declare a `Logger` shared service, such as `@tessere/logger`'s.

## Usage

To create a service's components with `new` and run them, without a script or a service definition, use [`@tessere/framework`](../framework), which gives them what a distribution would.

Without a script, a service starts in three steps:

```ts
import { once } from 'node:events';
import { Builder, Processor, ServiceLocator } from '@tessere/runtime';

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

Neither `ServiceLocator` nor `Builder` knows about particular components. The service locator creates each one as its package's `manifest.yaml` says, so a distribution can add components without changing the runtime.

### Execution context

Everything that handles one incoming request runs in an execution, which the runtime keeps in an `ExecutionContextStore`, on `AsyncLocalStorage`. An execution holds the values expressions read: `config`; `session`, with the `id` the runtime makes and what a listener's `Session` block takes from the request; `workflow` and `vars`, which the listener sets as it goes; and the request itself. The service locator creates the store, and gives it to every component and shared service that names `$context` in its arguments, as `IExecutionContext` from `@tessere/core`: the logger reads each record's session, workflow and step from it, and the workflow sets its scope in it. Only the `Processor` starts executions: it gives each listener `execute` in the `ListenerContext` it starts it with, and `workflowResolver`, which runs a workflow by its id. What a listener does with an event, such as running handlers, is its own.

Give the `Processor` the store the components were given, `locator.context`, so that they read the executions the listeners start. When you construct a `ServiceLocator` in code, create the store first, give it to the shared services that need it, such as the logger, and pass it as `context`:

```ts
const context = new ExecutionContextStore();
const logger = new Logger('info', context, [new ConsoleSink(undefined, true, 'stdout', 'json')]);
const locator = new ServiceLocator({ root: 'Project', components, services: { Logger: logger }, engines, context });
```

### Events

A component reports what happens to the application through events, which its manifest declares under `events`, each with a level and a message. A type that names `$events` in its `construct.args` gets an emitter of its own, which accepts only those events. The runtime delivers every event to the subscribers that `services.yaml` names, such as the logger, which writes them to the app log:

```yaml
events:
  subscribers: ['@Logger']
```

A subscriber is a shared service with a `receive(event)` method (`IEventSubscriber` in `@tessere/core`). It is called synchronously, so it can read the session context of the code that emitted the event. A subscriber that throws doesn't affect the component or the other subscribers. When you construct a `ServiceLocator` in code, pass the subscribers as `subscribers`.

A component you create with `new`, without the service locator, gets the same emitter from `EventEmitter` and `declarationsOf`, which reads the level and message of each event from the type's manifest, as `@tessere/framework` does:

```ts
const emitter = new EventEmitter('HttpListener', 'api', declarationsOf(type, {}), [logger], context);
```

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

[Apache-2.0](LICENSE)
