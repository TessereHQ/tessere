# @tessere/tessere-cli

Tessere for command-line apps: the CLI Distribution. Install it, write a Tessere script whose root block is `App`, and run it with the `tessere-cli` command. An app's commands map a command line to a workflow or an agent, and write what it gives to the terminal, with an exit code. It comes with the components of the [Standard Distribution](../tessere) that an app uses: the workflow engine, the HTTP, OpenAPI, GraphQL, MCP, filesystem, PostgreSQL, MySQL, MongoDB, Neo4j, Redis, Kafka, AMQP and gRPC connectors, agents with the Anthropic, OpenAI and Bedrock models, and the logger. It has no listeners: an app's commands are its entry points. [services.yaml](services.yaml) lists them.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install -g @tessere/tessere-cli
```

Requires Node.js 24 or later. `tessere-cli --version` names the distribution and its version.

## Usage

An app is a script whose root block is `App`, with at least one `Command`. Each command reads its arguments and options from the command line, calls a workflow or an agent with them, and writes an output: [`@tessere/app`](../components/app) describes them all. Try [examples/hello-app](../../examples/hello-app/index.tess):

```bash
tessere-cli validate --script examples/hello-app/index.tess
tessere-cli run --script examples/hello-app/index.tess -- hello --name Ada
# Hello, Ada!
```

`tessere-cli run` runs the app once, with the command line after `--`, and exits with the app's exit code. Without a command line, the app shows its help, which `@tessere/cli` writes from the commands' descriptions, as it does for the `tessere-cli` command itself. `tessere-cli test` runs an app's tests, as `tessere test` runs a service's.

`%env(NAME)%` and `%secret(NAME)%` in a script's `Config` are read from environment variables, and from a `.env` file in the folder you run `tessere-cli` from. The log goes to stderr, from `warn` up, so that stdout holds only what the app writes. Set `LOG_LEVEL` to `debug` or `info` to see more, and `LOG_FORMAT` to `json` or `pretty` to choose its format. `TESSERE_TELEMETRY=true` records traces and metrics with OpenTelemetry, as in the Standard Distribution.

To debug an app, with breakpoints on its commands, workflows, agents and steps, run it with `tessere-cli debug`, with its command line after `--`, and attach VS Code to it with the Tessere extension:

```bash
tessere-cli debug --script examples/hello-app/index.tess -- hello --name Ada
# Waiting for a debugger on 127.0.0.1:4711
```

### With Docker

The CLI Distribution is also a Docker image, `ghcr.io/tesserehq/tessere-cli`, built from this package with [its Dockerfile](Dockerfile), and published as the Standard Distribution's is. An app's image copies its script to `/app/script`, and runs it with the command line that `docker run` gives:

```dockerfile
FROM ghcr.io/tesserehq/tessere-cli:latest
COPY ./app /app/script
ENTRYPOINT ["/usr/bin/tini", "--", "tessere-cli", "run", "--script", "/app/script/index.tess", "--"]
CMD []
```

```bash
docker build --tag hello-app .
docker run --rm hello-app hello --name Ada
```

## Your own distribution

This package holds no code of its own beyond its wiring: its [services.yaml](services.yaml), whose `root` is `App`, its dependencies, a bin that runs the command of [`@tessere/distro`](../distro) with this distribution, which names it `tessere-cli` after the bin, and a [Dockerfile](Dockerfile). A distribution of apps of your own is a package just like it: `tessere-distro update` sets its root to `App` when it depends on `@tessere/app` and not on `@tessere/service`. See [Building a distribution](../../docs/distro.md).

## License

[Apache-2.0](LICENSE)
