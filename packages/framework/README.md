# @tessere/framework

Loads a Tessere distribution, builds the components a service describes, and runs them.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. Most people use it through [`@tessere/runtime`](../runtime) and the `tessere` command; use it directly to run Tessere services from your own code.

## Installation

```bash
npm install @tessere/framework
```

Requires Node.js 24 or later.

## Usage

A service starts in three steps:

```ts
import { once } from 'node:events';
import { Builder, Processor, ServiceLocator } from '@tessere/framework';

// 1. Set up the service locator from a distribution's service definition:
//    the component packages and shared services its services.yaml lists.
const locator = await ServiceLocator.create('./services.yaml');

// 2. Build the components a service model describes, such as one that
//    @tessere/dsl produced from a script.
const project = await new Builder(locator).build(model);

// 3. Start the listeners. Stop them again on Ctrl+C or SIGTERM.
const processor = new Processor(project, logger);
await processor.start();
await Promise.race([once(process, 'SIGINT'), once(process, 'SIGTERM')]);
await processor.stop();
await locator.close();
```

Neither `ServiceLocator` nor `Builder` knows about particular components. The service locator creates each one as its package's `manifest.yaml` says, so a distribution can add components without changing the framework.

### Events

A component reports what happens to the application through events, which its manifest declares under `events`, each with a level and a message. A type that names `$events` in its `construct.args` gets an emitter of its own, which accepts only those events. The framework delivers every event to the subscribers that `services.yaml` names, such as the logger, which writes them to the app log:

```yaml
events:
  subscribers: ['@Logger']
```

A subscriber is a shared service with a `receive(event)` method (`IEventSubscriber` in `@tessere/core`). It is called synchronously, so it can read the log context of the code that emitted the event. A subscriber that throws doesn't affect the component or the other subscribers. When you construct a `ServiceLocator` in code, pass the subscribers as `subscribers`.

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
