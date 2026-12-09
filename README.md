<p align="center">
  <img alt="Tessere" width="96" height="96" style="background-color: white;" src="./assets/logo-256.png" />
</p>
<h1 align="center">Tessere</h1>
<p align="center">A runtime for microservices</p>
<p align="center">Business-driven API development for analysts and domain experts.</p>

Most enterprise software is delivered through a chain of handoffs. Business analysts, enterprise architects and subject matter experts articulate what is needed through designs, documents and conversations. Software engineers then translate that intent into code. Every handoff introduces opportunities for misinterpretation, friction, delays and defects, distancing the eventual solution from the people who understand the business best.

At the same time, a significant portion of enterprise software is not inherently complex. APIs, backend services, scheduled jobs, integrations, business rules and operational workflows are often straightforward expressions of how a business needs to operate. Yet enterprises continue to treat much of this work as a traditional software engineering problem, consuming scarce engineering capacity in the process.

Tessere challenges this model by making business intent executable.

Rather than producing documents that describe what software should do, Tessere enables business and technology specialists to express how a solution should work in a structured, human-readable and directly executable form. The specification becomes the implementation, rather than an intermediary artefact that requires translation.

Software engineers remain an integral part of the equation, providing the technical foundations, reusable capabilities, guardrails and specialist expertise that enable others to build reliable, enterprise-grade solutions.

The result is a more direct relationship between business, engineering and operational teams with fewer handoffs, faster delivery and better utilisation of an organisation's collective expertise.

## What it offers

Out of the box Tessere comes as the **Standard Distribution**, which includes:

- **Listeners**, Listeners wait for incoming requests, whether this is an HTTP request, a GraphQL query, a gRPC call, a SOAP call, a Kafka message posted on a topic, a message on a RabbitMQ or ActiveMQ queue, or a scheduled cron or even files arriving in a folder. Listeners react to outside signals.
- **Workflows** The heart of Tessere are the workflows with steps that compute data, use connectors to call external systems, call other workflows, run one after another or a few at once.
- **Connectors**, Connect to HTTP APIs, GraphQL APIs, gRPC services, SOAP services, PostgreSQL, MySQL and MongoDB databases, Neo4j graphs or Redis, or post a message on a Kafka topic or to a RabbitMQ or ActiveMQ broker. Connectors allow for powerful integrations with external systems.
- **Agents**, With models from Anthropic, OpenAI or Amazon Bedrock, combined with MCP servers, agents allows you build sophisticated agentic workflows.
- **Expressions** Write bespoke business logic with out of the box support for JavaScript, CoffeeScript and Mustache templates.
- **Tests** Tessere has full support to test your workflows and their individual steps with a build-in mocking capability to avoid reliance on external systems.
- **Open Telemetery** Satisfy operational requirements with full Open Telemetery integration, all you have to do is turn it on!
- **VSCode Extension** Full syntax highlighting, code completion and debugging supported.

Tessere doesn't have a plugin system but works on a model of distributions instead. An organization that needs components other then the ones in the Standard Distribution, such as integrations to a system unique to their environment, or, fewer components, is when you build a distribution of your own: see [Building a distribution](docs/distro.md).

## Installing

The preferred way of running Tessere is with Docker, but you can also install it with npm, or clone the repository and run it from source.

### With Docker

The [`tessere`](packages/tessere/docker/tessere) script runs the Standard Distribution's image as the `tessere` command, with no Node.js to install. Download it into your project directory or a folder on your `PATH`, such as `/usr/local/bin`, and the `tessere` command pulls the image before its first run:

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

Without `sudo`, put it in a folder of your own that is on your `PATH`, such as `~/.local/bin`, or in a project's folder, and run it there as `./tessere`. It runs on Linux, macOS, and WSL on Windows. The image it runs, `ghcr.io/tesserehq/tessere:latest`, is Tessere's latest release, published to GitHub's container registry; `:main` is the latest build of the `main` branch. The [User Guide](docs/user-guide.md#with-docker) says what the script passes on to the container, and how to change it.

### With npm

Check the required Node.js version in [.nvmrc](.nvmrc)

```bash
npm install -g @tessere/tessere
tessere --version
```

### From a checkout

With the Node.js version in [.nvmrc](.nvmrc), which `nvm use` selects:

```bash
git clone https://github.com/TessereHQ/tessere.git
cd tessere
nvm use
npm install
npm run build
./tessere --version
```

The [`tessere`](tessere) script in the repository's root runs the command from the build, so the examples run as `./tessere run --script examples/hello-workflow/index.tess`.

## Example

[examples/hello-workflow](examples/hello-workflow/index.tess) answers `POST /hello` with a greeting that a workflow builds:

```
Project
  title = "Hello Workflow"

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

Run it, and call it:

```bash
tessere run --script examples/hello-workflow/index.tess
curl -X POST localhost:8080/hello -H 'content-type: application/json' -d '{"name":"Ada"}'
# {"message":"Hello, Ada!"}
```

A request without a `name` gets a 400, because the workflow's `Params` require one. `tessere validate` checks a script without running it, and `tessere test` runs its tests, with mocks in place of the systems it calls.

### In your editor

The VS Code extension highlights scripts. It isn't on the Marketplace yet: [its README](packages/vscode/README.md) says how to build and install it.

## Documentation

- [Tutorial](docs/tutorial.md): build a first service step by step, check its requests, and test it.
- [User Guide](docs/user-guide.md): how to write scripts and run the services they describe.
- [Testing](docs/testing.md): how to test scripts, with mocks in place of the systems they call.
- [Reference](docs/reference.md): every command, block, attribute and event.
- [Building a distribution](docs/distro.md): how to set up a distribution of your own, choose its components, and publish it.
- [Internals](docs/internals.md): how Tessere is built, and how to write components.
- [Examples](examples): scripts to run and to start from.
- [Specification](SPEC.md): the whole design, including what is planned, as requirements.

## How it is built

Tessere is a set of npm packages under the `@tessere` scope. `@tessere/core` defines the contracts, such as what a listener or a connector is. Each component, such as `@tessere/listener-http`, implements one of them, in a package of its own. `@tessere/runtime` loads a distribution's components, builds the service a script describes, and runs it. `@tessere/distro` provides the `tessere` command, and is what every distribution is built on. A distribution, such as the Standard Distribution, `@tessere/tessere`, is the runtime and the `tessere` command with a chosen set of components. [Internals](docs/internals.md) explains how the parts fit together.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) describes the repository, how to set it up, the commands that build and check it, and how packages are published.

## License

[GPL-3.0-only](LICENSE).
