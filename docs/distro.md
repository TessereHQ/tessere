# Building a distribution

This guide is for distribution maintainers: the engineers who decide which components an organization's scripts can use, and who build, version and publish the Tessere that runs them. It explains what a distribution is, how to set one up and choose its components, and how to publish it as an npm package, a Docker image, or both. It assumes you know npm and, for images, Docker. You don't need to know how Tessere works inside; to write a component of your own, see [Writing a component](internals.md#writing-a-component) in Internals.

> Tessere is in early development. The service definition and the tools described here can still change between minor versions.

## Contents

- [What a distribution is](#what-a-distribution-is)
- [Setting one up](#setting-one-up)
- [Choosing its components](#choosing-its-components)
- [The service definition](#the-service-definition)
- [The system log](#the-system-log)
- [The tessere command](#the-tessere-command)
- [Giving the skill chapters](#giving-the-skill-chapters)
- [Publishing it](#publishing-it)
- [Testing it](#testing-it)
- [The Standard Distribution](#the-standard-distribution)

## What a distribution is

A **distribution** is Tessere packaged for an organization: `@tessere/distro` and a chosen set of components. `@tessere/distro` brings what every distribution needs: the `tessere` command, and with `@tessere/runtime`, on which it is built, the runtime engine, which validates and runs a script, and the DSL. The distribution brings the choice of components, which decides which blocks scripts can use.

Build your own to offer other components, such as a connector to a system only your organization has, or fewer, such as leaving out a listener your services must never offer. Tessere has no plugins: a distribution runs only the components built into it (RT-008), and a component package it doesn't depend on isn't even installed with it, so it adds nothing to what you deploy.

A distribution is an npm package of four files:

| File                   | What it holds                                                                                                                                                                                                                                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package.json`         | The name and version the distribution reports (DIST-004); its `bin`, whose name is that of its command, `tessere` unless you [name another](#naming-its-command); and as dependencies `@tessere/distro`, every component the distribution offers and the libraries of its [helpers](#helpers), and nothing else |
| `services.yaml`        | Its **service definition**: the components scripts can use, and the shared services, such as the logger, that are injected into them                                                                                                                                                                            |
| `bin/tessere.js`       | The file of its `bin`, which runs the `tessere` command of `@tessere/distro` with the distribution                                                                                                                                                                                                              |
| `Dockerfile`, optional | Builds the distribution's image from its package                                                                                                                                                                                                                                                                |

The components are listed twice, as dependencies in `package.json`, which decide what is installed, and in `services.yaml`, which decides what scripts can use, and the two must agree. Each package `services.yaml` names is loaded from the distribution's own folder, as Node.js finds packages for a file there, so it must be a dependency of the distribution, even one that another dependency also brings. You don't keep the two in step by hand: the [`tessere distro`](../packages/distro) commands do, from `package.json`.

## Setting one up

The `distro` commands, `init`, `update` and `check`, are part of the `tessere` command of every distribution, since they come in `@tessere/distro`, the package that every distribution's command comes from. Start from the Standard Distribution, `@tessere/tessere`, whose command you run with `npx` or install globally. Create the package, give it the name that the distribution reports, and set the distribution up:

```bash
mkdir acme-tessere && cd acme-tessere
npm init -y
npm pkg set "name=@acme/tessere"
npx @tessere/tessere distro init
npm install
```

With the Standard Distribution installed globally, `tessere distro init` does the same. `init` adds `@tessere/distro` to the dependencies of the package, not to its devDependencies, since the bin needs it whenever it runs and the distribution's image installs no devDependencies. Once `npm install` has installed the packages, the distribution has a command of its own, which you use from then on: `node bin/tessere.js`, or `npx tessere`, which runs the package's own bin. Either way, the `distro` commands are those of the `@tessere/distro` that the distribution installs. The `distro` commands act on the folder that `--dir` names, the working folder by default, whichever distribution's command runs them, and like `export`, they don't read the `.env` file of the working folder.

The distribution's command is then `tessere`. To give it another name, [name it](#naming-its-command) before you run `init`.

`init` adds to the package:

- **The bare minimum, as dependencies:** `@tessere/distro`, and the components every script needs: `service`, `config`, `workflow`, `logger`, `sink-console`, `expression-javascript` and `test`. Each is at the range of the major of `@tessere/distro`, `^0` before 1.0. Each Tessere package has a version of its own, and the range admits every release of the major, so npm installs the latest of each. The lockfile then keeps the versions installed, until `npm update` moves them.
- **Ranges that admit the major.** Within major 0, `npm install` of a Tessere package saves a range such as `^0.6.0`, which npm reads as 0.6.x only, so the distribution would never get `0.7.0`. `init` widens it to `>=0.6.0 <1.0.0`, as it does any such range of a Tessere package.
- **The fields of a distribution:** `"type": "module"`, in place of the `commonjs` that `npm init` writes, since the bin is an ES module; a `bin` named `tessere`, unless the package [names another](#naming-its-command); `files` and `engines`.
- **The files:** `bin/tessere.js`, a `services.yaml` that wires the bare minimum, with comments that say what each part is for, and mounts one [helper](#helpers), `util.uuid()`, from Node.js, on the JavaScript engine, and a `Dockerfile`.

It never changes what is there already: a dependency, a field or a file that exists is kept. The exceptions are the type `commonjs`, `@tessere/distro` as a devDependency, which it moves to the dependencies, and the ranges it widens. It refuses a package of type `commonjs` that has `.js` files of its own, and names the first: the type decides how Node.js runs them, so make them ES modules, or rename them to `.cjs`, and set `"type": "module"` yourself. It refuses a `package.json` without a name or a version too, since the distribution's command needs both to run.

Once `npm install` has installed the packages, `node bin/tessere.js --version` runs the distribution's command, and prints its name and version, `@acme/tessere 1.0.0`. Run `node bin/tessere.js distro check` to see that `services.yaml` loads: it prints `services.yaml is up to date`.

The bare minimum runs no script yet, because a script's `Service` needs at least one listener, which is the first component to choose.

### Naming its command

The distribution's command is named after its package's `bin` (DIST-014): `tessere`, unless you name another. With the name `tessere`, scripts, documentation and Dockerfiles written for one distribution work on any other, but two distributions with the same command can't both be installed globally on one machine. Give yours a name of its own if your users also have the Standard Distribution, as the CLI Distribution does, whose command is `tessere-cli`.

Name it in `package.json` before you run `init`:

```bash
npm pkg set "bin.acme=bin/acme.js"
npx @tessere/tessere distro init
```

Afterwards, use that command: `node bin/acme.js distro update`.

`init` then writes `bin/acme.js` rather than `bin/tessere.js`, and a `Dockerfile` whose entrypoint is `acme`, and adds no `tessere`. It takes a `bin` for the distribution's command if its file isn't there yet, or imports `@tessere/distro`. A `bin` that does something else, such as a tool of your own, is kept, and a `tessere` added beside it. But a command of another name that isn't the only `bin` of its package still calls itself `tessere` in its help, and the [VS Code extension](#the-tessere-command) doesn't find it by itself, so leave other tools out of the package.

The file is an ES module, so its name ends in `.js` or `.mjs`. To rename the command of a distribution that is set up, change the name of its `bin` in `package.json`, and the entrypoint in its `Dockerfile`. This guide calls the command `tessere` whatever its name.

## Choosing its components

Choose the components as the dependencies of the package: install those the distribution offers, uninstall those it doesn't, then bring `services.yaml` in step:

```bash
npm install @tessere/listener-http @tessere/connector-http @tessere/connector-postgres
node bin/tessere.js distro update
npm install
```

A component of your own, such as Acme's `@acme/connector-mainframe`, is installed the same way, from the registry you publish it to ([Writing a component](internals.md#writing-a-component)).

`update` prints each change it made, such as `+ component @tessere/connector-postgres`, or that `services.yaml` was up to date. It also widens, in `package.json`, the range `npm install` gives a Tessere package within major 0, such as `^0.2.1`, which admits 0.2.x only, to `>=0.2.1 <1.0.0`, which admits every later release of the major. The last `npm install` brings `package-lock.json` in step with the new range, as `update` says. In `services.yaml`, `update` changes only the parts that follow from the dependencies:

- **Components.** `components` lists every Tessere package among the dependencies whose manifest declares types. An entry that is there keeps its place and form, a new one is appended, and one whose package is no longer a dependency is removed.
- **Root types.** `root` and `testRoot` follow the types the components provide: without `@tessere/test`, there is no `testRoot`, and no `tessere test`.
- **Shared services that packages declare.** A package can declare shared services in its manifest (CORE-044), as the expression engines do: install `@tessere/expression-mustache`, and `update` adds its engine under the indicator `mus`; uninstall it, and `update` removes it again. A service can need another, as `@tessere/expression-coffeescript`'s engine runs on the JavaScript engine, which `update` gives it as its argument: install it without `@tessere/expression-javascript`, and `update` refuses, saying which service is missing. Install `@tessere/telemetry-otel`, and `update` adds its engine, `Telemetry`, and names it under `telemetry`, as [below](#telemetry), and the same for `@tessere/debugger-dap` under `debugger`.

Everything else in `services.yaml` is yours, such as where the system log goes, and `update` keeps it as you write it, comments included. A shared service that is there is never changed. Only `dependencies` count: a component that is a devDependency isn't wired, since the image installs no devDependencies, and `update` warns about it, as it does about `@tessere/distro` as a devDependency.

`update` refuses a change that would break the definition, and says why, without changing anything:

- removing the package of the default expression engine, or of a shared service another one refers to, such as `@tessere/sink-console`, whose `SystemConsole` the logger writes to;
- leaving no shared service named `Logger`, which [the system log](#the-system-log) needs;
- a dependency that isn't installed;
- a definition that doesn't load, which `update` finds by loading the new definition before it writes it.

Commit `services.yaml`: it is part of the distribution's source, and a change to what the distribution offers shows in review. In CI, check that the two are in step:

```bash
node bin/tessere.js distro check
```

It exits with 1, listing what `update` would change, if they aren't, or if the definition doesn't load. It does the same for a range that `update` would widen. Both commands also warn about a component whose manifest leaves a type or an entry without a `description`, naming the first few: editors show what a manifest describes, in hovers and completion, and so does `tessere export components --type`. The warning doesn't change the exit code.

For example, `@acme/tessere` offers HTTP services that use PostgreSQL and Acme's mainframe, and nothing else: no agents, no MCP, no filesystem. After the commands above, and `npm install @acme/connector-mainframe` before `update`, its `package.json`, without the other fields that `npm init` writes, is:

```json
{
  "name": "@acme/tessere",
  "version": "1.0.0",
  "type": "module",
  "dependencies": {
    "@acme/connector-mainframe": "^2.0.0",
    "@tessere/config": "^0",
    "@tessere/connector-http": ">=0.2.1 <1.0.0",
    "@tessere/connector-postgres": ">=0.2.1 <1.0.0",
    "@tessere/distro": "^0",
    "@tessere/expression-javascript": "^0",
    "@tessere/listener-http": ">=0.2.1 <1.0.0",
    "@tessere/logger": "^0",
    "@tessere/service": "^0",
    "@tessere/sink-console": "^0",
    "@tessere/test": "^0",
    "@tessere/workflow": "^0"
  },
  "bin": {
    "tessere": "./bin/tessere.js"
  },
  "files": ["bin", "services.yaml"],
  "engines": {
    "node": ">=24"
  }
}
```

The packages that `init` added are at `^0`, and those that `npm install` added at the range that `update` widened. Both admit every later release of major 0, so `npm update` takes the latest of each. The range of a package that isn't Tessere's, such as Acme's connector, stays as npm wrote it. Before 1.0, a new minor release of a package may break something, so read its changelog before `npm update` takes it.

And its `services.yaml`, without the comments `init` writes in it:

```yaml
root: Service
testRoot: TestSuite

components:
  - '@tessere/service'
  - '@tessere/config'
  - '@tessere/workflow'
  - '@tessere/logger'
  - '@tessere/sink-console'
  - '@tessere/test'
  - '@acme/connector-mainframe'
  - '@tessere/connector-http'
  - '@tessere/connector-postgres'
  - '@tessere/listener-http'

services:
  SystemConsole:
    class: '@tessere/sink-console#ConsoleSink'
    args: ['Writes the system log to stdout.', true, 'stdout', '%env(LOG_FORMAT)%']
  Logger:
    class: '@tessere/logger#Logger'
    args: ['%env(LOG_LEVEL)%', $context, ['@SystemConsole']]
  JavaScriptExpressions:
    class: '@tessere/expression-javascript#ExpressionEngine'
    util:
      uuid:
        from: 'node:crypto#randomUUID'
        varies: true
        description: A random UUID, different on every run.
  Process:
    class: '@tessere/config#ProcessValues'

expressions:
  default: js
  engines:
    js: '@JavaScriptExpressions'

events:
  subscribers: ['@Logger']

process: '@Process'
```

## The service definition

`services.yaml` is the distribution's half of the **service wiring**, the components a distribution can create and how they are injected into one another. The other half is the manifest of each component package, which declares the types the package provides and how each is built. Script authors never see the service definition (DIST-007); their scripts name the types it makes available.

| Key           | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Kept by `update`       |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `name`        | The name the `tessere` command shows for the distribution, such as `Acme Distribution`: in its help, with `--version` and in `tessere export components`. Without it, the command shows the package's name. The system log, telemetry and the export name the package either way (DIST-011)                                                                                                                                                                                        | Yes                    |
| `root`        | The type of a script's root block, `Service` (CORE-023)                                                                                                                                                                                                                                                                                                                                                                                                                            | Yes                    |
| `testRoot`    | The type of a test file's root block, `TestSuite`, which `tessere test` checks as part of the script it tests                                                                                                                                                                                                                                                                                                                                                                      | Yes                    |
| `components`  | The component packages. The distribution's types are those of all their manifests, and two packages that provide the same type name are an error. An entry `{ package, exclude: [Type] }` leaves types out (CORE-022)                                                                                                                                                                                                                                                              | Yes                    |
| `services`    | Shared services, created once and injected wherever a manifest names them: each a `class`, written as `<package>#<export>`, and its constructor `args`, in which `@Name` is another shared service, `%env(NAME)%` an environment variable, `$context` the service's execution context, and a whole value `{{ ... }}` an expression. An argument can be a list or an object of these, at any depth (CORE-024). An expression engine's service can have `util`, as [below](#helpers) | Those packages declare |
| `expressions` | The expression engines, each a shared service under the indicator that selects it in a script, as in `(mus){{ ... }}`, and the indicator of the default (CORE-035)                                                                                                                                                                                                                                                                                                                 | Those packages declare |
| `events`      | `subscribers`: the shared services that receive every event, each an `IEventSubscriber` (CORE-041)                                                                                                                                                                                                                                                                                                                                                                                 | Those packages declare |
| `process`     | The shared service that gives what a script's `Config` reads as `process`, an `IProcessValues` (CORE-045). See [below](#process)                                                                                                                                                                                                                                                                                                                                                   | Those packages declare |
| `telemetry`   | The shared service the components record their spans and metrics through, an `ITelemetryProvider` (CORE-047). See [below](#telemetry)                                                                                                                                                                                                                                                                                                                                              | Those packages declare |
| `debugger`    | The shared service that debugs scripts with `tessere debug`, and tests with `tessere test --debug`, an `IDebuggerProvider` (CORE-050). See [below](#debugger)                                                                                                                                                                                                                                                                                                                      | Those packages declare |

When the definition is loaded, the service locator checks that each manifest's types are exported by their package, that every shared service a manifest names exists, and that each type's event declarations are valid. A mistake in the definition fails at load time, naming what is wrong, which is why `update` and `check` load it.

> **Not available yet.** Renaming a type with `rename` (CORE-022).

### Helpers

What expressions find on `util` is yours to choose: the helpers that you mount on an expression engine, under `util` on its shared service (CORE-051), and the libraries they come from are your distribution's dependencies. Each is an export, written `<module>#<export>`, of a module of Node.js, of a package, which must be a dependency of the distribution, or of a file of your own, found from the folder of `services.yaml`:

```yaml
services:
  JavaScriptExpressions:
    class: '@tessere/expression-javascript#ExpressionEngine'
    util:
      # From Node.js, as init mounts it.
      uuid:
        from: 'node:crypto#randomUUID'
        varies: true
        description: A random UUID, different on every run.
      # The whole of a library, after npm install lodash: your call.
      lodash:
        from: 'lodash#default'
        varies: [random, shuffle, sample, sampleSize, now, uniqueId]
      # Helpers of your own: a function, or an object of them.
      slugify: './lib/util.js#slugify'
      acme: './lib/acme.js#default'
```

A script then writes `util.slugify(params.title)`, or `util.acme.sku(params.code)`. A library mounted as it is offers all of itself, such as lodash's `template`, which compiles text to code: to offer only some of a library, or to guard it, such as a date function that refuses to give the current time, write a file of your own that exports what you choose, as the Standard Distribution does. A file of yours must be published with the distribution: list its folder in `files`, as `"files": ["bin", "lib", "services.yaml"]`. It can also be named as a package is, by your distribution's name, once your `package.json` exports it: with `"exports": { "./util": "./dist/util.js" }`, mount `'@acme/tessere/util#slugify'`. Node.js lets a package import itself by its own name, so `services.yaml` needn't name a compiled file in `dist/`, and the Standard Distribution mounts its helpers as `'@tessere/tessere/util#lodash'`. A helper must be a function, a plain object of helpers at any depth, or a function with such properties, as lodash's `_` is. An object of another kind, such as the instance of a class, fails when the definition is loaded: mount its functions instead. An expression can't change a helper: what it finds is a frozen copy.

- **Synchronous.** An expression can't wait, so an `async` function fails when the definition is loaded, and a helper that gives a promise fails the expression that calls it, naming the helper.
- **The same on every run, or `varies`.** A durable workflow replays its steps, so a workflow's `Steps` and `Result` can only use helpers that give the same value for the same arguments (DSL-102). Mark a helper that doesn't with `varies: true`, as `uuid` is, and an expression there that can reach it is `DSL_NOT_ALLOWED`; it remains allowed elsewhere, such as in `Config`. For a library of which only some functions vary, list their paths, as for lodash above. `varies` is yours to get right: an unmarked helper that varies breaks a workflow's replay.
- **Described by you.** A helper's `description`, in the form with `from`, is what `tessere export components --json` and the [agent skill](#giving-the-skill-chapters) say of it. Without one, the skill gives only its name.
- **Checked when a script is validated.** A script that calls a helper you don't mount gets `DSL_INVALID_EXPRESSION`, which lists those you do: `util has no 'slug'. It has: acme, lodash, slugify, std, uuid`. The distribution's export carries what each engine's helpers are, without their code, so that an editor checks them too.
- **Engine by engine.** Each engine calls helpers its own way, so you mount them on each engine that should have them. The JavaScript engine's expressions call them with arguments. Mustache's templates call them as lambdas: `{{util.today}}` writes what the function gives, and `{{#util.upper}}…{{/util.upper}}` calls the function it gives with the section's text, as in [its README](../packages/components/expression-mustache/README.md#helpers). CoffeeScript runs on the JavaScript engine it is given as its argument, and shares its helpers: `util` on CoffeeScript's own service fails when the definition is loaded. An engine of another kind, whose class has no `withUtil`, takes none.
- **Beside Tessere's own.** Every engine that takes helpers also has `util.std`, Tessere's own, whatever you mount, also an engine you mount nothing on (CORE-053): `util.std.url.encode(text)`, `util.std.url.decode(text)`, `util.std.url.query(object)`, `util.std.base64.encode(text)`, `util.std.base64.decode(text)`, `util.std.hash.<algorithm>(text, encoding?)`, `util.std.hmac.<algorithm>(key, text, options?)` and dates and times, `util.std.date`, such as `util.std.date.add(day, { days: 30 })`, as [the Reference](reference.md#javascript) describes them. With dates on `util.std`, a distribution needs no date library of its own. `std` is Tessere's name, so a helper you name `std` fails when the definition is loaded, and `tessere distro check` refuses it.

`update` never changes `util`: the helpers are yours, as the rest of a service you write is. The Standard Distribution mounts helpers of its own on its JavaScript engine, from [`src/util.ts`](../packages/tessere/src/util.ts), with lodash and jsonpath-plus as its dependencies, and none on Mustache.

### process

A script's `Config` reads `process`: facts about the process that runs the service, such as `process.cpus` and `process.workers`, with which a script sizes what it runs to the machine, such as a pool of connections ([Config](reference.md#process) in the reference). Which facts are there is yours to choose. `@tessere/config`, which every distribution has, declares `Process`, a `ProcessValues` that gives `pid`, `arch`, `platform`, `cpus`, `memory`, `hostname`, `worker` and `workers`, and `update` names it in `process`. To give only some of them, list them in its arguments:

```yaml
services:
  Process:
    class: '@tessere/config#ProcessValues'
    args: [[pid, cpus, hostname]]
```

A name `ProcessValues` doesn't have fails when the definition is loaded, and lists those it has. A script that reads a name your distribution doesn't give gets `DSL_UNKNOWN_PROPERTY` when it is validated, which lists the names you give.

To give other facts, such as the region a service runs in, write a class of your own that implements `IProcessValues` from `@tessere/core`, declare it as a shared service, and name it in `process`:

```ts
import { availableParallelism } from 'node:os';
import type { IProcessValues, Schema } from '@tessere/core';

export class AcmeProcess implements IProcessValues {
  readonly schema: Schema = {
    type: 'object',
    properties: [
      { name: 'cpus', schema: { type: 'integer' }, required: true },
      { name: 'region', schema: { type: 'string' }, required: true },
    ],
  };

  getValues() {
    return { cpus: availableParallelism(), region: process.env.AWS_REGION ?? 'local' };
  }
}
```

`worker` and `workers` come from the variables that `tessere run` sets for each worker of a service that runs on [several](reference.md#running-on-several-workers): `TESSERE_WORKER`, the worker's number, from 1, and `TESSERE_WORKERS`, the count. A class of your own can read them too; a process that `tessere run` didn't start as a worker is worker 1 of 1.

`schema` says which names there are and what each holds; it is read when a script is validated, without the service being started. `getValues()` gives the values, as plain data, or a promise of them. The runtime reads them once each time it builds a script, before it evaluates the `Config`, and checks them against the schema: a value that is missing, or of another type, fails the start. Scripts receive a copy of the data, never Node.js's own `process`, so that an expression can't reach the environment or anything else through it. Without `process` in the definition, `process` has no values.

### telemetry

A distribution records the traces and metrics of its components through one shared service, its **telemetry provider**, named under `telemetry`. Each component instance records through a handle of its own, which the runtime takes from the provider when it creates the instance, and which names the instance in all it records. Without a provider, the handles record nothing, and cost nothing.

`@tessere/telemetry-otel` provides one on OpenTelemetry, which the Standard Distribution wires, and which `update` wires for you once the package is a dependency:

```yaml
services:
  Telemetry:
    class: '@tessere/telemetry-otel#OpenTelemetry'
    args: ['%env(TESSERE_TELEMETRY)%']

telemetry: '@Telemetry'
```

Its argument is its switch, off unless it is `true`, so that a service sends nothing to a collector until its operator asks it to. A distribution that always records gives `args: [true]`. Once it is on, OpenTelemetry's own variables, such as `OTEL_EXPORTER_OTLP_ENDPOINT`, configure it ([Telemetry](reference.md#telemetry) in the reference). The runtime starts the provider when it starts a service, never for `validate`, `test` or `bundle`, and flushes it last when the service stops, after the logger, so that the last records of the log are exported too. On several workers, each worker starts its own, and the process that watches them starts one for its own records.

To export the system log over OTLP too, add `@tessere/sink-otel` and give the logger its sink, which exports through the provider:

```yaml
services:
  SystemOpenTelemetry:
    class: '@tessere/sink-otel#OpenTelemetrySink'
    args: ['@Telemetry', 'Exports the system log over OTLP.', true]
  Logger:
    class: '@tessere/logger#Logger'
    args: ['%env(LOG_LEVEL)%', $context, ['@SystemConsole', '@SystemOpenTelemetry']]
```

A platform that collects the service's stdout then gets each record twice: `OTEL_LOGS_EXPORTER=none` turns the sink off.

A provider of your own, such as one for a vendor's agent, implements `ITelemetryProvider` from `@tessere/core`: `forComponent`, which gives each instance its handle, an `ITelemetry`; `current`, the trace and span of the code running now, which the logger writes into each record; `start` and `flush`. Its package's manifest declares it with `telemetry: true` among its `services`, so that `update` names it. A definition whose `telemetry` names a service that isn't one fails when it is loaded.

### debugger

A distribution debugs scripts through one shared service, its **debug session**, named under `debugger`, which `tessere debug` and `tessere test --debug` start, and which pauses executions at a debugger's breakpoints. Each component instance reports its debug points through a handle of its own, which the runtime takes from the session in debug mode only; otherwise, and without a session, the handles do nothing. A distribution without one can't run `tessere debug` or `tessere test --debug`, which say so: a distribution meant only for production can leave it out.

`@tessere/debugger-dap` provides one that speaks the Debug Adapter Protocol, for VS Code and other editors, which the Standard Distribution wires, and which `update` wires for you once the package is a dependency:

```yaml
services:
  Debugger:
    class: '@tessere/debugger-dap#DebugAdapter'
    args: [$context]

debugger: '@Debugger'
```

It takes the service's execution context, in which it keeps the frame each execution is at. `tessere debug` says where it listens, and the token it wants, from `TESSERE_DEBUG_TOKEN` ([Debugging](reference.md#debugging) in the reference).

A session of your own implements `IDebuggerProvider` from `@tessere/core`: `forComponent`, which gives each instance its handle, an `IDebugger`; `start`, which the runtime calls in debug mode once the service is built, with the places where breakpoints go, its config and its secrets, and which resolves once the listeners may start; and `stop`. A session that also implements `IEventSubscriber` (CORE-041) gets, in debug mode, the events that the app log gets, for its debug console (DBG-017), as `@tessere/debugger-dap` does. Its package's manifest declares it with `debugger: true` among its `services`, so that `update` names it. A definition whose `debugger` names a service that isn't one fails when it is loaded.

## The system log

The system log is what Tessere writes about itself as it runs, for the engineers who run it in production. It is the distribution's to configure: a script can't change it (LOG-020). In the definition above:

- `SystemConsole` is the system log's sink. It writes to stdout in the format `LOG_FORMAT` names, `auto` when it is not set: for reading on a terminal, and JSON lines elsewhere (RT-016). Add others, such as a sink for your log platform, to the list in the logger's arguments.
- `Logger` takes the system log's level, here from `LOG_LEVEL`, `$context`, the service's execution context, which the runtime provides, and the sinks.
- Naming `@Logger` among the event subscribers writes the app log, what the application a script describes does. Until a script configures its own, the app log goes to the system log's sinks, from its level (LOG-027).

Every distribution declares a shared service named `Logger`, and it must be `@tessere/logger`'s, or offer the same methods: the runtime engine writes the system log through it, such as the record that names the distribution and its version when a service starts (DIST-004), and `tessere test` records each test's app log through it. `init` writes the logger and its sink, and `update` doesn't add them for you.

> **Not available yet.** Layouts, which shape what each sink writes into an organization's logging standard. [examples/extended/services.yaml](../examples/extended/services.yaml) shows the draft.

## The tessere command

The bin that `init` writes, `bin/tessere.js` or the file that your `bin` names, reads the distribution from its own package, with `readDistribution`, and hands it to `main`, the `tessere` command of `@tessere/distro`, whose exit code becomes the process's:

```js
#!/usr/bin/env node
// bin/tessere.js
import { fileURLToPath } from 'node:url';
import { main, readDistribution } from '@tessere/distro';

process.exitCode = await main(readDistribution(fileURLToPath(new URL('..', import.meta.url))));
```

`readDistribution` takes the name, the version and the command's name from `package.json`, and the `services.yaml` beside it. So `tessere --version` prints `@acme/tessere 1.0.0`, and the system log names it when a service starts. To show people another name, give one in `services.yaml`:

```yaml
name: Acme Distribution
```

`tessere --version` then prints `Acme Distribution 1.0.0`, and the help and `tessere export components` use that name too. The system log, telemetry and the distribution's export still name the package, `@acme/tessere`, which is what identifies the distribution (DIST-004, DIST-011).

The command is named after the package's `bin` (DIST-014), and its help and usage lines call it by that name: `tessere`, or [the name you gave it](#naming-its-command), as `acme validate --script index.tess`. Two distributions whose commands have the same name can't both be installed globally on one machine: install each in a project of its own, and run it with `npx tessere`, or use its image.

Editor support comes with every distribution too. The VS Code extension checks a project's scripts against the distribution that the project uses, by running its `tessere export components --json`, which prints the distribution's export: the manifests of its components and the rest of what checking a script needs. Your own components are then checked as the standard ones are, with nothing more to do. The extension looks for the project's own distribution first, in each folder from the script's up to the workspace folder, in this order:

1. **`./tessere`:** a project that commits a copy of the Docker script with your image as its default gets your distribution in the editor and in a terminal alike.
2. **`node_modules/.bin/tessere`:** a distribution that the project installs, whose command is `tessere`.
3. **A distribution that the folder's `package.json` names, whatever its command is called,** in its `dependencies`, `devDependencies` or `optionalDependencies`: a package that has a `services.yaml` beside its `package.json` and depends on `@tessere/distro`. So keep the two files together in yours, as `init` writes them.

A project that has several can choose another with **Tessere: Select Distribution**. After the project's own, the extension looks for a `tessere` on the `PATH`. Elsewhere, the `tessere.path` setting names the command:

- **A command of another name that is installed globally,** since nothing on the `PATH` says what it is: `"tessere.path": "/usr/local/bin/acme"`.
- **In the distribution's own repository,** such as for the scripts you try your components with, since npm doesn't install a package's own command in its `node_modules`: `"tessere.path": "./bin/tessere.js"`, or the file of your `bin`, in `.vscode/settings.json`.

## Giving the skill chapters

Every distribution has the skill of [`tessere export skills`](reference.md#giving-an-agent-the-skill) at no cost: the command writes it from the distribution's service definition, so it names the blocks, expression engines and helpers that the distribution has, and no others. Components can add to it, with chapters, and so can the distribution itself.

**Chapters of your components.** A component package of your own has a chapter when its `package.json` names one, as [the component SPEC](../packages/components/SPEC.md#a-chapter-for-the-agent-skill) and [Writing a chapter](internals.md#writing-a-chapter) describe. A distribution that depends on the package has it in its skill, with nothing to do, and one that excludes all of the package's types leaves it out. The chapters of the standard components come the same way.

**A chapter of the distribution.** Its own chapter is for what is true of the distribution as a whole: the helpers it mounts, the rules of your organization, how its services are tested and deployed. The [Standard Distribution's](../packages/tessere/skill/chapter.markdown) is an example. Name it in the distribution's `package.json`, under `tessere`, beside its `services.yaml`, and list it in `files`:

```json
{
  "name": "@acme/tessere",
  "version": "1.0.0",
  "tessere": {
    "skill": "skill/chapter.markdown"
  },
  "files": ["bin", "services.yaml", "skill/chapter.markdown"]
}
```

A chapter starts with a `description` that says when to open it, then its title, then its text. It may name any block that the distribution wires, and `util`, since it is the distribution's own:

````markdown
---
description: >-
  Read it before you write any script for Acme: the rules that every service of the organization follows, and what
  util.uuid() is for.
---

# Acme services

Every workflow has a `description`, and every service a `version`.

Give each new record an id with `util.uuid()`. A workflow can't call it, since it varies, so call it where the workflow is
started, and pass the id as a parameter:

```tess
Workflow(@place-order)
  params
    id = {{ util.uuid() }}
    lines = {{ request.body.lines }}
```

Run `tessere test --path .` before you hand a service over. A service whose tests fail isn't deployed.
````

The skill then lists it first, tells the agent to read it before it writes a script, and holds its file as `references/acme/tessere.md`. Name the file `.markdown`, not `.md`: the distribution's image deletes every `.md` file of the packages it installs, and a chapter that ends in `.md` would be missing from the skill that the image exports. Keep the scripts that its code is taken from in the repository and out of `files`, and test them, so that the chapter stays true.

**Giving the skill to your users.** Its users run the distribution's command, `tessere export skills --target .claude/skills/tessere`, in their project, and with the image's Docker script, `./tessere export skills --target .claude/skills/tessere`, which writes into the project's folder. The skill's name is the target's folder, and the skill says which distribution and version it came from. A skill of another distribution in the same folder is refused, so two distributions' skills must go in folders of their own. When you release a new version, tell your users to export it again, as the skill itself tells an agent to.

## Publishing it

As an npm package, publish it as any other: `npm publish`. Its users install it with `npm install -g @acme/tessere`, and get its command, `tessere` or the name you gave it.

As a Docker image, build it from the package with the `Dockerfile` that `init` wrote. It installs the package as npm would, so the image holds the distribution's dependencies and nothing else. Either pack the package, and any dependency that isn't on a registry the build can reach, into the `packages/` folder of the build context, or name the package on the registry:

```bash
# From the package, without publishing it:
mkdir -p image/packages
npm pack --pack-destination image/packages
docker build --file Dockerfile --tag acme/tessere:1.0.0 image

# From the registry, once it is published:
docker build --file Dockerfile --build-arg DISTRIBUTION=@acme/tessere@1.0.0 --tag acme/tessere:1.0.0 .
```

The `Dockerfile` installs the packages without running their install scripts, but for those a component names in its `package.json`, as `@tessere/kafka` names Kafka's client: `"tessere": { "installScripts": ["@confluentinc/kafka-javascript"] }`. So a distribution with the Kafka components gets the client's native binary in its image with nothing to do, and a component of your own that needs a package's install script names it in the same way ([Install scripts](../packages/components/SPEC.md#install-scripts)). Installed with npm, such a distribution needs the script allowed, as the Standard Distribution does: `npm install -g @acme/tessere --allow-scripts=@confluentinc/kafka-javascript`.

The image is built on `node:24-slim`, the latest release of Node.js 24. Add `--pull` to `docker build` to get it, since Docker otherwise uses the one it pulled before, and build the image again from time to time for the fixes of later releases. The image itself has no npm, so [a service image that needs npm packages](user-guide.md#running-in-production) installs them in a build stage of its own.

So a distribution can be published as an npm package, as an image, or as both. On GitHub, a workflow can push the image to GitHub's container registry with its own token, as the [`build-image` and `publish-image` jobs](../.github/workflows/ci.yml) of Tessere's repository do for the Standard Distribution. For users who have Docker but not Node.js, the Standard Distribution's [`tessere` script](../packages/tessere/docker/tessere) runs an image as the `tessere` command, from a project's folder. It runs any distribution's image: set `TESSERE_IMAGE=acme/tessere:1.0.0`, or ship a copy of the script whose default image is yours. The image runs the distribution's command as the entrypoint, as a user that isn't root, in the working folder `/work`, and by default validates and runs the script a service image copies to `/app/script` ([packages/tessere/SPEC.md](../packages/tessere/SPEC.md#4-docker-image)). A service image needs only:

```dockerfile
FROM acme/tessere:1.0.0
COPY ./service /app/script
```

## Testing it

A distribution's tests cover what it adds to its components, not what the components do, which their own packages test. What it adds is its wiring:

- **That its `services.yaml` is in step with its dependencies, and loads.** `node bin/tessere.js distro check` does both; run it in CI.
- **That it names itself.** `tessere --version` prints its name and version, which come from its `package.json`, or its name from its `services.yaml` if that gives one (DIST-004, DIST-011).
- **Any choice its wiring makes,** such as an environment variable passed to a service. `Runtime`, the runtime engine of `@tessere/runtime`, which a distribution's tests add as a devDependency, loads a distribution without its command, so a test can check that a value it doesn't accept is refused:

  ```ts
  import { fileURLToPath } from 'node:url';
  import { readDistribution } from '@tessere/distro';
  import { Runtime } from '@tessere/runtime';

  const distribution = readDistribution(fileURLToPath(new URL('..', import.meta.url)));
  await Runtime.create(distribution, { env: { LOG_FORMAT: 'xml' } }); // rejects
  ```

The Standard Distribution's tests, in [packages/tessere/src](../packages/tessere/src), do only this. Tessere runs scripts on its components end to end in [packages/qa](../packages/qa), a package of its own with a distribution of its own, so that what a distribution wires never changes what those tests check (NFR-019). A distribution with components of its own can test them the same way: in a package beside it, not in the distribution.

## The Standard Distribution

The Standard Distribution, [`@tessere/tessere`](../packages/tessere), is the distribution the Tessere project publishes, with the standard components. It is built as yours is: a `services.yaml`, `@tessere/distro` and the components it wires as dependencies, and a bin that runs the `tessere` command of `@tessere/distro`. The `distributions` step of the repository's `npm run lint` runs `tessere distro check` on it. It differs from what `init` writes only in how it fits the repository: its bin is TypeScript, built into `dist/`, it exports its `distribution` for the repository's scripts and tests, and it has tests of its own.

> **Not available yet.** Building on another distribution's wiring, such as adding to the Standard Distribution's without depending on all of its packages ([OQ-5](../SPEC.md#oq-5-distribution-build-tooling)); and declarations of the system log's sinks and the logger, so that `update` wires them as it wires expression engines.
