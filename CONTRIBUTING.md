# Contributing to Tessere

This guide is for people who work on Tessere itself: its packages, its tooling and its documentation. To use Tessere, start with the [README](README.md); to build a distribution, see [Building a distribution](docs/distro.md).

Tessere is a TypeScript monorepo of independently published npm packages under the `@tessere` scope. Three documents go with this one:

- [SPEC.md](SPEC.md), the specification: what each part must do, as requirements. A change in behavior starts there, and each package's own `SPEC.md` has a Status section that says what is implemented.
- [Internals](docs/internals.md): how Tessere is put together, and how to write a component.
- [AGENTS.md](AGENTS.md): the rules that automated tools, and people, follow when they change the repository.

## Packages

| Package                            | Path                                                                                       | Purpose                                                                                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tessere/core`                    | [packages/system/core](packages/system/core)                                               | Shared interfaces and types used across the project                                                                                                                         |
| `@tessere/dsl`                     | [packages/system/dsl](packages/system/dsl)                                                 | Parses and validates Tessere scripts                                                                                                                                        |
| `@tessere/manifest`                | [packages/system/manifest](packages/system/manifest)                                       | Reads component manifests and checks values against them                                                                                                                    |
| `@tessere/schema`                  | [packages/system/schema](packages/system/schema)                                           | The schema language of scripts: checks values, exports JSON Schema                                                                                                          |
| `@tessere/cli`                     | [packages/system/cli](packages/system/cli)                                                 | General-purpose command-line parser and runner                                                                                                                              |
| `@tessere/console`                 | [packages/system/console](packages/system/console)                                         | Console output with color tags and quiet mode                                                                                                                               |
| `@tessere/agent`                   | [packages/components/agent](packages/components/agent)                                     | Agents, prompt steps and the model contract                                                                                                                                 |
| `@tessere/app`                     | [packages/components/app](packages/components/app)                                         | The root of a command-line app: `App`, its commands, their arguments, options and outputs                                                                                   |
| `@tessere/config`                  | [packages/components/config](packages/components/config)                                   | The service's global configuration                                                                                                                                          |
| `@tessere/connector-amqp`          | [packages/components/connector-amqp](packages/components/connector-amqp)                   | AMQP connector                                                                                                                                                              |
| `@tessere/connector-filesystem`    | [packages/components/connector-filesystem](packages/components/connector-filesystem)       | Filesystem connector: reads and writes files inside a sandboxed root                                                                                                        |
| `@tessere/connector-graphql`       | [packages/components/connector-graphql](packages/components/connector-graphql)             | GraphQL connector                                                                                                                                                           |
| `@tessere/connector-grpc`          | [packages/components/connector-grpc](packages/components/connector-grpc)                   | gRPC connector                                                                                                                                                              |
| `@tessere/connector-soap`          | [packages/components/connector-soap](packages/components/connector-soap)                   | SOAP connector                                                                                                                                                              |
| `@tessere/connector-http`          | [packages/components/connector-http](packages/components/connector-http)                   | HTTP connector                                                                                                                                                              |
| `@tessere/connector-openapi`       | [packages/components/connector-openapi](packages/components/connector-openapi)             | OpenAPI connector: an OpenAPI document's operations, each request checked against it                                                                                        |
| `@tessere/connector-mcp`           | [packages/components/connector-mcp](packages/components/connector-mcp)                     | MCP connector: tools of remote MCP servers, for workflows and agents                                                                                                        |
| `@tessere/connector-kafka`         | [packages/components/connector-kafka](packages/components/connector-kafka)                 | Kafka connector                                                                                                                                                             |
| `@tessere/connector-mongodb`       | [packages/components/connector-mongodb](packages/components/connector-mongodb)             | MongoDB connector: documents fixed in the script, values never operators                                                                                                    |
| `@tessere/connector-postgres`      | [packages/components/connector-postgres](packages/components/connector-postgres)           | PostgreSQL connector: SQL fixed in the script, values sent apart                                                                                                            |
| `@tessere/connector-mysql`         | [packages/components/connector-mysql](packages/components/connector-mysql)                 | MySQL connector: SQL fixed in the script, values sent apart                                                                                                                 |
| `@tessere/connector-neo4j`         | [packages/components/connector-neo4j](packages/components/connector-neo4j)                 | Neo4j connector: Cypher fixed in the script, values sent apart                                                                                                              |
| `@tessere/connector-redis`         | [packages/components/connector-redis](packages/components/connector-redis)                 | Redis connector: one command a step, on keys whose shape the script fixes                                                                                                   |
| `@tessere/debugger-dap`            | [packages/components/debugger-dap](packages/components/debugger-dap)                       | The debug session of `tessere debug`: pauses scripts at a debugger's breakpoints, over the Debug Adapter Protocol                                                           |
| `@tessere/expression-coffeescript` | [packages/components/expression-coffeescript](packages/components/expression-coffeescript) | CoffeeScript expression engine                                                                                                                                              |
| `@tessere/expression-javascript`   | [packages/components/expression-javascript](packages/components/expression-javascript)     | JavaScript expression engine                                                                                                                                                |
| `@tessere/expression-mustache`     | [packages/components/expression-mustache](packages/components/expression-mustache)         | Mustache expression engine                                                                                                                                                  |
| `@tessere/listener-amqp`           | [packages/components/listener-amqp](packages/components/listener-amqp)                     | AMQP listener                                                                                                                                                               |
| `@tessere/listener-filesystem`     | [packages/components/listener-filesystem](packages/components/listener-filesystem)         | Filesystem listener: workflows and agents when files change                                                                                                                 |
| `@tessere/listener-graphql`        | [packages/components/listener-graphql](packages/components/listener-graphql)               | GraphQL listener                                                                                                                                                            |
| `@tessere/listener-grpc`           | [packages/components/listener-grpc](packages/components/listener-grpc)                     | gRPC listener                                                                                                                                                               |
| `@tessere/listener-soap`           | [packages/components/listener-soap](packages/components/listener-soap)                     | SOAP listener                                                                                                                                                               |
| `@tessere/listener-http`           | [packages/components/listener-http](packages/components/listener-http)                     | HTTP listener                                                                                                                                                               |
| `@tessere/listener-mcp`            | [packages/components/listener-mcp](packages/components/listener-mcp)                       | MCP listener: workflows and agents as tools for other agents                                                                                                                |
| `@tessere/listener-kafka`          | [packages/components/listener-kafka](packages/components/listener-kafka)                   | Kafka listener                                                                                                                                                              |
| `@tessere/listener-openapi`        | [packages/components/listener-openapi](packages/components/listener-openapi)               | OpenAPI listener: an OpenAPI document's operations, checked against it                                                                                                      |
| `@tessere/listener-schedule`       | [packages/components/listener-schedule](packages/components/listener-schedule)             | Schedule listener: workflows and agents on a cron timetable                                                                                                                 |
| `@tessere/logger`                  | [packages/components/logger](packages/components/logger)                                   | The logger: system and app logging, delivered to log sinks                                                                                                                  |
| `@tessere/model-anthropic`         | [packages/components/model-anthropic](packages/components/model-anthropic)                 | Claude models, through the Anthropic API                                                                                                                                    |
| `@tessere/model-bedrock`           | [packages/components/model-bedrock](packages/components/model-bedrock)                     | Models on Amazon Bedrock, through the Converse API                                                                                                                          |
| `@tessere/model-openai`            | [packages/components/model-openai](packages/components/model-openai)                       | OpenAI models, through the OpenAI Responses API                                                                                                                             |
| `@tessere/openapi`                 | [packages/components/openapi](packages/components/openapi)                                 | Reads OpenAPI documents: their operations, and what is wrong with a request                                                                                                 |
| `@tessere/kafka`                   | [packages/components/kafka](packages/components/kafka)                                     | What the Kafka listener and connector share: the connection, Kafka's client, formats and errors                                                                             |
| `@tessere/amqp`                    | [packages/components/amqp](packages/components/amqp)                                       | What the AMQP listener and connector share: the connection, AMQP's client, formats and errors                                                                               |
| `@tessere/graphql`                 | [packages/components/graphql](packages/components/graphql)                                 | What the GraphQL listener and connector share: schemas, documents and their checks, values against their types, GraphQL over HTTP                                           |
| `@tessere/grpc`                    | [packages/components/grpc](packages/components/grpc)                                       | What the gRPC listener and connector share: `.proto` files, messages as values, metadata, status codes, gRPC's server and client                                            |
| `@tessere/soap`                    | [packages/components/soap](packages/components/soap)                                       | What the SOAP listener and connector share: XML, WSDLs and schemas, messages as values, envelopes and faults, WS-Security and WS-Addressing, SOAP's server and client       |
| `@tessere/service`                 | [packages/components/service](packages/components/service)                                 | The root of a script; instantiates and starts its components                                                                                                                |
| `@tessere/sink-console`            | [packages/components/sink-console](packages/components/sink-console)                       | Console log sink                                                                                                                                                            |
| `@tessere/sink-otel`               | [packages/components/sink-otel](packages/components/sink-otel)                             | OpenTelemetry log sink: records over OTLP, with their trace                                                                                                                 |
| `@tessere/test`                    | [packages/components/test](packages/components/test)                                       | Tests of scripts: test files, mocks and the report of `tessere test`                                                                                                        |
| `@tessere/telemetry-otel`          | [packages/components/telemetry-otel](packages/components/telemetry-otel)                   | OpenTelemetry: records and exports the traces and metrics of components                                                                                                     |
| `@tessere/workflow`                | [packages/components/workflow](packages/components/workflow)                               | Workflow component                                                                                                                                                          |
| `@tessere/runtime`                 | [packages/runtime](packages/runtime)                                                       | The runtime: the service locator, the builder and the runtime engine of every distribution                                                                                  |
| `@tessere/framework`               | [packages/framework](packages/framework)                                                   | Tessere from TypeScript: a service that gives components created with `new` what a distribution gives a script's, and runs them                                             |
| `@tessere/distro`                  | [packages/distro](packages/distro)                                                         | The base of every distribution: the `tessere` command, with its `distro` commands, which set a distribution up and keep its `services.yaml` in step with its `package.json` |
| `@tessere/tessere`                 | [packages/tessere](packages/tessere)                                                       | The Standard Distribution: runs scripts with `tessere`, and its Docker image                                                                                                |
| `@tessere/tessere-cli`             | [packages/tessere-cli](packages/tessere-cli)                                               | The CLI Distribution: runs command-line apps with `tessere-cli`, and its Docker image                                                                                       |
| `@tessere/qa`                      | [packages/qa](packages/qa)                                                                 | The components' end-to-end tests, on a distribution of their own (private, never published)                                                                                 |

Dependencies flow one way: the system packages in `packages/system`, `core`, `dsl`, `manifest`, `schema`, `cli` and `console`, are what Tessere is built from, and every other package may depend on them; components, which a distribution chooses, may depend on them, and on other components only [for the reasons the specification gives](SPEC.md#each-component-stands-on-its-own); the runtime depends on system packages and components, `framework` depends on the runtime and the components it chooses, the logger and the console sink, `distro` depends on the runtime, system packages and components, and a distribution, such as the Standard Distribution, depends on `distro` and the components it includes, and nothing else. A system package depends only on other system packages (SYS-001), `core` on none, and components never depend on the runtime, `framework` or `distro`. Nothing depends on `framework`. Each component stands on its own: code that looks alike in two of them, such as two listeners' handlers or two databases' connectors, stays in each (COMP-001). What components may share belongs in `core`, another system package or the library of their protocol or product, such as `kafka` (COMP-002), not in the runtime. `qa`, the end-to-end tests, depends on the runtime and the components its tests use, and nothing depends on it.

A distribution's tests cover only what it adds: its name and version, its bin and its wiring. Tests that run scripts across components, end to end, go in [packages/qa](packages/qa), on its own distribution (NFR-019 in [SPEC.md](SPEC.md)), and those against real systems, such as databases and brokers, in its [systems](packages/qa/systems) folder (NFR-024).

The VS Code extension in [packages/vscode](packages/vscode) is not an npm package. It is a private workspace, built as a `.vsix` with `npm run vsix`, which highlights `.tess` scripts and checks them as they are typed, against the distribution of their project; [its README](packages/vscode/README.md) says how to install it.

## Repository layout

```
tessere/
├── package.json            Root: npm workspaces and scripts (private, never published)
├── tsconfig.base.json      Compiler options shared by every package
├── tsconfig.json           Solution file: lists every package for `tsc -b`
├── scripts/clean.mjs       Removes all build output
└── packages/
    ├── system/             What Tessere is built from: core, dsl, manifest, schema, cli and console
    ├── components/         What extends Tessere, one folder per component, such as listener-http/
    ├── runtime/            The runtime: the service locator, builder and runtime engine
    ├── framework/          Tessere from TypeScript, on the runtime
    ├── distro/             The base of every distribution: the tessere command, with its distro commands
    ├── tessere/            The Standard Distribution and its Dockerfile
    ├── qa/                 The components' end-to-end tests (private, never published)
    │   └── systems/        Those against real systems, such as databases and brokers
    └── vscode/             The VS Code extension (not an npm package)
```

Each package has the same shape:

```
<package>/
├── package.json            Name, exports, dependencies
├── tsconfig.json           Extends tsconfig.base.json; compiles src/ to dist/
├── README.md               Usage, for people who use the package
├── SPEC.md                 Specification, for people who build it
├── manifest.yaml           Components only: the types the package provides to scripts
├── skill/                  Optional: its chapter of the agent skill, and the scripts that its code is taken from (see Skills)
├── src/                    TypeScript source
└── dist/                   Build output (git-ignored, published)
```

The README of `@tessere/tessere`, `packages/tessere/README.md`, is the exception: it is a copy of the root's [README](README.md), so that npm shows the same text as GitHub. Edit only the root's, and `npm run format` copies it ([scripts/sync-readme.mjs](scripts/sync-readme.mjs)). Its links and images are absolute URLs, since relative ones would break on npm, apart from `[Apache-2.0](LICENSE)` and in-page anchors. The `readme` step of `npm run lint` checks both. A change to the root's README is a change to what `@tessere/tessere` publishes, so it needs a `patch` changeset for it.

## Getting started

Requires the Node version in [.nvmrc](.nvmrc), with the npm it bundles.

`.nvmrc` is the single source of the Node version that developers and CI use. It pins a major and minor version on purpose. Each Node minor release bundles its own npm, and npm versions write `package-lock.json` differently, so `npm ci` in CI can reject a lockfile written with another npm. Pinning the minor version keeps developers and CI on the same npm while still picking up patch releases. When upgrading Node, keep the minor version: change `.nvmrc` to the new `major.minor`, never to a bare major version. Then run `nvm install` and `npm install`, and commit `.nvmrc` with the updated `package-lock.json`.

The images take only the major version from `.nvmrc`: `npm run image` builds them on its latest release, for the fixes of Node.js and its base image (RT-009). They don't need the minor version, since they install a distribution's package without `package-lock.json`.

For a new checkout, run these commands in order:

```bash
nvm use
npm install
npm run build
```

1. `nvm use` selects the Node version expected by the repository.
2. `npm install` installs the root development tools, links every workspace into `node_modules/@tessere/`, and enables the tracked Git hooks through the root `prepare` script. Use `npm ci` instead when reproducing the exact lockfile in CI or a clean checkout.
3. `npm run build` confirms that the toolchain works, type-checks every package, and creates the `dist/` files that other workspaces import.

`npm install` also runs the install script of Kafka's client, `@confluentinc/kafka-javascript`, which the root `package.json` allows (`allowScripts`), and which downloads the client's native binary from GitHub. npm runs that script only when it installs the client, so the root `prepare` script checks the binary after every install, and downloads it if it is missing (`scripts/install-kafka-client.mjs`): `npm install` adds a binary that an earlier install left out. An install that doesn't run scripts at all, such as one with `--ignore-scripts` or with `ignore-scripts=true` in an `.npmrc`, runs neither, and one that can't reach GitHub can't download the binary: the tests of `@tessere/kafka` and `packages/qa` that run the client then fail, with an error that says so. They are never skipped (NFR-017). Run `npm install` again, with scripts, where GitHub can be reached. See [Kafka's client](packages/components/kafka/README.md#kafkas-client).

The workspace links point to the package folders, so packages use each other's local code without publishing. Opening one of those links shows the whole package, `src/` included, but imports resolve only to the compiled `dist/` through each package's `exports` field.

That means a package sees changes in another package only after it is rebuilt. While developing, keep a watcher build running:

```bash
npx tsc -b --watch
```

## Development workflow

Run all commands from the repository root. The commands have different roles, so they do not all need to run after every edit.

### Normal change

Use this order while implementing and verifying a change:

1. **Build during development.** Run `npm run build <package>` for a quick type check and to refresh the package output consumed by other workspaces. For continuous feedback, run `npx tsc -b --watch` instead.
2. **Format before checking.** Run `npm run format` after editing. It rewrites supported files, which prevents the later formatting check from failing on changes Prettier can fix automatically.
3. **Run static checks.** Run `npm run lint`. It builds first, then runs type-aware ESLint, checks Prettier formatting, detects circular runtime imports, validates the scripts of the [examples](examples), the [docs](docs) and the packages' `skill/` folders against their distributions, type-checks the examples in TypeScript, checks that each distribution's `services.yaml` is in step with its `package.json`, checks the agent skill's chapters and base, and the skill that `tessere export skills` makes of them (see [Skills](#skills)), checks that each component's `SPEC.md` specifies its debugging (DBG-011), checks the pending changesets (see [Changesets](#changesets)), checks the packages' licensing and the licenses of what they install (see [Licensing](#licensing)), and checks that the README of `@tessere/tessere` is the same as the root's, whose links are absolute. Tests never use those scripts or the chapters' (NFR-018 in [SPEC.md](SPEC.md)), so this is what keeps them valid.
4. **Run behavior tests.** Run `npm run test:cov`. It builds packages and type-checks tests without emitting them before Jest executes them, then fails if a package's tests cover less than 80% of its code (NFR-016). `npm test` runs the same tests without measuring coverage, which is quicker while working.
5. **Verify distributable packages.** Run `npm run test:packages` last. It cleanly packs every workspace but the private `qa`, checks the archive contents, installs the tarballs into a temporary offline consumer, then verifies runtime imports and TypeScript declarations.

The final verification sequence is therefore:

```bash
npm run format
npm run lint
npm run test:cov
npm run test:packages
```

`npm run lint`, `npm test`, `npm run test:cov`, `npm run test:types`, and `npm run test:packages` each include the build work they require so every command is safe to run independently. Lint and test use TypeScript's incremental output; the package test intentionally starts from clean output to catch stale-file problems.

### Cleaning stale output

`npm run clean` is a recovery and maintenance command, rather than a routine first step. Use it after deleting or renaming source files, or after a failed build may have left partial output, then rebuild:

```bash
npm run clean
npm run build
```

`npm run pack` and `npm run release` clean the packages they pack or publish automatically, so they do not require a separate clean command.

### Command reference

| Command                    | When to use it                      | Purpose                                                                                                                                                                                                                                                                                                     |
| -------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run build`            | During implementation               | Type-checks and builds packages in dependency order with `tsc -b`; unchanged packages are skipped.                                                                                                                                                                                                          |
| `npm run format`           | After editing, before lint          | Copies the root's README to `@tessere/tessere`, then rewrites repository files into the configured Prettier format.                                                                                                                                                                                         |
| `npm run lint`             | Before tests and commits            | Builds, runs type-aware ESLint, checks formatting, checks circular imports, validates the example scripts, checks the distributions' `services.yaml`, the agent skill, the pending changesets, the licenses and the README of `@tessere/tessere`.                                                           |
| `npm test`                 | After static checks                 | Builds packages, type-checks tests without emitting them, then runs Jest.                                                                                                                                                                                                                                   |
| `npm run test:cov`         | After static checks; before commits | Runs `npm test` with code coverage of every source file, writes HTML, LCOV and JSON reports to `reports/coverage/`, also per package, and fails below the 80% minimum per package (NFR-016).                                                                                                                |
| `npm run test:types`       | After changing tests; in CI         | Builds packages and type-checks tests without emitting them, without running Jest.                                                                                                                                                                                                                          |
| `npm run test:packages`    | After tests; before a release       | Exercises clean packaging and validates archive contents, runtime imports, and consumer type declarations for all published packages.                                                                                                                                                                       |
| `npm run clean`            | When generated output may be stale  | Deletes `dist/` and `tsconfig.tsbuildinfo` so the next build starts clean.                                                                                                                                                                                                                                  |
| `npm run circular`         | When investigating import structure | Runs only the madge circular-import check; type-only imports are ignored.                                                                                                                                                                                                                                   |
| `npm run pack`             | To inspect release artifacts        | Cleans and builds, then creates package tarballs. Pass `--dry-run` to inspect contents without writing tarballs.                                                                                                                                                                                            |
| `npm run changeset`        | When a change needs a release       | Writes a changeset: the packages a change releases, their levels, and the line for their changelogs. `-- --empty` writes one that releases nothing (see [Changesets](#changesets)).                                                                                                                         |
| `npm run changeset:check`  | Before opening a pull request       | Fails if the branch changes a package's published files and no changeset of the branch names it. CI runs it on pull requests.                                                                                                                                                                               |
| `npm run version:packages` | Only in a release                   | Versions the packages from the pending changesets, writes their changelogs and updates the lockfile (see [Versioning](#versioning)). CI runs it for the Version Packages pull request.                                                                                                                      |
| `npm run release`          | Only in a release                   | Publishes to npm the versions that aren't published yet, tags them and creates the GitHub release (see [Releasing](#releasing)). CI runs it; `-- --dry-run` says what it would do, and `-- --deprecate` deprecates a faulty release. This is the only command in the table that changes an external system. |
| `npm run image`            | To build a distribution's image     | Packs a distribution, by default `@tessere/tessere`, and the workspace packages it depends on, and builds its Docker image from them, as `ghcr.io/<owner>/<name>:<version>` and `:latest`, the name the image is published under. Options for `docker build` go after `--`. Needs Docker.                   |
| `npm run test:image`       | After changing the image; in CI     | Builds the Standard Distribution's image and checks it: `--version`, commands on mounted files, its user, and a service image that starts and stops. Needs Docker.                                                                                                                                          |
| `npm run test:systems`     | After changing a connector; in CI   | Starts real systems, such as MySQL or an OpenTelemetry Collector, with Docker Compose, runs the end-to-end tests of `packages/qa/systems` against them, and deletes them again: all of them, or those named, as in `npm run test:systems mysql redis`. Options for Jest go after `--`. Needs Docker.        |
| `npm run prepare`          | Normally run by `npm install`       | Configures Git to use `.githooks/`, and downloads the native binary of Kafka's client if it is missing; it rarely needs to be invoked directly.                                                                                                                                                             |

### Selecting packages and passing options

The build, clean, lint, circular, test, test:cov, test:types and pack commands accept package selectors. Name a package by its folder (`core`), npm name (`@tessere/core`), or repository-relative path:

```bash
npm run lint core
npm test workflow runtime
npm run build runtime          # also builds the packages runtime depends on
npm run pack core -- --dry-run # cleanly build and inspect one package
npm test core -- --watch       # flags for Jest go after --
npm run lint core eslint       # only the named lint steps: eslint, prettier, circular, specs, examples, distributions, skills, changesets, licenses, readme
npm run test:cov dsl           # coverage of one package
```

Options for TypeScript, Jest or npm pack go after `--`, as shown above. `npm run lint` instead accepts the step names `eslint`, `prettier`, `circular`, `specs`, `examples`, `distributions`, `skills`, `changesets`, `licenses`, and `readme`; with no step names it runs all ten, except that naming packages skips `examples`, `distributions`, `skills`, `changesets`, `licenses`, and `readme`, which check no package. `npm run lint -- --no-eslint` runs the same steps without `eslint`. `npm run format`, `npm run test:packages`, `npm run changeset`, `npm run changeset:check`, `npm run version:packages`, `npm run release`, and `npm run prepare` always operate at repository level and do not accept package selectors.

The scripts live in [scripts/](scripts) and find the packages through the `references` in the root `tsconfig.json`, so package manifests need no scripts of their own.

The pre-commit hook runs the last three verification commands (`lint`, `test:cov`, and `test:packages`) in that order, and stops at the first that fails with a last line naming it. It checks formatting but does not rewrite files, so run `npm run format` yourself first. When tests fail, `test:cov` ends with Jest's failure summary and reports no coverage. `npm install` enables the hook by setting `core.hooksPath`. The [CI workflow](.github/workflows/ci.yml) runs the same checks on every push to `main` and every pull request, in jobs side by side, `eslint`, `lint`, `test` and `packages`, and its `check` job passes only when all four do. To finish sooner, it runs ESLint in a job of its own (`npm run lint eslint`), and the other lint steps in the `lint` job (`npm run lint -- --no-eslint`). Its `test` job skips the type-check of the tests and runs Jest in four workers (`npm run test:cov -- --no-types --maxWorkers=4`), and its `packages` job type-checks them with `npm run test:types`. It also runs `npm run changeset:check` on a pull request, which the hook leaves out so that the first commits of a piece of work aren't held up, and `npm run test:image` in a job of its own, which the hook leaves out because it needs a Docker daemon and network access. For the same reason the hook leaves out `npm run test:systems`, which a job of its own runs before each release, on the Version Packages pull request, and on a pull request that changes those tests, `scripts/test-systems.mjs` or the workflow. On a pull request, another job builds the images of both distributions and scans them for known vulnerabilities (see [Scanning the images](#scanning-the-images)). On a push to `main` whose checks pass, further jobs publish the images, one for each distribution (see [Publishing](#publishing)).

## TypeScript setup

- **Shared options** live in [tsconfig.base.json](tsconfig.base.json): strict mode, `module: esnext` with `moduleResolution: bundler`, declaration files and source maps. Every package is a `composite` project, so `tsc -b` can build them separately and in order.
- **Test files** are excluded from package builds. [tsconfig.tests.json](tsconfig.tests.json) checks tests without emitting output during `npm test`. [tsconfig.lint.json](tsconfig.lint.json) extends it with the packages' sources, so that ESLint lints them all in one program rather than one per package, which took twice the memory.
- **Build order** comes from `references`. The root [tsconfig.json](tsconfig.json) lists every package, and each package lists the packages it imports from.
- **Packages are ES modules** (`"type": "module"`). Relative imports omit the extension: `import { x } from './x'`. After `tsc -b`, the build adds `.js` (or `/index.js`) to relative imports in `dist/`, so the output runs in Node and type-checks for consumers using `nodenext`.
- **Bins are executable** after each build, as npm makes them when it installs a package, so that the workspace's links in `node_modules/.bin`, such as `tessere-cli`, run in the repository: `npx tessere-cli` runs the workspace's build.
- **Type-only imports need the `type` keyword**, because `verbatimModuleSyntax` is on: `import type { Component } from '@tessere/core'`.
- **Jest test functions are globals**, but ES module tests that use `jest.fn()` or other `jest` APIs must import `jest` from `@jest/globals`. The `jest` object is not injected globally in ES modules.

## Adding a component

1. Choose `<name>` following the [component naming conventions](packages/components/SPEC.md#naming), such as `connector-kafka`. Create `packages/components/<name>/` with `src/index.ts`, plus a `package.json`, `tsconfig.json`, `README.md`, `LICENSE` and `NOTICE` copied from an existing component, a `SPEC.md` for the component's specification (see [packages/components/SPEC.md](packages/components/SPEC.md)), whose [Debugging](packages/components/SPEC.md#debugging) section says which debug points the component reports, or why it has none, before the component is built (DBG-011), and a `manifest.yaml` declaring the types it provides to scripts (see [Component manifests](packages/system/manifest/SPEC.md)). In `package.json`, update `name` (`@tessere/<name>`), `description`, `keywords`, `homepage` and `repository.directory`, and keep `"tessere": { "manifest": "manifest.yaml" }`, and `manifest.yaml` and `NOTICE` in `files`.
2. Add `{ "path": "packages/components/<name>" }` to the `references` in the root [tsconfig.json](tsconfig.json).
3. Run `npm install` to link the new workspace.

To make one package depend on another, for example `workflow` on `core`:

1. Add the dependency: `npm install @tessere/core -w @tessere/workflow`.
2. Add `{ "path": "../../core" }` to the `references` in `packages/components/workflow/tsconfig.json`.

Use `dependencies`, not `devDependencies`, for other `@tessere` packages, including ones imported only for types. The published `.d.ts` files import from them, so consumers need them installed. A package that only tests use, such as a component a test's own service definition loads, is a `devDependency`, with a `references` entry so that it is built before the tests run.

## Skills

`tessere export skills` writes a skill in the [Agent Skills](https://agentskills.io) format, from which a coding agent learns to write scripts for a distribution (CLI-014, SKILL-001 to SKILL-005 in [SPEC.md](SPEC.md#76-agents-that-write-scripts)). It is made of the base, [packages/distro/skill/base.markdown](packages/distro/skill/base.markdown), which every distribution has, and the chapters that packages publish. [Writing a chapter](docs/internals.md#writing-a-chapter) shows a package's files, and [the distro SPEC](packages/distro/SPEC.md#5-the-skill) how the skill is composed. [SPEC.md](SPEC.md#76-agents-that-write-scripts) names the packages that have a chapter: add one there when you write it.

To write or change a chapter, or the base, write the script first, then the fence:

1. **Write the script and its tests.** The code of a chapter is taken from `skill/index.tess`, and its tests are `skill/index.test.tess`, both beside the chapter, outside `files`. Run `./tessere validate --script packages/<package>/skill/index.tess` and `./tessere test --path packages/<package>/skill`. A script may use blocks that its chapter doesn't name, such as a `Service` that needs a listener to validate.
2. **Then the chapter.** Each fence labelled `tess` is an excerpt of one of the `.tess` files beside it, with a line `// ...` for the lines left out. Never change code in a fence: change the script, and copy the excerpt. A contract that the script reads, a `.proto`, `.graphql`, `.wsdl` or `.xsd` file beside it, is excerpted the same way, in a fence labelled `proto`, `graphql` or `xml`, with `# ...` for the lines left out of GraphQL and `<!-- ... -->` for those of XML. Other fences are labelled `bash`, `json`, `yaml` or `console`.
3. **Read the result.** `./tessere export skills --target .tmp/skill/tessere` writes the skill as an agent reads it.

What the checks refuse, in the `skills` step of `npm run lint` ([scripts/check-skills.mjs](scripts/check-skills.mjs)):

- a chapter that is missing, that `files` doesn't publish, or whose frontmatter is more than a `description` of at most 300 characters, or that doesn't start with its title, its only `#` heading;
- a code fence that isn't closed, that has no label, a `tess` fence that isn't an excerpt of a script beside it, which the `examples` step has validated and tested, or a `proto`, `graphql` or `xml` fence that isn't one of a contract beside it;
- a block, in a fence or in inline code, that no manifest has, or that a distribution with the chapter may not have: only the chapter's own package's and those of `@tessere/config`, `@tessere/workflow`, `@tessere/logger`, `@tessere/sink-console` and `@tessere/test` (SKILL-004), and never `util` in a `tess` fence, whose helpers a distribution chooses. A distribution's own chapter may name whatever its `services.yaml` wires, and `util`;
- a link that isn't absolute, since a chapter is exported without the files around it, and a link to this repository whose file or heading doesn't exist;
- a skill that `tessere export skills` writes in the wrong format, that doesn't name every block of the distribution, whose links break, or that differs when it is exported again.

**Changing a block means looking at its chapter.** A pull request that changes a block, the language or the command, such as renaming an attribute or changing how a step behaves, updates the chapter, or the base, in the same pull request. The checks catch a block that no longer exists, and an excerpt that no longer matches its script, but not an attribute renamed in inline code or a sentence that is no longer true. Search the chapters for the name.

**A chapter is published,** so it needs a changeset, for the package whose chapter it is: `minor` for a new chapter, which adds to what the package publishes, and `patch` for a correction ([The level of a change](#the-level-of-a-change)). A change to the script that its code is taken from, which isn't published, needs none.

## Licensing

Tessere is under the Apache License 2.0. NFR-020 to NFR-023 in [SPEC.md](SPEC.md#16-licensing) are the rules; in practice:

- **Every package** has `"license": "Apache-2.0"` in its `package.json`, and copies of the root `LICENSE` and `NOTICE`, kept the same as them, with `NOTICE` in its `files` (see [What's published](#whats-published)). `npm run test:packages` fails for a package whose tarball lacks either.
- **Every package's README** has the beta notice, `> **Tessere is currently in BETA release. Any release may include breaking changes.**`, at the start of its installation section, or after its introduction when it has none, until 1.0; and it ends with a `## License` section, `[Apache-2.0](LICENSE)`.
- **A new dependency** of a published package, and every package it installs, must be under a permissive license, such as MIT, ISC, BSD, Apache-2.0 or BlueOak-1.0.0 (NFR-021). `package-lock.json` records the license of each package it adds, so `git diff package-lock.json | grep '"license"'` lists them. The GPL, the AGPL, the SSPL, the Business Source License and licenses that forbid commercial use rule a dependency out; the LGPL, MPL-2.0 or EPL-2.0 need a decision, recorded in the package's `SPEC.md`. Name the library and its license in the component's `SPEC.md`, and in a proposal say why its license is fine.
- **Code or content copied from another project,** such as an example page, keeps its copyright notice and carries its license's full text, in the file and in what the package serves from it (NFR-022), as `packages/components/listener-graphql/src/Graphiql.ts` does. A credit line isn't enough: MIT, BSD and Apache-2.0 all ask for the license's text to go with a copy.
- **Bundles and images:** `npm run vsix` writes the licenses of the third-party packages it bundles into the `.vsix`, and fails for one that has no license file (EXT-017). Anything else that bundles third-party code must do the same, and the image keeps the license and notice files of what it installs (NFR-023).
- **`LICENSE`, `NOTICE` and the `license` fields** are the project's legal terms: they change only when the maintainers decide so.
- **The `licenses` step of `npm run lint`,** and so the pre-commit hook and CI, checks the first three rules ([scripts/check-licenses.mjs](scripts/check-licenses.mjs)): each package's `license`, `LICENSE`, `NOTICE` and `files`; the beta notice and the `License` section of the root's README and the released packages'; and the license of every third-party package that a released package installs, as `package-lock.json` resolves them, the VS Code extension's included. A package that may be used under another license all the same, such as `caniuse-lite`, whose CC-BY-4.0 covers data, is listed in its `EXCEPTIONS`, with why. Copied code and bundles are left to review. At 1.0 the beta notice leaves the READMEs, and the check.

## Changesets

Every package shares the major version (VER-001), and within it has a version of its own, which moves only when the package changes. A pull request that changes what a package publishes says so in a changeset: which packages it changes, the level of the change in each, and the line for their changelogs. `npm run version:packages` turns the pending changesets into versions and changelogs. [The release proposal](docs/proposals/release.md) describes the whole process; releasing from CI isn't set up yet.

### The level of a change

A change is breaking only when it changes what a script, a distribution or a component written for an earlier release relies on. That is the public surface:

- **The script language:** its syntax, the step types, the expression engines and their builtins, and the types and settings that components' manifests declare.
- **Each package's API:** what its `exports` give, and the types it publishes, the Core interfaces above all.
- **The file formats:** `manifest.yaml` and `services.yaml`.
- **The commands:** the commands, options, exit codes and environment variables of `tessere`, its `distro` commands included, and their output meant for programs.
- **What a running service emits:** the fields of log records and the data of events.
- **Where it runs:** the Node.js versions in `engines`, and the platforms of the image.

What isn't exported or documented isn't on the surface: modules reached by a path into `dist/`, the wording of messages meant for people, the layout of the repository, and the tests.

| Change                                                                                                                                                                                                                                                                                                              | From 1.0                               | Within major 0                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | --------------------------------------------------- |
| **Breaking.** Removes, renames or changes the meaning of anything on the surface: a script that validated no longer validates, or behaves differently; a setting becomes required; a default changes; a Core interface that components implement gains a method; `engines.node` rises; an image platform is dropped | A new major of every package (VER-003) | `minor`, with a line that starts with **Breaking:** |
| **Feature.** Adds to the surface without changing what is there: a component, a step type, an optional setting, an export, a command or option, an expression builtin; or deprecates something that keeps working                                                                                                   | `minor`                                | `minor`                                             |
| **Fix.** Makes behavior match the specification and the docs, without changing the surface: a bug fix, faster code, a refactoring, or an update of a third-party dependency that changes nothing on the surface                                                                                                     | `patch`                                | `patch`                                             |
| **No release.** Tests, `SPEC.md`, `examples/`, `docs/`, CI, `scripts/`, `packages/qa`                                                                                                                                                                                                                               | —                                      | —                                                   |

- **One bump per release.** A package is released once, at the highest level among its pending changesets: ten fixes make one patch, and a feature among them makes a minor.
- **Major 0 promises no compatibility.** A minor release within it may break something, and says so: a breaking change is never a patch, and its line starts with **Breaking:**.
- **A new major moves every package at once** (VER-001, VER-003). The `changesets` lint step refuses `major`, since how a major is prepared isn't decided yet.
- **Stricter validation** that rejects scripts it used to accept breaks them, even when the specification never allowed them. From 1.0 it comes as a warning first, and becomes an error only in the next major. Within major 0 it may become an error in a minor, marked as breaking, though a warning first is kinder where it costs little.
- **A new method on a Core interface that components implement,** such as `IListener`, is breaking. Within major 0 it is a minor of Core, marked as breaking, released together with the components that implement it. A method on an interface that only Tessere implements, such as `IServiceLocator`, or an optional method, is a feature.
- **A new major of a third-party dependency** is breaking when it changes what users see, such as the database servers it supports, and a fix otherwise.

### Writing changesets

`npm run changeset` asks for the packages, their levels and the text, and writes a file in `.changeset/`. A changeset can be written by hand too:

```md
---
'@tessere/listener-http': minor
---

A response can be streamed, with `stream`.
```

- **One for each change.** A pull request that lets the HTTP listener stream a response, and fixes how the HTTP connector reports a timeout, adds two changesets, so that each change has its own line in its own changelog. One changeset can name several packages when the same line suits them all.
- **What needs one:** a change to what a package publishes, the files of its `files` field, with its `package.json`, `README.md` and `LICENSE`, and the `src/` its `dist/` is built from, apart from tests. For the VS Code extension, `tessere`, it is what its `.vsix` holds, and the `src/` it bundles. A change to the root's `README.md` is one to `@tessere/tessere`'s, which is a copy of it, and needs a `patch` for it. A change to `SPEC.md`, the examples, the docs, CI, the scripts or `packages/qa` needs none.
- **An empty changeset** goes with a change to published files that shouldn't release anything, such as a comment, or an update of devDependencies alone: `npm run changeset -- --empty`.
- **The line is for the package's users:** what they can do now, or what works now, in their terms rather than the implementation's.
- **The author answers for them,** as for the tests and the docs of a change. Agents keep them current as they work (see AGENTS.md), and the `/changeset` skill has an agent review a branch's changes and bring its changesets up to date. Reviewers check the levels and the text with the code, above all whether a change is breaking.
- **Dependabot** can't write changesets. The [Dependabot changesets workflow](.github/workflows/dependabot-changesets.yml) adds them to its pull requests, pushed by [the release bot](#the-release-bot): a `patch` for each package whose dependencies an update changes, and an empty changeset when it changes a released package's `package.json` otherwise, as its devDependencies. An update that changes no released package, such as one of the root's devDependencies or of a GitHub Action, needs none, and gets none. When a new major of a dependency changes what users see, raise the level before merging.

Two checks keep them right:

- **The `changesets` step of `npm run lint`,** and so the pre-commit hook and CI, refuses a changeset that names an unknown or private package, other than the extension, a level other than `patch` or `minor`, or no text for the packages it names. It also refuses a range between packages that doesn't admit every release of the major (see [Versioning](#versioning)).
- **`npm run changeset:check`** compares the branch, uncommitted changes included, with the commit where it left `main`, and refuses one that changes a package's published files without a changeset that names it, unless the branch adds an empty changeset. CI runs it on pull requests. The pre-commit hook doesn't, so that the first commits of a piece of work aren't held up.

### Versioning

`npm run version:packages` versions the packages from the pending changesets:

1. It adds a changeset for the Standard Distribution when a package it ships is released, directly or through its dependencies, at the highest level among them, listing each with its new version. It adds one for the VS Code extension, which bundles the Standard Distribution's export, whenever the distribution is released, at its level.
2. It runs `changeset version`, which gives each package its next version, writes its `CHANGELOG.md` and deletes the changesets.
3. It updates `package-lock.json`, and formats what changed with Prettier. It must run with the npm of `packageManager`, as any change to the lockfile does.

The changelog lines link the pull request, its commit and its author when `GITHUB_TOKEN` is set, as in CI, and are the changesets' text otherwise, which is enough to preview a release. Changelogs stay in the repository: `files` doesn't include them.

**Ranges between packages** admit every release of the major: `^0` within major 0, or `>=0.y.z <1.0.0` when a package needs `0.y.z` at least, since npm reads `^0.y.z` as `0.y.x` only; from 1.0, `^x.y.z`. `npm install <package> -w <workspace>` writes `^0.y.z`, so give the range by hand; the `changesets` lint step refuses any other form. Versioning never changes them, and fails if `changeset version` would. Raise a minimum only when a package needs something a newer release added: that is a change of its own (VER-002), with its changeset.

## Publishing

Every package is published to the public npm registry, under the `@tessere` scope, and only by CI, through npm's trusted publishing: no npm token is stored anywhere, and each version carries a provenance attestation that ties it to the commit and the workflow run that built it. Installing `@tessere/tessere` installs `@tessere/distro`, the runtime and the standard components. The Standard Distribution's Docker image is published to GitHub's container registry. The VS Code extension, a `.vsix`, isn't published to npm: `npm run version:packages` versions it with the packages, but it isn't released, or tagged, until CI publishes it to the Visual Studio Marketplace (see [Planned setup work](#planned-setup-work)). See [the release proposal](docs/proposals/release.md).

### Releasing

1. **The Version Packages pull request.** On each push to `main` whose checks pass and that leaves changesets pending, CI's `versions` job opens a pull request titled "chore(release): version packages", or updates the one that is open, with the release bot's token, so that CI checks it, against real systems too (`npm run test:systems`). It runs `npm run version:packages` (see [Versioning](#versioning)), so its diff is the whole release: the new versions, the changelogs and the lockfile.
2. **Merging it releases.** A maintainer chooses when to release by choosing when to merge it. CI's checks run on the merge, and then its `release` job runs `npm run release`, in the environment `npm`, which the packages' trusted publishers name, and only while the repository variable `NPM_PUBLISH` is `true`.
3. **The images.** The `build-image` jobs then build the images of the Standard Distribution and the CLI Distribution, one for each architecture, and the `publish-image` jobs, one for each distribution, publish them, each with the tags of its release.

`npm run release` ([scripts/release.mjs](scripts/release.mjs)) releases each version of a public package that isn't tagged yet:

- it publishes those that aren't on the registry, cleanly built, with lifecycle scripts off, those a package depends on first. Each distribution, the Standard Distribution and the CLI Distribution, goes after the packages it depends on, with an `npm-shrinkwrap.json` that it writes from the registry once they are published, so that installing a release of it installs exactly the versions it was released with, the packages it gets through its dependencies included;
- once every one is published, it tags them on the commit, as `@tessere/<name>@<version>`;
- it creates one GitHub release, "Tessere `<version>`", on the Standard Distribution's tag, whose notes gather the new section of the changelog of each package tagged with it. A release without the Standard Distribution, which only a package it doesn't ship can bring about, gets a GitHub release on each package's tag instead.

A release that fails partway is finished by running the job again, or by the next push to `main`: the script skips what is published, and tags only once everything is. So CI never cancels a run on `main`. `npm run release -- --dry-run` says what it would publish, tag and release, and packs what it would publish, changing nothing.

| Build                            | Image tags                                                     |
| -------------------------------- | -------------------------------------------------------------- |
| Each push to `main`              | `:main`, `:sha-<commit>`                                       |
| Each release of the distribution | also `:<x.y.z>`, `:<x.y>`, from 1.0 also `:<x>`, and `:latest` |

The image of a release is installed from the registry, as npm installs the release, from its shrinkwrap; other builds of `main` are installed from the packages of the commit, as `npm run image` installs them. Both are built for `linux/amd64` and `linux/arm64`, each on a runner of its own architecture, and no tag moves until both are built. `:latest`, which [docker/tessere](packages/tessere/docker/tessere) runs, is the latest release, and `:main` the latest build of `main`. A version's tag never moves; the tags of a line, such as `:0.4`, and `:latest` move to each release. The jobs log in with the workflow's own `GITHUB_TOKEN`, so they need no secret. The registry creates the image's package on the first push, linked to this repository through the image's `org.opencontainers.image.source` label, and private: an owner of the organization makes it public once, in the package's settings, so that it can be pulled without logging in.

### Fixing a release

A published version can never be changed, and its number never reused; Tessere never unpublishes one, since users' lockfiles, caches, images and other packages may depend on it. A faulty release is fixed forward:

1. **The fix** goes out in the next release of the package, usually a patch, through a changeset and the Version Packages pull request, as any change does. npm's `latest` dist-tag and the image's `:latest` move to it.
2. **Deprecate the faulty version** of each package concerned, and of the Standard Distribution that shipped it, with a message that names the version to use instead, which npm shows to anyone who installs it. A maintainer with two-factor authentication, logged in to npm, runs:

   ```bash
   npm run release -- --deprecate @tessere/connector-http@0.4.0 @tessere/tessere@0.6.0 "Fixed in @tessere/connector-http 0.4.1 and @tessere/tessere 0.6.1."
   ```

   `-- --dry-run` after the message says what it would deprecate.

### Scanning the images

[Grype](https://github.com/anchore/grype) scans the images of both distributions for known vulnerabilities (RT-026), in their npm packages, in Node.js and in the Debian packages of the base image:

- **On a pull request,** CI's `scan-image` job builds both images and scans them. It fails for a vulnerability of high or critical severity that has a fix, and prints a table of them. No other job needs it, since an advisory can appear at any time for something the pull request didn't change: such a finding is best fixed in a pull request of its own.
- **Every day,** the [Scan images workflow](.github/workflows/scan-images.yml) scans the published `:latest` and `:main` of both. The findings that have a fix, of any severity, are under **Security → Code scanning**, as alerts, which should close once no scan finds them. `:latest` and `:main` can share the alert of a finding in Node.js or a Debian package. One in an npm package usually has an alert for each tag, since a release's packages are installed in another folder than those of a build of `main`. The run's summary has a table of all of them, those without a fix included. Findings don't fail the run. A maintainer can also start it by hand, from the **Actions** tab.

What to do about a finding depends on where the package comes from:

- **A Debian package or Node.js** comes with the base image, whose latest release every build uses (RT-009). So once the base image has the fix, building again is enough: run the job again, and `:main` gets the fix with the next push to `main`.
- **An npm package** is a dependency. When the ranges of the packages that depend on it allow the fixed version, building again installs it. Otherwise, upgrade the package that asks for the old one.
- **In `:latest`,** either needs a release, since a published image never changes: a release of the distribution, with a changeset for it if no package changes otherwise (see [Changesets](#changesets)).
- **A finding that can't be fixed yet, and does no harm in the image,** can be accepted: add a rule to [.grype.yaml](.grype.yaml), as narrow as it can be, with the reason and the issue that tracks the fix, and remove it when that issue is closed. The file says how. Every scan leaves out what it accepts. Don't dismiss the alert instead: that doesn't make the pull request's scan pass, and leaves no reason in the repository.

To scan by hand, [install Grype](https://oss.anchore.com/docs/installation/grype/), and run it from the repository root, so that it reads `.grype.yaml`:

```bash
# An image built from your checkout, as CI scans it. Needs Docker.
npm run image -- --tag tessere:scan
grype docker:tessere:scan --only-fixed --fail-on high

# A published image. Leave out --only-fixed to see what has no fix too, and add
# --show-suppressed to see what .grype.yaml accepts.
grype registry:ghcr.io/tesserehq/tessere:latest --platform linux/amd64 --only-fixed
```

### What's published

- **What's published:** the JavaScript and the type declarations in `dist/`, `README.md`, `LICENSE`, `NOTICE` and `package.json`, set by the `"files"` field, and each distribution's `npm-shrinkwrap.json`, which only a release writes, and which Git ignores. The TypeScript sources in `src/` aren't published, nor the source maps and declaration maps the build writes for working in the repository, which would point to them; nor are test files. `npm run test:packages` fails for a package that packs one. Check a package with `npm run pack <name> -- --dry-run`.
- **License text:** each package has its own copies of the root `LICENSE` and `NOTICE`, because npm doesn't include the root files in workspace packages, and lists `NOTICE` in its `files`, since npm includes a `LICENSE` of its own accord but not a `NOTICE`. Keep the copies identical.
- **Clean build before publishing:** `npm run pack` and `npm run release` delete the packages' `dist/` and incremental build state, then run `tsc -b`. This removes output left behind by deleted or renamed source files. Package manifests remain declarative and contain no lifecycle scripts.
- **Validate packages:** `npm run test:packages` checks the real tarballs before release, including stale-file removal, required files, test exclusions, runtime imports and consumer type checking. CI and the pre-commit hook run this check too.
- **Version ranges:** a package depends on another `@tessere` package at `^0`, every release of major 0. When it needs something a newer release added, it raises the minimum, to `>=0.y.z <1.0.0`, since npm reads `^0.y.z` as `0.y.x` only; from 1.0, to `^x.y.z` (see [Versioning](#versioning)).
- **Access:** scoped packages are private by default. Each package sets `"publishConfig": { "access": "public" }`.

### Setting up releases

An owner of the organization sets up what CI needs to release. npm sets up a package's trusted publisher only once the package exists, and a new trusted publisher expires unless it publishes within 2 days. So the first version of each package is published by hand, and each package gets its trusted publisher just before the first release that CI publishes of it.

1. **The release bot,** which opens the Version Packages pull request (see [The release bot](#the-release-bot)).
2. **The environment `npm`,** in the repository's settings, under **Environments**. Its protection rules can say who may run a release.
3. **The first version of each package, published by hand.** A maintainer with two-factor authentication, logged in to npm with access to the `tessere` organization, runs `npm run release -- --dry-run`, then `npm run release -- --publish-only`, from a clean checkout of `main`, with the npm of `packageManager`. It publishes as CI would, the Standard Distribution's shrinkwrap included, and leaves the tags and the GitHub release to CI. A failure stops it, and running it again goes on where it stopped. npm asks for two-factor authentication for each package it publishes, and again for each package `--protect` and `--trust` change: the 5-minute skip that npm's browser page can offer didn't appear for the first release, so expect to confirm each one. npm processes a new package for some minutes before it serves it: the shrinkwrap waits for that, and a run that stops on it goes on where it stopped once `npm view <package>@<version>` shows the version.
4. **Two-factor authentication for publishing,** and no tokens, for each package: `npm run release -- --protect`, with the same npm and login. CI's trusted publishing isn't affected.
5. **Turn publishing on:** in the repository's settings, under **Secrets and variables → Actions → Variables** (not Secrets), a repository variable `NPM_PUBLISH`, set to `true`. Then CI's `release` job tags what was published by hand, creates its GitHub release, and tags the image with its version: on the next push to `main`, or when the run of the commit it was published from is run again.

From then on, before merging a Version Packages pull request, a maintainer gives each package that it releases for the first time from CI a trusted publisher: the repository's `ci.yml`, in the environment `npm`, allowed to publish directly, since a new one only allows staged publishing. On the pull request's branch, with the npm of `packageManager`, logged in:

```bash
git fetch origin && git checkout <the pull request's branch>
npm run release -- --trust --dry-run   # the packages whose versions aren't published yet
npm run release -- --trust
```

Then merge within 2 days. `npm run release -- --trust <package> ...` names the packages instead, and npmjs.com has the same setting in each package's settings. npm refuses a package that has a trusted publisher already, which `npm trust list <package>` shows: the script names those, and goes on with the rest. A release that fails for a package without one is finished by adding it and running the `release` job again. npm adds provenance only to what a public repository publishes, so the versions released before this one went public have none: 0.1.0 of every package, and 0.2.0 of `@tessere/distro` and `@tessere/tessere`.

A package added after the first release, or renamed, isn't on npm yet, so it can't have a trusted publisher, and CI can't publish it: its first version is published by hand, as the first release's were, right after the pull request that adds it is merged. On a clean checkout of `main`, with the npm of `packageManager`, logged in, `npm run release -- --dry-run` names only that version, `npm run release -- --publish-only` publishes it, and `npm access set mfa=publish <package>` requires two-factor authentication for it, as `--protect` does for every package. If CI's `release` job ran first and failed on it, run the job again once it is published: it tags the version. The package gets its trusted publisher with the others, on the branch of the next Version Packages pull request that releases it. A renamed package's old name gets no more versions: once the new one is released, `npm deprecate <old-name> "<message>"` deprecates every version of it, telling its users where it went. `npm run release -- --deprecate` takes only packages that the repository still publishes, so it refuses the old name.

### The release bot

The release bot is a GitHub App of the TessereHQ organization, whose commits and pull requests show as `tessere-release-bot[bot]`. The [Dependabot changesets workflow](.github/workflows/dependabot-changesets.yml) pushes with its token, because a push with a workflow's own `GITHUB_TOKEN` starts no workflow, so CI wouldn't check the changesets it adds; a push with an App's token does. CI's `versions` job opens the Version Packages pull request with it too, so that CI checks that pull request as well.

An owner of the organization sets it up once:

1. **Create the App** in the organization's settings, not your own, under **Developer settings → GitHub Apps → New GitHub App** (`https://github.com/organizations/TessereHQ/settings/apps/new`). An App created in a personal account's settings can be installed only on that account; to move one to the organization, use **Advanced → Transfer ownership of this GitHub App** in its settings.
   - **GitHub App name:** `Tessere Release`. App names are unique across GitHub. The workflows read the bot's name from its token, so another name works too.
   - **Homepage URL:** `https://github.com/TessereHQ/tessere`.
   - **Identifying and authorizing users:** no Callback URL, and none of its boxes ticked but **Expire user authorization tokens**, which GitHub ticks itself and can stay. The App acts as itself, never on behalf of a user.
   - **Post installation:** no Setup URL, and **Redirect on update** cleared.
   - **Webhook:** clear **Active**, which makes **Webhook URL** and **Secret** unnecessary. The App receives no events: the workflows ask for its token when they run.
   - **Repository permissions:** **Contents** and **Pull requests**, both **Read and write**. GitHub adds **Metadata**, read-only, by itself. Nothing else.
   - **Where can this GitHub App be installed?** **Only on this account.**
2. **Note its Client ID**, on the App's **General** page.
3. **Generate a private key**, under **Credentials → Key pairs** in the App's settings, which downloads a `.pem` file.
4. **Install it:** **Install App** → TessereHQ → **Only select repositories** → `tessere`.
5. **Store both as secrets of the repository,** for Actions and for Dependabot, since a workflow that Dependabot starts sees only Dependabot's secrets. Then delete the `.pem` file.

   ```bash
   gh secret set RELEASE_BOT_CLIENT_ID --repo TessereHQ/tessere --app actions --body '<client ID>'
   gh secret set RELEASE_BOT_CLIENT_ID --repo TessereHQ/tessere --app dependabot --body '<client ID>'
   gh secret set RELEASE_BOT_PRIVATE_KEY --repo TessereHQ/tessere --app actions < '<file>.pem'
   gh secret set RELEASE_BOT_PRIVATE_KEY --repo TessereHQ/tessere --app dependabot < '<file>.pem'
   ```

   Without `gh`, the repository's settings do the same: **Secrets and variables → Actions → New repository secret**, then **Secrets and variables → Dependabot → New repository secret**, giving `RELEASE_BOT_PRIVATE_KEY` the whole `.pem` file, its `-----BEGIN` and `-----END` lines included.

To replace the key, generate a new one, update both `RELEASE_BOT_PRIVATE_KEY` secrets, then delete the old key in the App's settings.

## Planned setup work

Not needed yet, but worth doing as the project grows:

- **The extension on the Marketplace:** CI releases the npm packages and the image (see [Releasing](#releasing)). Publishing the VS Code extension to the Visual Studio Marketplace follows [the release proposal](docs/proposals/release.md).
- **A `check` script:** one command that runs lint and tests, used by both the pre-commit hook and CI so they can't drift apart. A single command script (`scripts/tessere.mjs <command>`) could replace the per-command scripts at the same time.
- **Editor setup:** commit `.vscode/extensions.json` recommending the ESLint and Prettier extensions, and `.vscode/settings.json` turning on format-on-save.
- **Dependency advisories:** `npm audit` reports only `tar` 7, which Kafka's client, `@confluentinc/kafka-javascript`, installs, and which is used only to unpack the client's native binary when the client is installed. An override to `tar` 8 clears the report, but breaks that install, so update the client once a release of it uses `tar` 8, and remove the rule of [.grype.yaml](.grype.yaml) that accepts `tar` in the images. See [#386](https://github.com/TessereHQ/tessere/issues/386).
- **TypeScript 7:** the project stays on TypeScript 6.0, the last release with the JavaScript compiler API, which TypeScript 7 gets back only in 7.1. typescript-eslint, ts-jest and madge use that API, as do [scripts/test.mjs](scripts/test.mjs) and [scripts/workspace.mjs](scripts/workspace.mjs). `typescript` is pinned to `~6.0.3` because typescript-eslint supports only versions below 6.1, and the root `overrides` gives madge, whose peer range stops at TypeScript 5 but which runs on 6, the project's version; remove that override once madge's range includes it. Dependabot skips major TypeScript updates; upgrade by hand once these tools support 7.
