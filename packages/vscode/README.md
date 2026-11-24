# Tessere for VS Code

Syntax highlighting and editing support for Tessere scripts, the `.tess` files that describe a Tessere service.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. This is a VS Code extension, `tessere.tessere`, not an npm package.

## What it does

Files ending in `.tess` open as the Tessere language, and every part of a script has a colour of its own:

- **Blocks:** the type of a block, such as `HttpListener`, its id in `HttpListener(api)`, and the reference in `Workflow(@check)`.
- **Attributes and keys:** `title = "Shop"`, the keys of object values such as `Content-Type = "text/plain"` and `"@timestamp" = ...`, and the `- ` of list items.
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

It also sets up the editor for the way scripts are written:

- **Indentation:** scripts are indented with 2 spaces, never tabs, so the extension sets `editor.tabSize` to 2 and `editor.insertSpaces` to true for `.tess` files. It also turns off `editor.detectIndentation`. Pressing Enter after a block, an object key or an opening `{{` indents the next line.
- **Folding:** blocks fold by their indentation, and `// #region` and `// #endregion` comments mark regions of your own.
- **Comments and brackets:** Toggle Line Comment (`Ctrl+/`, or `Cmd+/` on macOS) writes `//`. Inside an expression it writes the comment of the expression's language, such as `#` in CoffeeScript. Typing `{` closes it, so typing `{{` gives `{{}}`.
- **Words:** a double click selects a whole id with hyphens, such as `my-http-listener`.

To see how a piece of a script is read, run **Developer: Inspect Editor Tokens and Scopes** from the Command Palette and click it.

## Installing

The extension isn't on the Marketplace yet. Build it from this folder and install the package:

```bash
cd packages/vscode
npx -y @vscode/vsce@4.1.1 package
code --install-extension tessere-0.1.0.vsix
```

To try changes to the grammar without installing anything, open a window that loads the extension from this folder. Reload that window (**Developer: Reload Window**) after each change:

```bash
code --extensionDevelopmentPath="$PWD/packages/vscode" examples/extended
```

## What it doesn't do yet

The colours come from a TextMate grammar, which reads one line at a time without following its indentation. A few lines are therefore ambiguous:

- **An upper-case name alone on its line** is coloured as a block, even inside an object value, where it is a key.
- **A quoted string alone after `- `** is coloured as a string, even when the lines below make it the first key of an object, as in `- "$match"`.

Errors are only shown by `tessere validate`, for now. Completion of block types, attributes and references, errors as you type, formatting, and debugging are planned. See [SPEC.md](SPEC.md).

## License

[GPL-3.0-only](LICENSE)
