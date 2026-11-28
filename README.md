<p align="center">
  <img alt="Tessere" width="96" height="96" style="background-color: white;" src="./assets/logo-256.png" />
</p>
<h1 align="center">Tessere</h1>
<p align="center">A runtime for microservices</p>
<p align="center">Business-driven API development for analysts and domain experts.</p>

Tessere runs microservices that are described in scripts rather than written as code. A script says what a service listens for, which workflow each request starts, which systems the workflow calls, and what the service answers. Tessere checks the whole script before anything runs, with clear errors that name the line, and then runs it.

The scripts are written by the people who know what a service should do: business analysts, architects and domain experts. Software engineers build the components scripts are made of, such as a connector to a database, and the distributions that bundle those components.

## What it offers

The Tessere you install is the **Standard Distribution**, which comes with:

- **Listeners**, which start workflows: HTTP routes, the operations of an OpenAPI document, MCP tools for other agents, cron schedules, and files arriving in a folder.
- **Workflows** of steps that compute data, call connectors and other workflows, run one after another or at once, and wait.
- **Connectors**, which workflows call: HTTP APIs, also by their OpenAPI document, MCP servers, files, PostgreSQL, MySQL and MongoDB.
- **Agents**, on models from Anthropic, OpenAI or Amazon Bedrock, whose tools are workflows and MCP servers.
- **Expressions** in JavaScript, Mustache or CoffeeScript, **schemas** that check what each workflow receives and returns, **logs** for both the service and the application, and **tests** of scripts.

An organization that needs other components, such as a connector to a system of its own, or fewer, builds a distribution of its own: see [Building a distribution](docs/distro.md).

## Installing

The preferred way of running Tessere is with Docker, but you can also install it with npm, or clone the repository and run it from source.

### With Docker

The [`tessere`](packages/tessere/docker/tessere) script runs the Standard Distribution's image as the `tessere` command, with no Node.js to install. Download it into a folder on your `PATH`, such as `/usr/local/bin`, and it is the `tessere` command in every folder. It pulls the image before its first run:

```bash
sudo curl -fsSL -o /usr/local/bin/tessere https://tessere.dev/tessere
sudo chmod +x /usr/local/bin/tessere
tessere --version
```

Without `sudo`, put it in a folder of your own that is on your `PATH`, such as `~/.local/bin`, or in a project's folder, and run it there as `./tessere`. It runs on Linux, macOS, and WSL on Windows. The image it runs, `ghcr.io/tesserehq/tessere:latest`, is built from each change to the `main` branch, and published to GitHub's container registry. The [User Guide](docs/user-guide.md#with-docker) says what the script passes on to the container, and how to change it.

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
