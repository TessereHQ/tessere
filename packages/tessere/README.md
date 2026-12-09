# @tessere/tessere

Tessere, the Standard Distribution. Install it, write a Tessere script, and run it with the `tessere` command. It comes with the standard components: the workflow engine, the HTTP, OpenAPI, GraphQL, MCP, schedule, filesystem, Kafka, AMQP and gRPC listeners, the HTTP, OpenAPI, GraphQL, MCP, filesystem, PostgreSQL, MySQL, MongoDB, Neo4j, Redis, Kafka, AMQP and gRPC connectors, agents with the Anthropic, OpenAI and Bedrock models, and the logger. [services.yaml](services.yaml) lists them.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install -g @tessere/tessere
```

Requires Node.js 24 or later. `tessere --version` names the distribution and its version.

## Usage

Check a script, and see any problems with their file and line:

```bash
tessere validate --script ./index.tess
```

Start the service it describes. It runs until you press Ctrl+C, and then lets requests in progress finish:

```bash
tessere run --script ./index.tess
```

For a first service, try [examples/hello-workflow](../../examples/hello-workflow/index.tess): it answers `POST /hello` with a greeting that a workflow builds.

```bash
tessere run --script examples/hello-workflow/index.tess
curl -X POST localhost:8080/hello -H 'content-type: application/json' -d '{"name":"Ada"}'
# {"message":"Hello, Ada!"}
```

### Environment variables

`%env(NAME)%` and `%secret(NAME)%` in a script's `Config` are read from environment variables. The service doesn't start if one isn't set, unless it has a default: `%env(NAME, "default")%`. For local development, put them in a `.env` file in the folder you run `tessere` from; variables that are already set win.

The service logs to stdout: the system log, about the service itself, and the app log, about what your script does, such as each request it answers. In a terminal, it writes lines for reading, in color; in a file, a pipe or a container's log, JSON lines. Set `LOG_FORMAT` to `json` or `pretty` to have one of them wherever the log goes, or `auto` (the default) to choose by where it goes. Set `LOG_LEVEL` to `trace`, `debug`, `info` (the default), `warn`, `error` or `fatal` to choose how much. A script can give its app log its own sinks and level with a `Logger` block; see [`@tessere/logger`](../components/logger).

Set `TESSERE_TELEMETRY` to `true` to record traces and metrics with OpenTelemetry, and export them over OTLP to where `OTEL_EXPORTER_OTLP_ENDPOINT` says, `http://localhost:4318` by default. OpenTelemetry's other variables configure it too, such as `OTEL_SERVICE_NAME`; the [User Guide](../../docs/user-guide.md#traces-and-metrics) has the details. It is off by default.

To debug a script, with breakpoints on its routes, workflows, agents and steps, run it with `tessere debug`, and attach VS Code to it with the Tessere extension, which can also launch it for you. `tessere test --debug` debugs its tests in the same way. The [User Guide](../../docs/user-guide.md#debugging) has the details.

```bash
tessere debug --script ./index.tess
# Waiting for a debugger on 127.0.0.1:4711
```

A service runs on one CPU. Set `TESSERE_WORKERS`, or give `tessere run` `--workers`, to run it on several workers, processes that share its listeners' ports: a number, such as `4`; `0`, for one for each CPU; or a share of the CPUs, such as `50%`. The [User Guide](../../docs/user-guide.md#running-on-several-workers) says what changes on several.

### With Docker

The Standard Distribution is also a Docker image, `ghcr.io/tesserehq/tessere`, built from this package. Each change to the repository's `main` branch publishes it to GitHub's container registry, as `latest` and as `sha-<commit>`. [docker/tessere](docker/tessere) is a script that runs it as the `tessere` command, for those who would rather use Docker than install Node.js. Download it into a folder on your `PATH`, or a project's folder, and it pulls the image before its first run:

```bash
sudo curl -fsSL -o /usr/local/bin/tessere https://raw.githubusercontent.com/TessereHQ/tessere/main/packages/tessere/docker/tessere
sudo chmod +x /usr/local/bin/tessere
tessere validate --script service/index.tess
```

The [User Guide](../../docs/user-guide.md#with-docker) says what it passes on to the container, and how to change it.

A service image only copies its script to `/app/script`, which the image validates and runs by default:

```dockerfile
FROM ghcr.io/tesserehq/tessere:latest
COPY ./service /app/script
```

## Your own distribution

This package holds no code of its own beyond its wiring: its [services.yaml](services.yaml), its dependencies, a bin that runs the `tessere` command of [`@tessere/distro`](../distro) with this distribution, and a [Dockerfile](Dockerfile). A distribution of your own, with the components your organization chooses, is a package just like it: [`tessere-distro init`](../distro) sets one up, and `tessere-distro update` keeps its `services.yaml` in step with the components you install. See [Building a distribution](../../docs/distro.md).

## License

[Apache-2.0](LICENSE)
