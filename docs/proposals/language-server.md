# Proposal: completion, hover and errors as you type, for any distribution

Status: draft, 2026-12-02. All four phases are implemented: `tessere export components --json`, the extension's language server with errors as you type, a DSL for editors, which recovers from syntax errors, gives ranges and shares its rules of what may go where, completion, hover and the documentation of the standard manifests, and navigation, quick fixes and semantic tokens. Implementing them changed the first draft in these ways:

- The runtime loads the wiring with `loadWiring`, and `Runtime.export` writes the export, rather than one `Runtime.wiring`.
- `tessere export components` reads no `.env` file, so that the export depends on the distribution alone, wherever it is made.
- Babel 8, under the JavaScript engine, needs Node.js 20.12 at least, for `util.styleText`, and declares 22.18, so the extension needs VS Code 1.105 or later.
- The format is checked by `readExport`, without a JSON Schema of its own.
- Hover documentation is implemented ahead of phase 3, as `LanguageService.hover` in `@tessere/dsl`. It finds the block under the pointer from indentation, and resolves names by the rules of `Context.ts`, as the validator does.
- The parser keeps `parse`, which throws its first syntax error, for a file that must be valid, such as a bundle's, beside `parseAll`, which recovers. A block whose header can't be read keeps its body, rather than being skipped with it. An object or a list that loses an entry is marked incomplete too, not only a block.
- A file that no script holds is checked with `Dsl.checkSyntax`: its syntax errors, and what its expressions' engines find wrong with them on their own, since the parser no longer checks expressions.
- The DSL reports an import's problem where the import is written, so the extension takes every range from the DSL, and the range of the token at a position only for a point, such as where an engine finds an error.
- An engine's `scan` that the extension doesn't know, from a newer distribution, is read as `code`.
- The outline is `LanguageService.symbols`, in phase 2, as the phases say, rather than with navigation.
- `tessere export components --type HttpListener` shows one type, since the CLI's commands take named options, not positional arguments. It prints the hover's text, from `LanguageService.document`, as text for a terminal.
- The command moved from `tessere components` to `tessere export components`, in the group `export` beside `tessere export skills` (CLI-015).
- Until manifests are verified (CORE-031), `undescribed` in `@tessere/manifest` finds the types and entries that have no description, and `tessere distro update` and `check` warn about them. The `distributions` step of `npm run lint` fails on a warning, so every standard manifest describes all of them. A connector's `request` and `response`, and the data of events, aren't counted yet.
- A hover over a reference shows the definition it refers to: one of the script's (`Dsl.definitions`), or else the block of the file with that id, as for an alias's handler. Completion offers the ids of the same definitions after `@`.
- Completion offers `{{ }}`, `%env()%` and `%secret()%` only where the validator's scope allows them, since the places it finds carry that scope, as the validator's do.
- Code actions need fixes that the DSL didn't give, so diagnostics now carry them: the name, type, id, key or enum value that was meant, and indenting an entry one level less. The messages are unchanged.
- File placeholders, such as `%json("rates.json")%`, are links too, beside imports, and lead to their files.
- The semantic tokens are only those of the keys that the grammar reads wrong, and the extension turns semantic highlighting on for scripts, so that the correction doesn't depend on the theme.

This proposal gives the VS Code extension completion, hover documentation and errors as you type, for scripts written against any distribution: the Standard Distribution, or one that an organization builds with components of its own. The extension checks scripts itself, in a language server of its own that bundles the DSL and the standard expression engines. A distribution provides only what the extension can't know: the types its scripts can use, and the few other facts the DSL needs about it. Every distribution exports them with `tessere export components --json`, whether it is installed with npm or used as a Docker image. The Standard Distribution's export is built into the extension, so it works with nothing else installed.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 19 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Where things stand](#2-where-things-stand)
3. [What an author gets](#3-what-an-author-gets)
4. [The extension checks scripts itself](#4-the-extension-checks-scripts-itself)
5. [What a distribution provides: its export](#5-what-a-distribution-provides-its-export)
6. [Choosing the distribution](#6-choosing-the-distribution)
7. [Getting the export](#7-getting-the-export)
8. [How the server checks a file](#8-how-the-server-checks-a-file)
9. [Versions](#9-versions)
10. [Changes to the DSL](#10-changes-to-the-dsl)
11. [Documentation in manifests](#11-documentation-in-manifests)
12. [Security and Workspace Trust](#12-security-and-workspace-trust)
13. [Changes to existing packages](#13-changes-to-existing-packages)
14. [Changes to the repository](#14-changes-to-the-repository)
15. [Testing](#15-testing)
16. [Alternatives considered](#16-alternatives-considered)
17. [Phases](#17-phases)
18. [Open questions](#18-open-questions)
19. [Accepting the proposal](#19-accepting-the-proposal)

## 1. Summary

The specification already splits the work this way. The extension shows errors "using the target distribution's exported service wiring" (DBG-010), which a distribution exports as a file (DIST-005), and it warns when the two are of different versions (VER-007). Neither the export nor the extension's checks exist yet. The proposal fills them in:

- **The export.** `tessere export components --json` prints, as one JSON document, what the DSL needs to check a script against the distribution: the manifests of its components, its root types, its expression engines and the schema of `process`. Every distribution has the command, from `@tessere/distro`. Without `--json`, `tessere export components` lists the same types for people (CLI-003).
- **An extension that checks scripts itself.** It is installed once, and bundles `@tessere/dsl` and the standard expression engines in a language server of its own. Given a distribution's export, it checks scripts as `tessere validate` does, and offers completion and hover from the same rules.
- **Finding the distribution.** The author can set where the `tessere` command is, with `tessere.path`, or name a Docker image. Without either, the extension uses the project's own `tessere` first, then the one installed on the system, and falls back to the Standard Distribution, which is built in. It runs the command once to export, and keeps the result.
- **A DSL for editors.** `@tessere/dsl` gains ranges in its diagnostics, recovery from syntax errors, one module for what each block may contain, which the validator and completion share, and a language service for completion, hover and definitions.
- **Documentation in manifests.** Every type and entry of a manifest gets a `description`, in Markdown, which hover and completion show. Much of it is in YAML comments today, where no tool can read it.

Errors as you type come first, in phase 1, with no change to the DSL. Completion and hover follow once the DSL can read a script that is still being written.

## 2. Where things stand

- **The extension** highlights scripts with a TextMate grammar, and sets up indentation and folding ([its SPEC](../../packages/vscode/SPEC.md)). It has no code. Its SPEC lists what a language server must decide ([section 2.3](../../packages/vscode/SPEC.md#23-language-server)): which types a script can use, where the server runs, which code it may load, how it completes a script that is incomplete, and how the repository builds it. This proposal answers each.
- **The specification** asks for errors as editor diagnostics, and for completion and hover, "using the target distribution's exported service wiring" (DBG-010, [section 6.3](../../SPEC.md#63-editing)). That export, DIST-005, doesn't exist, and how it would be generated and published is open ([OQ-5](../../SPEC.md#oq-5-distribution-build-tooling)). `tessere export components` (CLI-003), which lists the types a script can use, doesn't exist either.
- **What the DSL needs is mostly data.** `Runtime.dsl()` builds the DSL from the service locator's wiring ([Runtime.ts](../../packages/runtime/src/Runtime.ts)):
  - **The manifests** are data, which tools can read without the component's code (CORE-017). The formats and the events that the DSL checks are in them.
  - **The root types** are named in the distribution's `services.yaml`, as `root` and `testRoot`.
  - **The schema of `process`** is data, but `@tessere/config`'s `ProcessValues` builds it from its arguments in `services.yaml`, so only the distribution knows it.
  - **The expression engines** are code. The tokenizer needs only to know how an engine's expressions are scanned for their end, `code` or `text` ([Tokenizer.ts](../../packages/system/dsl/src/Tokenizer.ts)), which is data. But the parser and the validator also call each engine's `check`, which is the engine's own code: the JavaScript engine is built on Babel 8.
- **Distributions.** A distribution is an npm package with its `services.yaml` and a bin, `tessere` (DIST-001). Its image installs that package under `/opt/tessere`, with `tessere` as its entrypoint ([Dockerfile](../../packages/tessere/Dockerfile)), so its manifests are inside the image only. `tessere --version` prints the distribution's name and version (DIST-004). Users run a distribution's image through [the Docker script](../../packages/tessere/docker/tessere) (RT-017), which chooses it with `TESSERE_IMAGE`.
- **No project file names its distribution.** A project is a folder of scripts, and its distribution is whichever `tessere` runs them. A script doesn't declare one yet (DSL-007, [OQ-9](../../SPEC.md#oq-9-script-and-distribution-versioning)). A service image names one in its `FROM` (RT-002).
- **The DSL reads scripts that are complete.**
  - The parser stops at its first error, so a script with a syntax error, or with an import that fails, gets that one diagnostic and isn't validated. DSL-101 already asks the parser to recover, "so that the editor can show all diagnostics and offer completion in an incomplete script".
  - Diagnostics and nodes have a start, but no end, although DSL-100 asks for a range. An import has no location: its error is reported at the start of the file it couldn't read.
  - What a block may contain is decided inside the validator's private `Validation` class.
  - It reads files through a reader it is given, so text that an editor hasn't saved can take the place of the file's (DSL-083).
  - `Dsl.isMainFile` and `Dsl.files` are what a tool needs to find the scripts a file belongs to (DSL-086). The runtime's `TestFileFinder` uses them to find the scripts a test file is checked against, but it isn't exported.
- **The packages can run inside VS Code.** `@tessere/dsl`, `@tessere/manifest`, `@tessere/schema` and `@tessere/core` use nothing that needs Node.js 24, although their `engines` ask for it. Babel 8, under the JavaScript engine, declares Node.js 22.18 or later. All of them are ES modules.
- **The documentation of types** is in their manifests, but much of it is in YAML comments. The `path` of an HTTP route says, in a comment, that "path parameters are written in braces, as in /orders/{orderId}" ([listener-http/manifest.yaml](../../packages/components/listener-http/manifest.yaml)), and the listener's `port` has no description at all.

## 3. What an author gets

The examples use the start of the script of [examples/hello](../../examples/hello/index.tess):

```
Service
  name = "Hello Tessere"

  HttpListener(api)
    Config
      port = 8080

    Routes
      Route(root)
        method = "GET"
        path = "/"
```

All of what follows works with nothing but the extension installed, against the Standard Distribution built into it, and against a project's own distribution once the extension has its export.

**Errors as you type.** Every diagnostic that `tessere validate` gives appears at its place in the editor while the author types, in the file and in the files it imports or is imported by. Each has its code, such as `DSL_UNKNOWN_ATTRIBUTE`, linked to its explanation in the [DSL SPEC](../../packages/system/dsl/SPEC.md#11-diagnostics).

**Completion,** from where the cursor is:

- **On a new line in `HttpListener(api)`:** its entries, `Config` and `Routes` first because they are required, then `Handlers`, `Responders`, `Validators`, `Session` and `description`. An entry the block already has isn't offered again. Choosing `Routes` writes the collection and its first `Route(…)`, with its required `method`, `path` and `Handlers`.
- **Under `Routes`:** the types the collection accepts, here `Route`.
- **In `Service`:** the types its inline collections accept, by kind: listeners, connectors, workflows, agents and models, an organization's own among them.
- **After `method = `:** the values its schema allows, `"GET"`, `"POST"`, `"PUT"`, `"PATCH"` and `"DELETE"`. After the `=` of other attributes: `true` and `false`; a reference, `@id`, to each definition of the kind the attribute refers to; the names of events; and a placeholder or `{{` where the schema allows one.
- **In `Type(@`, such as `Handler(@`:** the ids it can refer to.
- **In `import "`:** the script files the import can reach.

**Hover.**

- **On `HttpListener`:** what its manifest says of it, and its entries:

  ```
  HttpListener · listener · @tessere/listener-http
  Receives HTTP requests and routes them to workflows.

  Config!       child        port!, host?, drainTimeout?, keepAlive?
  Routes!       collection   Route, at least 1
  Handlers?     collection   Handler, each with an id
  Responders?   collection   Responder, each with an id
  Validators?   collection   Validator, each with an id
  Session?      child        any attributes, may be an expression, evaluated as it runs
  description?  attribute    string
  ```

- **On an attribute,** such as `port`: its type, its limits (1 to 65535), its default, whether it is required, and its description.
- **On a reference,** such as `@root`: the definition it refers to, and where it is.

**Later** (section 17): going to the definition of an id and finding its references, following an import, an outline of the file, completion inside expressions, and code actions for the fixes the DSL suggests. Semantic tokens from the server can also fix the two kinds of line that a TextMate grammar can't read correctly ([section 2.1 of the extension's SPEC](../../packages/vscode/SPEC.md#21-syntax-highlighting)).

## 4. The extension checks scripts itself

The extension is installed once, and works with any distribution. It has three parts:

- **The language client,** in VS Code's extension host: the settings, finding distributions and getting their exports, the status bar and the commands.
- **The language server,** a process of its own on VS Code's own Node.js, so that checking a script never slows the editor down. It bundles:
  - `@tessere/dsl`, with `@tessere/manifest`, `@tessere/schema` and `@tessere/core`;
  - the standard expression engines: `@tessere/expression-javascript`, `@tessere/expression-coffeescript` and `@tessere/expression-mustache`;
  - [vscode-languageserver](https://www.npmjs.com/package/vscode-languageserver), Microsoft's library for language servers.
- **The Standard Distribution's export,** made when the extension is built, from the same release.

The server knows no distribution until the client gives it an export. From the export, it builds the DSL, as `Runtime.dsl()` builds it from a running distribution's wiring: with the export's manifests, root type and `process` schema, and an engine for each of the export's engines.

- **A standard engine** is the extension's own copy of it.
- **Any other engine,** such as an organization's own, is a stand-in that scans its expressions as the export says, and accepts them as they are. The parser still finds where each expression ends, but the expression isn't checked in the editor, and the extension says so once. `tessere validate` still checks it.

Everything else that the DSL checks comes from the manifests, so a distribution's own components are checked, completed and documented as the standard ones are.

**Why this way:**

- **Static.** The extension is installed once, and needs no distribution running beside it. Docker users don't keep a container running for each folder, and nothing of theirs is mounted into one.
- **Nothing else to install.** The Standard Distribution is built in, and is what the extension uses when it finds no other.
- **Fast and offline.** A distribution runs once, to export, and its export is kept. Scripts are checked in the extension's own process, and a folder opened again needs neither Docker nor the network.
- **The specification's own design.** DBG-010, DIST-005 and VER-007 describe it, and the export gives `tessere export components` (CLI-003) its content too.

**What it costs,** and how the proposal deals with it:

- Expressions of an engine that isn't standard aren't checked in the editor, as above.
- The extension checks with its own version of the DSL, which may not be the distribution's. Section 9 says how the extension finds out, and what it does.
- The server runs on VS Code's Node.js, not on one that Tessere chooses (section 9).

## 5. What a distribution provides: its export

### The command

`tessere export components` is the command of CLI-003: it lists the types a script can use in the distribution, by kind, with their descriptions. With `--json`, it prints instead the distribution's export, as one JSON document on stdout, for tools:

```json
{
  "format": 1,
  "distribution": { "name": "@acme/tessere", "version": "1.4.0" },
  "dsl": "1.4.0",
  "root": "Service",
  "testRoot": "TestSuite",
  "components": [
    {
      "package": "@tessere/listener-http",
      "version": "1.4.0",
      "manifest": {
        "types": {
          "HttpListener": { "kind": "listener", "description": "Receives HTTP requests and routes them to workflows." }
        }
      }
    },
    {
      "package": "@acme/connector-mainframe",
      "version": "2.0.1",
      "manifest": {
        "types": { "MainframeConnector": { "kind": "connector", "description": "Calls the mainframe's transactions." } }
      }
    }
  ],
  "expressions": {
    "default": "js",
    "engines": {
      "js": { "package": "@tessere/expression-javascript", "version": "1.4.0", "scan": "code" },
      "mus": { "package": "@tessere/expression-mustache", "version": "1.4.0", "scan": "text" },
      "pour": { "package": "@tessere/expression-coffeescript", "version": "1.4.0", "scan": "text" }
    }
  },
  "process": { "type": "object", "properties": { "cpus": { "type": "integer" } } }
}
```

The manifests and the `process` schema are cut short here.

- **`format`:** the version of the export's format.
- **`distribution`:** the distribution's name and version (DIST-004).
- **`dsl`:** the version of `@tessere/dsl` that the distribution checks scripts with, which the extension compares with its own (section 9).
- **`root` and `testRoot`:** the types of a script's root block and of a test file's, from `services.yaml`.
- **`components`:** each component package that `services.yaml` lists, with its version and its manifest as it is, without the types that `exclude` leaves out. The formats and the events that the DSL checks are in the manifests.
- **`expressions`:** the default engine, and each engine by its selector, with its package, its version and how its expressions are scanned.
- **`process`:** the schema of what a script's `Config` reads as `process`, when the distribution has a `process` service.

Nothing else in `services.yaml` is exported. Its shared services, its log and its telemetry are the distribution's own business (DIST-007), and checking a script doesn't use them.

### How it is made

The command loads only what the export holds, with a new function of the runtime, `loadWiring`, on which `Runtime.export(distribution)` makes the export:

- the manifests, with `exclude` applied;
- the expression engines, to ask each how it scans;
- the `process` service, for its schema;
- the shared services that those name in their arguments.

It loads no component's module, and no logger, sink or telemetry. So it is quick, it writes nothing but the export to stdout, and it doesn't fail because of a component that has nothing to do with checking scripts, such as a Kafka component without its native binary. `loadWiring` gives the `ServiceWiring` that the runtime already defines for tools (FW-004), without starting a service.

### The format

The export is a file format, and so on the public surface ([the release proposal, section 5](release.md#5-which-number-to-bump)). It is versioned:

- Adding a field is a feature, and doesn't change `format`. Readers ignore fields they don't know.
- Removing a field, or changing what one means, is breaking, and increases `format`. The extension reads the formats it knows, and asks to be updated for a newer one.

`@tessere/dsl` defines the format, with its type, `readExport`, which reads an export and checks its shape, and `dslOptionsOf`, which turns it into what `Dsl` takes, since the export is exactly what the DSL needs. The runtime writes it, and the extension reads it.

## 6. Choosing the distribution

The extension learns a distribution from its `tessere` command, which it runs to get the export (section 7). So choosing a distribution is choosing which `tessere` to run.

### The settings

- **`tessere.path`:** where the `tessere` command is, as an absolute path or one relative to the workspace folder, such as `./tessere`, `./node_modules/.bin/tessere` or `/usr/local/bin/tessere`. It may be any distribution's command: one installed with npm, the Docker script, or the script of a checkout. It is empty by default, and the extension then looks for the command (below).
- **`tessere.image`:** a distribution's Docker image, such as `ghcr.io/acme/tessere:1.4`, which the extension runs itself, for those who don't have the Docker script. It is empty by default, and is used only when `tessere.path` is empty.
- **`tessere.root`:** the project root, relative to the folder, as `--root` gives it to `tessere validate` (DSL-123). It can't be outside the folder.
- **`tessere.docker.command`:** the Docker command, `docker` by default.
- **`tessere.trace.server`:** the language client's trace of the protocol, for reporting problems.

They are settings of each folder, so that the folders of a multi-root workspace can use different distributions. A team that wants everyone on its distribution can commit a setting in the project's `.vscode/settings.json`:

```json
{
  "tessere.image": "ghcr.io/acme/tessere:1.4"
}
```

Or, with no setting at all, it can commit the command itself: a copy of the Docker script whose default image is the team's ([Building a distribution](../distro.md)), as `./tessere` in the project, which the search below finds first. Its developers then run the same `./tessere` in a terminal as the editor does.

### Looking for the `tessere` command

When neither `tessere.path` nor `tessere.image` is set, the extension looks for a `tessere` command, the project's own before the system's, and takes the first it finds:

1. **In the project.** From the script's project root (DSL-123) up to the workspace folder, the first directory that has either:
   - `tessere`, an executable file: the project's own command, such as a copy of the Docker script whose default image is the project's distribution (RT-017), or the script of a checkout, as in this repository;
   - or `node_modules/.bin/tessere`: a distribution installed in the project with npm, as `npx tessere` would run it.

   In the same directory, `./tessere` comes before `node_modules/.bin/tessere`, as an editor runs a project's own `./gradlew` rather than a Gradle installed on the machine. The extension looks in the project only in a trusted workspace (section 12).

2. **On the system:** the first `tessere` on the `PATH`, either a distribution installed globally with npm or the Docker script.
3. **Built in:** the Standard Distribution, whose export the extension carries.

On Windows, the extension also looks for `tessere.cmd`, which is where npm installs a command.

The search starts at each script's project root, so a workspace folder that holds several projects, each with its own `tessere`, checks each script against its own project's distribution.

The project's own command comes first. A project built on a custom distribution, checked against a Standard Distribution installed system-wide, would get confident and wrong errors: `DSL_UNKNOWN_TYPE` for every type of its own. For the same reason, the status bar says which `tessere` was found, and says so when none was and the built-in Standard Distribution is used.

A `tessere` that is found, but can't export because it is older than `tessere export components`, such as one that answers `Unknown command: 'export'`, stops the search. The extension says that its distribution needs a newer `@tessere/distro`, and offers the built-in Standard Distribution, rather than silently check against another distribution.

### In the editor

- **The status bar** shows, while a script is open, the distribution that its checks follow, with the name and version of its export, and the `tessere` or the image it came from, such as `@acme/tessere 1.4.0 (./tessere)` or `@tessere/tessere 0.3.2 (built in)`. It shows a warning when the versions differ (section 9), or when expressions of an engine aren't checked.
- **Tessere: Select Distribution,** which clicking the status bar runs, offers:
  - Automatic, with the `tessere` that the search currently finds;
  - each `tessere` the search found, in the project and on the `PATH`;
  - another `tessere` command, chosen as a file;
  - a Docker image, typed in, with the image that a service `Dockerfile` of the project builds `FROM` (RT-002) offered.

  It writes the choice to `tessere.path` or `tessere.image` in the folder's settings. Automatic clears both.

- **Tessere: Reload Distribution** exports again, after pulling the image again if the user wants a newer one of a tag that moves, such as `latest`. **Tessere: Show Output** shows what the extension ran and what it said.
- **The export is made again by itself** when a setting changes, and when the `tessere` it came from changes (section 7).

### Workspaces

- **Multi-root workspaces:** each folder has its own settings and its own search. A script outside every folder, or one not yet saved, is checked against the user's own settings, or else against the Standard Distribution.
- **Remote development.** The extension runs where the files are (`extensionKind: ["workspace"]`): in WSL, over SSH, in a Codespace or in a dev container, and so does its search. A dev container built `FROM` a distribution's image has that distribution's `tessere` on its `PATH`, so the search finds it with nothing to configure.

## 7. Getting the export

The extension runs a distribution only to get its export, and keeps the export in its own storage, so that a folder opened again has it at once, even offline.

### From a `tessere` command

The extension runs `tessere export components --json`, with the `tessere` that the setting or the search gave:

- **Outside the project.** It runs in a folder of the extension's own, not the project's, and `tessere export components` reads no `.env` file anyway, so the export depends only on the distribution.
- **Windows.** A `tessere.cmd` that npm installed is a shim, which Node.js runs only through a shell, so the extension runs the bin it stands for, with Node.js, instead.
- **Node.js.** A distribution installed with npm runs on the Node.js that the `PATH` gives. VS Code started from a desktop may find an older one than a terminal does. So when the command fails, the extension compares that version with the distribution's `engines.node`, and says which version it found and which the distribution needs.
- **The Docker script** works as any `tessere` does: it runs its image, its default or `TESSERE_IMAGE`, as it would in a terminal. `export components --json` reads no input, so the script works as it is.
- **When it changes.** The extension exports again when the command changes; when a `manifest.yaml` or a `services.yaml` in the workspace changes, as while a component or a distribution is written; and, for a distribution installed with npm, when npm installs something, which it records in `node_modules/.package-lock.json`. Then it waits for the new export. It also exports again, in the background, each time VS Code starts, and keeps the export it has until the new one is ready, since a command such as the Docker script can start to use a newer image without changing itself.
- **This repository** has its own `./tessere` at its root, which runs the build of `packages/tessere`. The search finds it, so the extension checks the repository's scripts against the checkout's distribution with nothing to configure.

### From an image

With `tessere.image`, the extension runs the image itself:

```
docker run --rm --pull never --network none --read-only --tmpfs /tmp \
  --cap-drop ALL <image> export components --json
```

- **Nothing is mounted,** since the export doesn't depend on the project. So the same command works on Linux, macOS and Windows, with rootless Docker and Podman, and with a Docker host on another machine.
- **No network, no capabilities, and a read-only file system.** Exporting reaches nothing. It leaves out `--security-opt no-new-privileges`, which Docker installed as a snap refuses (#250): AppArmor then won't let the snap's confined daemon start the container's program. With no capabilities, a set-user-ID program gains none anyway.
- **`--pull never`.** The extension pulls an image itself, after asking, and shows the pull's progress.
- **Kept by the image's id,** which `docker image inspect` gives. After a pull of a tag that moves, the id changes, and the extension exports again.
- **Problems are explained,** rather than reported raw: Docker that isn't installed, or isn't running; an image that isn't there and wasn't pulled; an image whose `tessere` can't export.

## 8. How the server checks a file

### Which scripts a file belongs to

A file is checked as part of the scripts that hold it (DSL-086), as `tessere test` finds the scripts a test file belongs to:

- **The main files** are those whose first block is of the root type (`Dsl.isMainFile`). The candidates are the main files of the nearest directory, from the file's own up, that has any. The file is checked in each of them that holds it: itself, if it is a main file, or the main files that import it, at any depth.
- **A file that several services share,** imported from a sibling folder as `../shared/orders.tess`, isn't below the main files that import it. When the nearest main files don't hold a file, the server looks at every main file of the workspace folder.
- **Diagnostics are merged.** A file in several scripts gets each diagnostic once. Its related information names the main file it was found through, when that isn't the same for all of them.
- **A file that no main file holds** is checked for its syntax only, as DSL-086 says.
- **A test file** (`*.test.tess`) is checked as `tessere test` checks it: attached to the scripts that its finder gives it, with the distribution's `testRoot`. Only the diagnostics of the test file, and of the files that only it imports, are shown for it.
- **Each script is checked against its own project's distribution** (section 6). A file that scripts of two distributions import is checked against each.

The search moves from the runtime's `TestFileFinder` into `@tessere/dsl`, exported, so that `tessere test` and the extension can't find different scripts. It uses only the DSL's types and the file system.

### The project root

A script's project root (DSL-123) is the directory of its main file, as it is for `tessere validate`, unless `tessere.root` names another, as `--root` does. A project that runs `tessere validate --root .` sets `tessere.root` to the same folder, and gets the same answers in the editor.

### When to check

- **Every change** to an open script starts a check of its scripts, about 200 ms after typing stops. Only the newest check of a script publishes its diagnostics.
- **Files that aren't open** are read from the disk, and their text is kept until the client's file watcher says that they changed.
- **The engines' checks are kept,** by engine, expression and scope, since checking expressions is most of the work, and most expressions don't change between two checks.
- **Syntax trees aren't kept.** The loader and the validator change a tree as they go, so a tree is never reused.

### Diagnostics

- **Ranges.** Each diagnostic has the range the DSL gives it (section 10): a block's header, an entry, a value or an import. A diagnostic at a point, such as where an engine finds an error in an expression, has the range of the token there.
- **Import errors** are reported at the import that failed, in the file that imports it, rather than at a file that doesn't exist.
- **The code,** such as `DSL_UNKNOWN_TYPE`, is the diagnostic's `code`, and its `codeDescription` links to [section 11 of the DSL SPEC](../../packages/system/dsl/SPEC.md#11-diagnostics).

### The protocol

- Documents are synchronized by their changes, not their whole text, and diagnostics are pushed (`textDocument/publishDiagnostics`).
- Completion is triggered by `@`, `(`, `%` and `.`, as well as by typing a name. Each item's documentation is given only when the client asks for it (`completionItem/resolve`).
- Positions count UTF-16 code units, as the protocol does by default, and as the DSL's tokenizer already counts columns.

## 9. Versions

### The DSL's version

The extension checks with the DSL it was built with. The export says which version the distribution checks with, as `dsl`:

- **The same version:** the editor gives the same diagnostics as `tessere validate`, but for the expressions of an engine that isn't standard.
- **The same major version** (before 1.0, the same minor, VER-008): a later DSL accepts every script that an earlier one accepted (NFR-010), and a check that becomes stricter comes as a warning first ([the release proposal, section 5](release.md#5-which-number-to-bump)). An extension newer than the distribution may accept something new that the distribution doesn't know yet, but it reports no error that the distribution wouldn't.
- **An extension older than the distribution** may meet manifests that use keywords it doesn't know. Its DSL ignores the `x-tessere` options and the manifest fields it doesn't know, rather than reject the manifest, and checks what it can.
- **A different major version:** the extension warns, in the status bar and once in a message, naming both versions, and says that `tessere validate` decides (VER-007). It still checks, since most rules don't change from one major to the next.

If the extension is released with the packages, at their version (VER-001), the extension of a release checks with that release's DSL and has that release's Standard Distribution built in.

### Node.js

The server runs on the Node.js of VS Code. The DSL and the manifest reader need nothing newer than it provides, but Babel 8, under the JavaScript engine, declares Node.js 22.18 or later, and doesn't load on Node.js 20.11, which lacks `util.styleText`. So the extension needs VS Code 1.105 or later, whose Node.js is at least 22.18 (section 18). The server's tests run on that Node.js too, so that no package the extension bundles starts to rely on something newer unnoticed.

The client is bundled into CommonJS, as VS Code loads an extension. The server is a process of its own, which can stay an ES module, as the packages are.

## 10. Changes to the DSL

Diagnostics need no change to the DSL. Completion and hover need it to read a script that is still being written, and to say what may go where. In order:

1. **Ranges.** Blocks, attributes, values, ids, references, placeholders, expressions and type expressions get an end beside their start, and imports get a location. A `Diagnostic` gets the range of what it concerns, as DSL-100 asks. The service model's `SourceLocation`, which Core defines, stays as it is: a range is for editors.
2. **Expression errors don't stop the parser.** The parser uses an engine only to find where an expression ends, through its `scan`. Its `check` is called by the validator alone, which already reports an engine's errors, at the engine's own position. Today both call it, and the parser's call stops at the first expression that fails.
3. **Recovery (DSL-101).** A script's structure is its indentation, so the parser recovers by lines:
   - After a syntax error, it reports it and goes on at the next line indented no deeper than the body it is in.
   - A string that isn't closed ends at the end of its line.
   - The parser returns its nodes and its diagnostics, instead of throwing, and the loader goes on past a file that fails to parse, or an import that fails.
   - A block that holds an error is marked incomplete. The validator checks what it has, but not what it lacks: no missing required entry and no count of items, as it already skips a `Place` marked `unresolved`, whose type it doesn't know.
   - `tessere validate` then reports every syntax error too, and the editor and the command still agree.
4. **One source for what may go where.** The validator decides it in its private `Validation` class: the type tables in scope (CORE-021), an entry's form (`formOf`), what entering a property gives (`enter`, `enterEntry`, `withShapes`), the types a collection or a child accepts (`acceptedTypes`, `membersOf`), and the rules for ids (`checkId`). These move into a module of their own, `Context.ts`, which the validator and the language service both use, so that completion can't offer what validation rejects.
5. **The language service.** A `LanguageService`, built like `Dsl`, gives for a file and a position, in types of its own rather than the protocol's:
   - `analyze`: the diagnostics of the scripts the file belongs to;
   - `complete`: what may be written there (section 3);
   - `hover`: the documentation of what is there, in Markdown;
   - `definition`: where an id or an import leads;
   - `symbols`: the file's blocks, for an outline.

   Its context is the innermost node at the position. On a line being typed, which may not be a node yet, it is the block of the nearest line above with less indentation. The text it renders for a type is also what `tessere export components` prints.

6. **Later:** completion inside expressions, through an optional method of the expression engines, `complete`, with the names in scope (DSL-097) and the shapes of what they hold (DSL-122). An optional method doesn't break an engine written before it ([the release proposal, section 5](release.md#5-which-number-to-bump)).

Besides these, `@tessere/dsl` gets:

- **The export's format** (section 5): its type, `readExport`, and `dslOptionsOf`, which turns an export into what `Dsl` takes, given the engines to use.
- **Tolerance for unknown keywords:** the `x-tessere` options and the manifest fields it doesn't know are ignored (section 9).
- **The search for the scripts a file belongs to** (section 8).

## 11. Documentation in manifests

Hover and completion show what a manifest says of a type and its entries: its `description`, its `examples`, its `default`, its `enum` values and its limits. So:

- **Every type, and every entry of a type's schema, SHOULD have a `description`,** written for the authors of scripts, in Markdown, with a first sentence that stands alone, which completion shows beside the entry's name.
- **The standard manifests move their comments** that are meant for authors into descriptions, such as the `path` of an HTTP route and the `Session`, `Handlers` and `Responders` of an HTTP listener. Comments meant for the component's developers stay comments.
- **Verification warns** about a type or an entry without a description, once manifests are verified (CORE-031), so that a custom component gets the same documentation as the standard ones.
- **The values of an enum** can't be described one by one, since the profile of manifest schemas rules out `oneOf` (CORE-029). Section 18 asks whether a keyword should allow it.

## 12. Security and Workspace Trust

VS Code asks whether the authors of a folder are trusted. A folder that isn't trusted opens in Restricted Mode, in which an extension must not run what the folder provides.

- **The extension runs a distribution only to export it,** outside the project: in a folder of its own, or in a container with nothing mounted and no network. It never runs a script, or any other code of a project.
- **In Restricted Mode, the extension runs nothing that the workspace provides or names:**
  - the project's own `tessere` and `node_modules/.bin/tessere`, which the search then skips, or a `tessere` that the `PATH` reaches through a relative entry or an entry inside the folder;
  - the image that a `Dockerfile` of the folder names;
  - the workspace's values of `tessere.path`, `tessere.image`, `tessere.docker.command` and `tessere.root`, which the extension declares as `restrictedConfigurations`.

  The user's own `tessere`, and the built-in Standard Distribution, still serve, so that scripts are still checked.

- **An export is as trusted as the distribution it comes from.** Its schemas are compiled to check values, and a schema from someone who means harm could make a check slow, such as with a `pattern` that takes long to match. In Restricted Mode, exports come only from what the user chose.
- **Checking a script runs none of its code.** The engines parse expressions without evaluating them, and file placeholders are read as text or data.
- **The server reads only regular files,** up to a limit on their size. A placeholder's file that is a FIFO, or a link to `/dev/zero`, would otherwise keep a check from ending. `tessere validate` gets the same reader, since it has the same problem.
- **No virtual workspaces.** The server reads files from a disk, so the extension declares that it doesn't support virtual workspaces (`virtualWorkspaces: false`).

## 13. Changes to existing packages

**`@tessere/dsl`**

- Ranges, expression errors in the validator only, recovery, `Context.ts` and `LanguageService` (section 10).
- The export's format and its reader, and tolerance for unknown keywords (sections 5 and 9).
- The search for the scripts a file belongs to, moved from the runtime and exported (section 8).

**`@tessere/runtime`**

- `loadWiring`, which loads the manifests, the engines and the `process` service, and nothing else, and `Runtime.export(distribution)`, which writes them as an export (section 5).
- `TestFileFinder` uses the DSL's search.

**`@tessere/distro`**

- `tessere export components`, with `--json`, in `TessereCli.ts` (CLI-003).

**`@tessere/manifest`**

- Verification warns about types and entries without a description, once verification exists (CORE-031).

**The standard components**

- Their manifests' comments for authors become descriptions (section 11).

**The VS Code extension**

- `src/extension.ts`: activation, the language client, the commands and the status bar.
- `src/Distribution.ts`: from the settings, what the search finds, whether the workspace is trusted and the platform, which `tessere` or image to use for a script, and how to get its export. It takes the file system, the `PATH` and Docker as arguments, so that it can be tested without them.
- `src/Docker.ts`: `docker image inspect`, pulling with progress, and exporting from an image.
- `src/server.ts`: the language server, on `vscode-languageserver` and the DSL's `LanguageService`, with the documents that are open and when to check them.
- `package.json`: a `main`; the settings, under `contributes.configuration`; the commands; `capabilities.untrustedWorkspaces`, with the restricted settings, and `capabilities.virtualWorkspaces`; and `extensionKind`.

**The docs**

- The User Guide's "Editor support" describes the extension's features, and how to choose a distribution.
- Building a distribution says that editor support comes with every distribution, through `tessere export components --json`, and that a team can give its projects the Docker script with its image as `./tessere`, which the extension and its developers both use.
- The Reference lists `tessere export components`.

## 14. Changes to the repository

The extension gets code, dependencies and a build, which its SPEC leaves to be decided ([section 3](../../packages/vscode/SPEC.md#3-packaging-and-dependencies)):

- **A private workspace.** `packages/vscode` becomes an npm workspace, as `packages/qa` is, so that its dependencies are declared in its own `package.json` and kept in the root lockfile, and Dependabot updates them. It stays `private`, so the packaging check and publishing leave it out, as they do `packages/qa`. It is added to the references of the root `tsconfig.json`, since it imports Tessere's packages through their `dist/`.
  - Its dependencies: `@tessere/core`, `@tessere/dsl`, `@tessere/manifest`, `@tessere/schema`, the three standard expression engines, `vscode-languageclient`, `vscode-languageserver` and `vscode-languageserver-textdocument`.
  - Its development dependencies: `@types/vscode`, `esbuild` and `@vscode/vsce`.
- **A rule for what it depends on.** AGENTS.md gains: the extension may depend on `core`, `dsl`, `manifest`, `schema` and the expression engines, and never on the runtime, `distro` or a distribution. It reads a distribution only through its export, which keeps it static and the same for every distribution.
- **The root package's name.** The extension is named `tessere`, which EXT-016 fixes as part of its id, `tessere.tessere`. The root package is named `tessere` too. If npm refuses a workspace with the root's name, the root package is renamed, since nothing depends on its name.
- **A build.** A root script, `npm run vsix`, in `scripts/vscode.mjs`, since packages have no scripts of their own (AGENTS.md):
  1. builds the packages;
  2. bundles the client with esbuild into one CommonJS file, without `vscode`, and the server into one ES module;
  3. writes the Standard Distribution's export, from the build of `packages/tessere`, beside them, so that the built-in export is always the release's own;
  4. runs `vsce package --no-dependencies`.
- **What the `.vsix` holds.** `.vscodeignore` leaves out the sources, the TypeScript configuration and `node_modules`, which the bundles make unnecessary.
- **Checks.** ESLint, Prettier and Jest already cover `packages/vscode/src`. The code that only calls VS Code's API can't run under Jest, so it stays small, and `scripts/test.mjs` gives the extension a floor in `EXEMPTIONS` if it falls under 80% (NFR-016).
- **CI** builds the `.vsix`, and keeps it as an artifact of the run. Publishing it to the Marketplace is open ([the release proposal, section 15](release.md#15-open-questions)).
- **AGENTS.md and CONTRIBUTING.md** say that the extension stays out of the workspaces while it has no code. They say what it is instead.

## 15. Testing

Following the rules for unit tests (NFR-017, NFR-018) and end-to-end tests (NFR-019):

- **The language service,** in `@tessere/dsl`, with scripts and manifests of the tests' own, read from memory through a reader. A `|` in a test's script marks the position asked about. One test inserts each item that completion offers, and checks that it adds no `DSL_UNKNOWN_*` diagnostic, so that completion and validation agree.
- **Recovery,** with scripts that have several errors, each of which must be reported where it is, with the rest of the script still validated.
- **The export's format,** in `@tessere/dsl`: an export of the tests' own reads into the options that `Dsl` takes; an unknown field is ignored; a newer `format` is refused.
- **The command.** `TessereCli.test.ts` runs `tessere export components --json` on `test/services.yaml`, and checks that the export matches the format's schema, leaves out the types that `exclude` names, gives each engine's scan and the `process` schema, writes nothing else to stdout, and starts no service. It also checks `tessere export components` without `--json`.
- **Fidelity,** end to end in `packages/qa`: scripts that use the real components get the same diagnostics from `Runtime.validate` as from a DSL built from the QA distribution's export, through its JSON, with the standard engines. This is the test that the export holds everything the DSL needs.
- **The extension's server** runs in the test's process over a pair of streams, with a client built on `vscode-languageserver-protocol`, so that the real library speaks the protocol on both sides. It is checked on an export of the tests' own: diagnostics as documents open, change and close; a file of several scripts; a test file; an engine that isn't standard; and later completion and hover.
- **Finding and exporting a distribution.** `Distribution.ts` is tested with stand-ins for what it probes: for each setting, project, `PATH`, trust and platform, the `tessere` or image it chooses and the command it runs. The tests cover the order of section 6: a setting before the search; the project's `./tessere` before its `node_modules/.bin/tessere`; the directory nearest to the script first, and none above the workspace folder; the project before the `PATH`; the built-in Standard Distribution last; and the project skipped in Restricted Mode. Docker is replaced by a stand-in that records its calls, as `DockerWrapper.test.ts` does for the Docker script.
- **The image,** in `npm run test:image`: `docker run --rm --network none --read-only <image> export components --json` gives an export that names the image's distribution.
- **Node.js.** The server's tests also run on the Node.js of the extension's minimum version of VS Code.

## 16. Alternatives considered

- **The distribution serves the language.** Every distribution's `tessere` would have a language server, `tessere lsp`, and the extension would run it, from the npm installation or in a container, and talk to it over stdin and stdout.
  - For: the distribution's own DSL, engines and `process` check the script, so the editor and `tessere validate` always agree, an organization's own engine included, and VS Code's Node.js doesn't matter.
  - Against: a distribution must run for as long as a folder is open, which for Docker users is a container for each folder, with the folder mounted into it. Paths must be translated on Windows, and users mapped differently for rootless Docker, Podman and SELinux.
  - Against: nothing works without Docker or an installation, and every distribution carries a language server and the library for its protocol. The extension is no longer the same for everyone.
  - Engines of an organization's own are rare, and section 9 deals with the versions.
- **Reading the manifests straight from the installation or the image,** with `readManifest`, or `docker cp` out of `/opt/tessere`.
  - For: nothing to run, for an installation.
  - Against: the root types are in `services.yaml`, which DSL authors never see, and the `process` schema and the engines' scans are known only by running the distribution. `exclude` would be applied twice, by the runtime and by the extension. And where an image keeps its files is its own business.
- **The export shipped as a file in the distribution's package and image.**
  - For: nothing to run at all.
  - Against: one more step in building every distribution, whose result can fall out of step with it, and the command is still needed to make it.
- **Only the Standard Distribution, built in.**
  - Against: an organization's own components would all be errors.
- **`tessere validate` on save, without a language server.** The extension would run the command when a file is saved.
  - For: it is simple, and needs nothing new in the DSL.
  - Against: errors appear only on save; each save starts a process, or a container, and loads the distribution again; and there is no completion or hover.
- **The DSL of an npm installation, loaded in the extension.**
  - For: the distribution's own version of the DSL.
  - Against: it works only for npm installations, not images; it runs the project's code inside VS Code; and the extension would no longer be static.

## 17. Phases

| Phase                   | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Errors as you type   | `loadWiring` and `Runtime.export`; `tessere export components --json` and the export's format; the search for a file's scripts in the DSL; the extension's language server with diagnostics, and the built-in Standard Distribution; `tessere.path`, `tessere.image` and the search for `tessere`; exports from commands and images, and keeping them; Workspace Trust; the status bar and the commands; the `.vsix` build; the fidelity and image checks |
| 2. A DSL for editors    | Ranges; expression errors in the validator only; recovery; `Context.ts`; tolerance for unknown keywords; the outline                                                                                                                                                                                                                                                                                                                                      |
| 3. Completion and hover | The language service's completion and hover; `tessere export components` for people; descriptions in the standard manifests, and the warning for one that is missing                                                                                                                                                                                                                                                                                      |
| 4. Navigation           | Definitions and references of ids, imports as links, semantic tokens, code actions for the fixes the DSL suggests                                                                                                                                                                                                                                                                                                                                         |
| Later                   | Completion inside expressions; formatting (DSL-096); diagnostics for files that aren't open; the extension's commands for `validate`, `run` and `test` (EXT-002) and debugging (DBG-001), which run the distribution itself, found with the same setting; a view of the distribution's components; the web                                                                                                                                                |

Phase 1 doesn't change the DSL, so errors as you type come before the work that completion needs.

## 18. Open questions

- **Engines that aren't standard.** Their expressions aren't checked in the editor. Should an engine be able to declare checks that the extension can make without its code, or should the extension load an engine's package from a trusted installation?
- **Engines with arguments.** A distribution may construct a standard engine with arguments in `services.yaml`. Should the export carry them, so that the extension constructs its copy the same way?
- **A different major version.** Is a warning enough, or should the extension also bundle the DSL of the previous major version?
- **The minimum version of VS Code.** The extension asks for 1.105, taken to be the first whose Node.js is 22.18, which Babel 8 declares. Which release that is should be confirmed, and the server's tests run on that Node.js.
- **The project root.** Should the editor default to the workspace folder, rather than to the directory of the main file? It would then accept files that `tessere validate` without `--root` rejects.
- **Several distributions in one folder.** A workspace folder whose projects use different distributions works when each project has its own `tessere`. Without them, it needs a folder for each project in a multi-root workspace, since settings are per workspace folder, until a script says its distribution (DSL-007, OQ-9). The extension could then choose the distribution that a script names.
- **An export file.** Should `tessere.path` also accept a file that `tessere export components --json` wrote, for those who have neither Docker nor the distribution?
- **Describing an enum's values.** A keyword such as `x-tessere.enumDescriptions`, as VS Code's own JSON schemas have, or nothing?
- **The web.** With the Standard Distribution built in, the server could run in a browser, on vscode.dev, if the DSL reads every file through its reader. Is that worth a build for the web?
- **`tessere validate` on `loadWiring`.** Checking a script would be quicker, and would no longer fail for a component that can't load. But `validate` also proves that the distribution loads, which CI may rely on.
- **Pulling through the Docker script.** When the `tessere` that the extension runs is the Docker script, the script pulls its image without the extension asking. Should the extension find the script's image and run it itself instead?

## 19. Accepting the proposal

If the proposal is accepted:

- **Section 6.3 of the specification:** DBG-010 keeps its words, and says how: the extension checks scripts with the DSL it bundles, against the target distribution's export. New requirements say:
  - that the author can set where the `tessere` command is, or a Docker image;
  - that without them, the extension uses the project's own `tessere`, then the one on the system, and then the Standard Distribution built into it;
  - that the extension runs a distribution only to export it;
  - and that in a workspace that isn't trusted, it runs nothing that the workspace provides.
- **Section 5.3:** CLI-003 gains `--json`, the export, and says what it holds.
- **Section 5.4:** DIST-005 says that every distribution exports its wiring with `tessere export components --json`, in the format that `@tessere/dsl` defines. OQ-5's last point is resolved: each distribution makes its export itself, and none is published.
- **Section 4.2:** FW-004 adds giving the wiring to tools without starting any service.
- **Section 1.7:** VER-007 compares the DSL version of the export with the extension's.
- **The extension's SPEC:** section 2.3 specifies the language client and server, the setting, the search, getting exports from installations, images and files, Workspace Trust and the status bar. Section 3 and EXT-016 cover the extension's code, its dependencies and its bundles.
- **The DSL's SPEC:**
  - DSL-086 says which scripts a file is checked in, how their diagnostics merge, and that a file in none of them is checked for its syntax only.
  - DSL-100 says what each range covers, and DSL-101 how the parser recovers.
  - New requirements cover the export's format, ignoring the manifest keywords that the DSL doesn't know, and completion following the validator's rules.
  - The status says what is implemented.
- **The manifest SPEC:** CORE-016 and CORE-029 say that every type and entry SHOULD have a description in Markdown, and CORE-031 that verification warns about one that is missing.
- **The distro and runtime SPECs** gain `tessere export components`, and `loadWiring` and `Runtime.export` with the search for a file's scripts.
- **AGENTS.md** gains the rule for what the extension depends on.
- **Open questions:** the questions of section 18 become open questions of the specification.

The requirements get their ids then, since ids are never reused.
