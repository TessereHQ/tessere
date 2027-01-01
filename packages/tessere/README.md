<p align="center">
  <img alt="Tessere" width="96" height="96" style="background-color: white;" src="https://raw.githubusercontent.com/TessereHQ/tessere/main/assets/logo-256.png" />
</p>
<h1 align="center">Tessere</h1>
<p align="center">A runtime for microservices</p>
<p align="center">Business-driven service development for analysts and domain experts.</p>

## What is Tessere?

Tessere is a server-side application framework with its own DSL. A service is a script, one or more `.tess` files. The DSL is an indentation-based configuration language that declares what the service listens for, such as HTTP requests that map to routes, Kafka topics or a cron schedule. These listeners trigger workflows composed of steps that can call other systems through connectors, run other workflows, connect to a database, etc. The `tessere` command run a `.tess` file and checks the script for syntax errors and runs it as a service. Logic is added through expressions, which are just JavaScript.

## What it offers

Out of the box, Tessere comes as the **Standard Distribution**, which includes:

- **Listeners:** wait for incoming requests, whether this is an HTTP request, a GraphQL query, a gRPC call, a SOAP call, a Kafka message posted on a topic, a message on a RabbitMQ or ActiveMQ queue, a cron schedule, or even files arriving in a folder. Listeners react to outside signals.
- **Workflows:** the heart of Tessere is its workflows, with steps that compute data, use connectors to call external systems, call other workflows, and run one after another or a few at once.
- **Connectors:** connect to HTTP APIs, GraphQL APIs, gRPC services, SOAP services, PostgreSQL, MySQL and MongoDB databases, Neo4j graphs or Redis, or post a message on a Kafka topic or to a RabbitMQ or ActiveMQ broker. Connectors allow for powerful integrations with external systems.
- **Agents:** with models from Anthropic, OpenAI or Amazon Bedrock, combined with MCP servers, agents let you build sophisticated agentic workflows.
- **Expressions:** write bespoke business logic, with out-of-the-box support for JavaScript, CoffeeScript and Mustache templates.
- **Tests:** Tessere has full support for testing your workflows and their individual steps, with a built-in mocking capability to avoid reliance on external systems.
- **OpenTelemetry:** satisfy operational requirements with full OpenTelemetry integration; all you have to do is turn it on!
- **VS Code extension:** full syntax highlighting, code completion and debugging.

Tessere doesn't have a plugin system but works on a model of distributions instead. When an organization needs components other than those in the Standard Distribution, such as an integration with a system unique to its environment, or fewer of them, it builds a distribution of its own: see [Building a distribution](https://github.com/TessereHQ/tessere/blob/main/docs/distro.md).

## Installing

> **Tessere is currently in BETA release. Any release may include breaking changes.**

The preferred way of running Tessere is with Docker, but you can also install it with npm, or clone the repository and run it from source.

### With Docker

The [`tessere`](https://github.com/TessereHQ/tessere/blob/main/packages/tessere/docker/tessere) script runs the Standard Distribution's image as the `tessere` command, with no Node.js to install. Download it into your project directory or a folder on your `PATH`, such as `/usr/local/bin`, and the `tessere` command pulls the image before its first run.

Install in your project directory:

```bash
curl -fsSL -o tessere https://tessere.dev/tessere
chmod +x ./tessere
./tessere
```

Or install globally:

```bash
sudo curl -fsSL -o /usr/local/bin/tessere https://tessere.dev/tessere
sudo chmod +x /usr/local/bin/tessere
tessere
```

Without `sudo`, put it in a folder of your own that is on your `PATH`, such as `~/.local/bin`, or in a project's folder, and run it there as `./tessere`. It runs on Linux, macOS, and WSL on Windows. The image it runs, `ghcr.io/tesserehq/tessere:latest`, is Tessere's latest release, published to GitHub's container registry; `:main` is the latest build of the `main` branch. The [User Guide](https://github.com/TessereHQ/tessere/blob/main/docs/user-guide.md#with-docker) says what the script passes on to the container, and how to change it.

### With npm

Requires Node.js 24 or later.

Install in your project directory:

```bash
npm install @tessere/tessere --save
npm exec tessere -- --version
```

Note the usage of `--`. This is to pass the parameters following it to the `tessere` command instead of passing them to `npm`.

Or install globally:

```bash
npm install -g @tessere/tessere
tessere --version
```

### From a checkout

With the Node.js version in [.nvmrc](https://github.com/TessereHQ/tessere/blob/main/.nvmrc), which `nvm use` selects:

```bash
git clone https://github.com/TessereHQ/tessere.git
cd tessere
nvm use
npm install
npm run build
./tessere --version
```

The [`tessere`](https://github.com/TessereHQ/tessere/blob/main/tessere) script in the repository's root runs the command from the build, so the examples run as `./tessere run --script examples/hello-workflow/index.tess`. The [`tessere-cli`](https://github.com/TessereHQ/tessere/blob/main/tessere-cli) script beside it does the same for the CLI Distribution, whose scripts are command-line apps: `./tessere-cli run --script examples/hello-app/index.tess -- hello --name Ada`.

## Example

[examples/hello-workflow](https://github.com/TessereHQ/tessere/blob/main/examples/hello-workflow/index.tess) answers `POST /hello` with a greeting that a workflow builds:

```
Service
  name = "Hello Workflow"

  Config
    port = %env(PORT, "8080")%
    greeting = "Hello"

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(hello)
        method = "POST"
        path = "/hello"

        Handlers
          Handler
            Workflow(@greet)
              params
                name = {{ request.body?.name }}

            Responders
              Responder(greeting)
                body
                  message = {{ workflow.message }}

  Workflow(greet)
    Params
      name: string

    Result
      message: string

    Steps
      DataStep(message)
        resolver = {{
          return {
            message: `${config.greeting}, ${params.name}!`
          }
        }}
```

Save it as `index.tess`, and start the service:

```bash
tessere run --script index.tess
```

Call it:

```bash
curl -X POST localhost:8080/hello -H 'content-type: application/json' -d '{"name":"Ada"}'
```

It answers:

```text
{"message":"Hello, Ada!"}
```

A request without a `name` gets a 500, because the workflow's `Params` require one; to answer 400 instead, check the request with a validator, as the [User Guide](https://github.com/TessereHQ/tessere/blob/main/docs/user-guide.md#validators) describes. `tessere validate` checks a script without running it, and `tessere test` runs its tests, with mocks in place of the systems it calls.

### VS Code

> **Not on the VS Code Marketplace yet.**

The VS Code extension provides syntax highlighting for `.tess` and `.test.tess` files, checks scripts as you type, offers code completion, and gives you a full debugger, so you can set breakpoints and step through your code. Its [README](https://github.com/TessereHQ/tessere/blob/main/packages/vscode/README.md) says how to build and install it.

## Documentation

- [Tutorial](https://github.com/TessereHQ/tessere/blob/main/docs/tutorial.md): build a first service step by step, check its requests, and test it.
- [User Guide](https://github.com/TessereHQ/tessere/blob/main/docs/user-guide.md): how to write scripts and run the services they describe.
- [Testing](https://github.com/TessereHQ/tessere/blob/main/docs/testing.md): how to test scripts, with mocks in place of the systems they call.
- [Reference](https://github.com/TessereHQ/tessere/blob/main/docs/reference.md): every command, block, attribute and event.
- [Building a distribution](https://github.com/TessereHQ/tessere/blob/main/docs/distro.md): how to set up a distribution of your own, choose its components, and publish it.
- [Internals](https://github.com/TessereHQ/tessere/blob/main/docs/internals.md): how Tessere is built, and how to write components.
- [Examples](https://github.com/TessereHQ/tessere/tree/main/examples): scripts to run and to start from.
- [Specification](https://github.com/TessereHQ/tessere/blob/main/SPEC.md): the whole design, including what is planned, as requirements.

## Status

Tessere is in active development and experimental. The core system (listeners, connectors, workflows and a variety of integrations) is implemented in a self-contained runtime known as the **Standard Distribution**. Work is ongoing on extending and enhancing this core system. While Tessere is released under major version `0` (zero), breaking changes might occur. Once Tessere reaches major version `1` (one), only changes will be introduced that are fully backward compatibile within that major version.

## Development with Generative AI

Tessere is implemented primarily through generative AI paired with human architecture, engineering guidance, and code review.

## Contributing

The project does currently not accept outside contributions, however, [CONTRIBUTING.md](https://github.com/TessereHQ/tessere/blob/main/CONTRIBUTING.md) describes the repository, how to set it up, the commands that build and check it, and how packages are published.

## License

[Apache-2.0](LICENSE)
