# @tessere/qa

The end-to-end tests of the Tessere components: scripts that use them, validated and run by the runtime engine, as a service would run them. A private package of the [Tessere](https://github.com/TessereHQ/tessere) repository, which is never packed or published.

## Why a package of its own

A component's own tests can't run a script: components never depend on the runtime, so the DSL, the service locator and the runtime engine aren't available to them. Those tests check the component's classes directly, with stand-ins for what they're given. Whether a script that uses the component validates, and whether the service it describes behaves as it should, can only be checked above the runtime.

That isn't a distribution's job either. A distribution's tests cover only what it adds: its name and version, its bin, and its wiring (NFR-019 in [SPEC.md](../../SPEC.md)). So the end-to-end tests live here, on a distribution of their own, [services.yaml](services.yaml), which wires the components they use. What the Standard Distribution wires, or where it lives, can't change what they test.

## The tests

- [Scripts.test.ts](src/Scripts.test.ts): what the components' manifests accept and refuse, and the service model they build, for a script that uses much of what they declare.
- [Components.test.ts](src/Components.test.ts): an agent, an MCP server and client, the filesystem listener and connector, and the system log, run end to end.
- [OpenApiListener.test.ts](src/OpenApiListener.test.ts): the OpenAPI listener, from a script and a document of its own.
- [OpenApiConnector.test.ts](src/OpenApiConnector.test.ts): the OpenAPI connector, calling an OpenAPI listener of the same document over a real socket, from a script and documents of its own.
- [Debugging.test.ts](src/Debugging.test.ts): a script debugged with `tessere debug`'s session, from a DAP client of the test's own: a breakpoint, the call stack, variables, evaluating and masked secrets; stepping through a route, a concurrent bundle's threads, a connector's call against a stand-in server and a sub-workflow; pausing at a failure; and tests debugged as `tessere test --debug` runs them, from a test into its agent, whose model is a mock, and the workflow of its tool, with the app log in the debug console.
- [Telemetry.test.ts](src/Telemetry.test.ts): one trace of a request, from an incoming `traceparent` down to the call its workflow makes, exported to an OTLP receiver of the test's own, with the log records of the request carrying its ids, on stdout and over OTLP.

They follow the repository's rules for tests. Every script, document and data file a test uses is its own, written to a temporary directory, never one of the examples or the docs (NFR-018). Every external system, such as a model provider or a database, is a stand-in that runs in the test, so they run wherever `npm test` does (NFR-017).

## Tests against real systems

What only a real system can show, such as how MySQL runs a connector's statements, is tested in [systems](systems), apart from the tests above (NFR-024). With Docker, from the root of the repository:

```bash
npm run test:systems                         # every system
npm run test:systems mysql redis             # only those named
npm run test:systems neo4j -- -t 'signs in'  # options for Jest go after --
```

It starts the systems of [compose.yaml](systems/compose.yaml), which the first time fetches their images, runs the tests of each, and deletes the systems again, however the run ends. It fails, rather than skips, when Docker isn't there or a system doesn't start. Jest's `--watch` and `--watchAll` are refused, since each run needs empty systems. `npm test qa` type-checks these tests, but doesn't run them. CI runs them before each release, and when they change.

To add a system:

1. Add a service to `compose.yaml`, with a health check that passes only once the system is ready, its port on `127.0.0.1` for Docker to pick, and no data kept. A system whose image holds the system alone, as the collector's does, has nothing to run a health check with: its test waits until the system answers instead. A system that tells its clients its own address, as Kafka does, needs its port from `scripts/test-systems.mjs` instead. One that hands the tests what it receives, as the collector does, writes it to a folder that `scripts/test-systems.mjs` makes for the run, and deletes after it. The files that set it up go beside it.
2. Add the user that the tests sign in as to `USERS` in [Systems.ts](systems/Systems.ts), or, for a system without one, such as the collector, only its name to `SystemName`. The file holds what the tests share: `portOf` gives a system's port, and `startService` runs a script against it.
3. Write its tests in a file named after the service, such as `Mysql.test.ts` for `mysql`. `npm run test:systems` finds both by the service's name.

## Adding a test

Import the distribution and run a script on it with `Runtime`, from `@tessere/runtime`:

```ts
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

const runtime = await Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal' } });
const { diagnostics } = await runtime.validate(file);
await runtime.close();
```

When a test needs a component that the distribution doesn't wire yet, add it to the `dependencies` in [package.json](package.json), run `npm install`, and then `./tessere distro update --dir packages/qa`, which adds it to `services.yaml`. The `distributions` step of `npm run lint` checks that the two stay in step.

Run the tests with `npm test qa`, and those against real systems with `npm run test:systems`.
