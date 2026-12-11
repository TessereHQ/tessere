# @tessere/framework

Tessere from TypeScript: create a service's components with `new`, without a script, and run them. `Tessere` holds what a distribution gives the components of a script: the execution context, the logger, and an emitter for each component's events.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. Most people write scripts and run them with a distribution, such as [`@tessere/tessere`](../tessere). Use this package to wire a service up in your own code instead.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/framework @tessere/core @tessere/service @tessere/config
```

Add the components your service uses too, such as `@tessere/workflow` and `@tessere/listener-http`. Requires Node.js 24 or later.

## Usage

Create `Tessere` with the component packages you use, as a distribution's `services.yaml` lists them. It reads their manifests, without loading their code, for the events each type declares:

```ts
import { Tessere } from '@tessere/framework';

const tessere = await Tessere.create({ components: ['@tessere/workflow', '@tessere/listener-http'] });
```

Then create each component with `new`: first what it can't do without, then an object with the rest, by name. Where its constructor takes `$context`, `@Logger` or `$events` in its manifest's `construct.args`, give it `tessere.context`, `tessere.logger` or `tessere.events(type, id)`:

```ts
import { resolver } from '@tessere/core';
import { DataStep, Workflow } from '@tessere/workflow';

const greet = new Workflow('greet', tessere.context, tessere.events('Workflow', 'greet'), {
  params: { schema: { type: 'object', properties: [{ name: 'name', schema: { type: 'string' }, required: true }] } },
  steps: [
    new DataStep(
      'message',
      resolver((scope) => ({ message: `Hello, ${(scope.params as { name: string }).name}!` })),
    ),
  ],
});
```

Where a script writes an expression, `{{ ... }}`, give a resolver: `resolver` of `@tessere/core` makes one of a function, which gets the names in scope, such as `config` and `params` in a step.

Put the components in a `Service` of `@tessere/service`, and run it. `run` starts the service's listeners, and stops them on Ctrl+C or `SIGTERM`, letting requests in flight finish, then delivers the log:

```ts
await tessere.run(service);
```

`start(service)` and `stop()` do the same in two steps, such as in a test. [examples/hello-typescript](../../examples/hello-typescript/index.ts) is a whole service.

## Logging

The logger writes the system log to stdout, as the Standard Distribution's does: as lines for reading on a terminal, and as JSON lines in a file, a pipe or a container's log. The app log, which the components' events make, goes there too. Two environment variables change it:

| Variable     | Values                                                  | Default |
| ------------ | ------------------------------------------------------- | ------- |
| `LOG_LEVEL`  | `trace`, `debug`, `info`, `warn`, `error` or `fatal`    | `info`  |
| `LOG_FORMAT` | `pretty`, lines for people; `json`; or `auto`, as above | `auto`  |

Give `sinks` to write the log elsewhere, and `env` to read the variables from somewhere other than `process.env`:

```ts
const tessere = await Tessere.create({ components, sinks: [mySink], env: { LOG_LEVEL: 'debug' } });
```

## License

[Apache-2.0](LICENSE)
