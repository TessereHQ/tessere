# Tessere for VS Code

Errors as you type, hover documentation, syntax highlighting, editing support and debugging for Tessere scripts, the `.tess` files that describe a Tessere service, checked against the distribution each project uses.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. This is a VS Code extension, `tessere.tessere`, not an npm package.

## What it does

### Errors as you type

The extension checks a script as you type, as `tessere validate` does, and underlines each problem over what it concerns, such as the entry, the value or the import, with its code, such as `DSL_UNKNOWN_ATTRIBUTE`, which links to its explanation. A syntax error doesn't hide the others: the rest of the script is checked all the same, and every problem shows at once. A block with a syntax error isn't also said to lack what it may have lost. A file is checked as part of the scripts that import it, a test file as `tessere test` checks it, and a file that no script holds for its syntax and its expressions only.

It checks a script against the distribution of its project, so that an organization's own components are checked as the standard ones are. To find it, it takes the first of:

1. **The `tessere.path` setting:** the distribution's command to use, as an absolute path or one relative to the workspace folder, such as `./tessere`. Or else **`tessere.image`:** a distribution's Docker image, such as `ghcr.io/acme/tessere:1.4`, which the extension runs itself.
2. **The project's own distribution,** from the script's folder up to the workspace folder: `./tessere`, such as a copy of the Docker script with the project's image as its default, then a distribution installed in the project with npm, as a dependency of its `package.json`. Its command may have any name: `@tessere/tessere-cli`, for command-line apps, whose command is `tessere-cli`, is found too, and so is your organization's own. When a project has several, the one whose command is `tessere` comes first.
3. **The `tessere` on the `PATH`,** a distribution installed with `npm install -g`, or the Docker script. For one installed there whose command has another name, set `tessere.path`.
4. **The Standard Distribution,** which the extension has built in, so that it works with nothing else installed.

It runs that command once, as `tessere export components --json`, which prints the distribution's export, and keeps it. An image is run with nothing mounted and no network, and the extension asks before it pulls one. The status bar shows the distribution of the script you're editing; click it, or run **Tessere: Select Distribution**, to choose another. It exports it again by itself when a `manifest.yaml` or a `services.yaml` in the workspace changes, as while you write a component or a distribution, when npm installs something, and when a setting changes, and it looks for the project's distribution again when a `package.json` changes. **Tessere: Reload Distribution** exports it again at once, and **Tessere: Show Output** shows what the extension ran.

A team can commit its choice in `.vscode/settings.json`:

```json
{
  "tessere.image": "ghcr.io/acme/tessere:1.4"
}
```

Other settings: `tessere.root`, a project root relative to the folder, as `--root` gives one to `tessere validate`; `tessere.docker.command`, the Docker command; and `tessere.trace.server`.

In a workspace you haven't trusted, the extension runs nothing that the workspace provides or names: it uses the `tessere` on your `PATH`, or the Standard Distribution built in.

### Completion

As you type, the extension offers what may be written where you are, from the manifests of the distribution that checks the script:

- **On a new line in a block:** the entries it doesn't have yet, the required ones first, and the blocks of its kinds, such as the listeners, connectors and workflows a `Service` holds. Choosing a block writes its id's parentheses and its required entries below it: `Routes` writes its first `Route` with its `method`, `path` and `Handlers`.
- **Below a collection,** such as `Routes`: the types it holds.
- **After an attribute's `=`:** the values its schema allows, such as `"GET"` or `true`, its default, an `@` reference to each definition of the kind it refers to, the names of events, and `{{ }}` or `%env()%` where an expression or a placeholder may be written.
- **After `Type(@`,** such as `Workflow(@`: the ids it can refer to.
- **In `import "`:** the script files it can name.

Each item's documentation is the hover's, shown when you select it. Completion works while the script has errors, since it reads where you are from the indentation of the lines above.

### Navigation and quick fixes

- **Go to Definition** (F12) on a reference, such as `@quote` or `Workflow(@quote)`, opens the block it refers to, in whichever file of the script it is; on the path of an `import` or of `%file(...)%`, `%json(...)%` or `%yaml(...)%`, it opens the file. Those paths are links too.
- **Find All References** (Shift+F12) on an id, where it is defined or where it is referred to, lists every reference to it in the script.
- **Quick fixes** (Ctrl+.) make the fixes the DSL suggests: the name, type, id or value that was meant, for one that differs by a letter or two, such as `Rotues` for `Routes`, or indenting an entry one level less when it is indented one level too deep.
- **Highlighting** of the keys of objects that the grammar would read as blocks or strings is corrected by the language server.

### Outline

The Outline view, and the breadcrumbs above the editor, list the blocks of the file, each with those inside it and what it is, such as `HttpListener(api)` · `listener`, as far as the file can be read while you write it.

### Hover documentation

Hold the pointer over a block's type, such as `HttpListener`, to see what it is and what can go below it: its description, its kind and package, and tables of its parameters, what it takes in parentheses, such as its id, of its children, with the form of each (child, collection, or blocks in its body), and of its attributes, each table with the required entries first. Each entry is marked `!` if it is required and `?` if it isn't, as in `port!` and `host?`, and described: what it takes, and what its manifest says of it. Over a child such as `Config`, the hover lists its attributes; over a collection such as `Routes`, the types it holds; over an attribute such as `port`, its type, its limits and its default; and over a reference such as `@check`, the definition it refers to, its description, and where it is, as a link that opens it there.

The hover comes from the manifests of the distribution that checks the script, so a custom distribution's own components are documented as the standard ones are. It finds the block under the pointer from the indentation of the lines above, so it works while the script has errors, as it does while you type. It shows what a manifest's `description`s say, and the standard components describe every type and entry. `tessere export components --type HttpListener` prints the same in a terminal, and then what the hover leaves out, such as the request and the response of a connector.

### Highlighting

Files ending in `.tess` open as the Tessere language, and every part of a script has a colour of its own:

- **Blocks:** the type of a block, such as `HttpListener`, its id in `HttpListener(api)`, and the reference in `Workflow(@check)`.
- **Attributes and keys:** `name = "Shop"`, the keys of object values such as `Content-Type = "text/plain"` and `"@timestamp" = ...`, and the `- ` of list items.
- **Values:**
  - strings, with their escapes;
  - numbers in every form the DSL reads, such as `16_000`, `-1.5` and `0xFF`;
  - `true`, `false` and `null`;
  - references such as `@orders-db`;
  - lists such as `["created", "deleted"]`.
- **Placeholders:** `%env(PORT, "8080")%`, `%secret(API_KEY)%`, and `%file(...)%`, `%json(...)%` and `%yaml(...)%`.
- **Schemas:** `name?: string = "x"`, `tags: [string]`, `extra: map(integer)`, `home: @address` and enums such as `"NL" | "DE"`. The type words and formats are coloured as types.
- **Expressions:** the code between `{{` and `}}` is highlighted in the language of its engine:
  - JavaScript for `{{ ... }}` and `(js){{ ... }}`, and in templates such as `"Bearer {{ config.token }}"`;
  - CoffeeScript for `(pour){{ ... }}`;
  - Mustache tags for `(mus){{ ... }}`.

  An expression may span lines. These are the engines of the Standard Distribution; an expression with another engine's selector is shown as plain text.

- **Comments** and `import "..."`.

### Editing

It also sets up the editor for the way scripts are written:

- **Indentation:** scripts are indented with 2 spaces, never tabs, so the extension sets `editor.tabSize` to 2 and `editor.insertSpaces` to true for `.tess` files. It also turns off `editor.detectIndentation`. Pressing Enter after a block, an object key or an opening `{{` indents the next line.
- **Folding:** blocks fold by their indentation, and `// #region` and `// #endregion` comments mark regions of your own.
- **Comments and brackets:** Toggle Line Comment (`Ctrl+/`, or `Cmd+/` on macOS) writes `//`. Inside an expression it writes the comment of the expression's language, such as `#` in CoffeeScript. Typing `{` closes it, so typing `{{` gives `{{}}`.
- **Words:** a double click selects a whole id with hyphens, such as `my-http-listener`.

To see how a piece of a script is read, run **Developer: Inspect Editor Tokens and Scopes** from the Command Palette and click it.

### Debugging

Set breakpoints on a script's routes, the calls of its handlers, its responders, its workflows, its agents and its steps, and press F5 with the script open: the extension runs it with `tessere debug`, in a terminal of its own, and VS Code pauses each request at the breakpoints it reaches, while the service goes on answering the others. Step over, into a workflow, a sub-workflow, an agent's tools or a step's connector call, and out of them; read what each definition sees, such as `request`, `params` and `state`, and the service's config; and evaluate expressions, written as between `{{ }}` in a script, in the Debug Console. Edit a breakpoint to give it a condition, a hit count, or a message to log in place of pausing, with expressions between `{ }`, such as `Order {params.id}`. Tick **Failures** in the Breakpoints view to pause where a failure is first reported. The Debug Console shows the service's app log too, from `info`, or from the configuration's `logLevel`. The values of the script's secrets show as `‹secret›`, and those that a schema marks `sensitive` as `‹sensitive›`.

To debug tests, press F5 with a test file open, or run **Tessere: Debug Tests**, from the Command Palette, the editor's Run menu, or the menu of a test file or a folder in the Explorer: the extension runs them with `tessere test --debug`, one at a time, and pauses at the breakpoints of the tests, their mocks and the script. **Tessere: Debug Script** debugs the script open in the same way.

It runs the command of the distribution that checks the script: the one `tessere.path` names, or the project's own, or the `tessere` on your `PATH`, or the image `tessere.image` names, as [the Docker script](../tessere/docker/tessere) runs it, on Linux and macOS. An app runs once, with the command line that the configuration's `args` give it after `--`, such as `"args": ["--", "hello", "--name", "Ada"]`. To configure the launch, or to attach to a service that runs with `tessere debug` elsewhere, such as in a container, add a configuration of type `tessere` to `launch.json`:

```json
{
  "configurations": [
    {
      "type": "tessere",
      "request": "launch",
      "name": "Debug the shop",
      "script": "${workspaceFolder}/index.tess",
      "envFile": "${workspaceFolder}/.env.debug"
    },
    {
      "type": "tessere",
      "request": "launch",
      "name": "Debug the quotes' tests",
      "test": "${workspaceFolder}/quote.test.tess",
      "only": ["quotes-a-parcel"],
      "logLevel": "debug"
    },
    {
      "type": "tessere",
      "request": "attach",
      "name": "Attach to the shop",
      "port": 4711,
      "token": "${env:TESSERE_DEBUG_TOKEN}",
      "pathMappings": [{ "localRoot": "${workspaceFolder}", "remoteRoot": "/app/script" }]
    }
  ]
}
```

The [User Guide](../../docs/user-guide.md#debugging) has the details.

## Installing

> **Tessere is currently in BETA release. Any release may include breaking changes.**

The extension isn't on the Marketplace yet. Build it from a checkout of the repository, and install the package:

```bash
npm run vsix
code --install-extension packages/vscode/tessere-0.1.0.vsix
```

It needs VS Code 1.105 or later. `npm run vsix` builds the packages, bundles the extension into `packages/vscode/out/`, writes the Standard Distribution's export beside it, and packages the folder.

To try changes without installing anything, run `npm run vsix`, then open a window that loads the extension from this folder. Run `npm run vsix` again and reload that window (**Developer: Reload Window**) after each change:

```bash
code --extensionDevelopmentPath="$PWD/packages/vscode" examples/extended
```

## What it doesn't do yet

The colours come from a TextMate grammar, which reads one line at a time without following its indentation. A few lines are therefore ambiguous:

- **An upper-case name alone on its line** is coloured as a block, even inside an object value, where it is a key.
- **A quoted string alone after `- `** is coloured as a string, even when the lines below make it the first key of an object, as in `- "$match"`.

Expressions of an engine that the extension doesn't have, such as an organization's own, aren't checked in the editor; `tessere validate` checks them. Formatting is planned. See [SPEC.md](SPEC.md).

## License

[Apache-2.0](LICENSE)

The extension bundles third-party packages. Their licences are in `out/ThirdPartyNotices.txt`, in the folder where VS Code installs the extension.
