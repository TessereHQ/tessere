# Tessere VS Code extension specification

This document specifies the Tessere VS Code extension in detail. It is part of the Tessere specification: read [section 6 of the top-level SPEC.md](../../SPEC.md#6-vs-code-extension) first, which explains the extension's role and holds its user-facing requirements. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

> This document is a draft. Syntax highlighting is specified, and errors as you type are described as [the draft proposal](../../docs/proposals/language-server.md) has them; the rest of the extension will be specified here as it is designed.

## 1. Debugging

To be specified: how the extension connects to a service's debug session (DBG-012) over the Debug Adapter Protocol, locally and in a container (DBG-001, DBG-007), and how it presents breakpoints, stepping and inspection (DBG-002 to DBG-006). A draft, in which the extension connects VS Code to the session in the service, which speaks the Debug Adapter Protocol itself, is in [the debugging proposal](../../docs/proposals/debugging.md#10-the-vs-code-extension).

## 2. Editing

### 2.1 Syntax highlighting

Highlighting (EXT-001) comes from a TextMate grammar, `syntaxes/tessere.tmLanguage.json`, whose scope is `source.tessere`. It follows the lexical structure of scripts in [the DSL's specification](../components/dsl/SPEC.md#3-lexical-structure), as the DSL's tokenizer and parser implement it.

- **EXT-010** (MUST) The extension MUST contribute a language with the id `tessere` for files ending in `.tess`.
- **EXT-011** (MUST) The grammar MUST give each construct of a script a scope from TextMate's conventions, so that themes colour it without knowing Tessere. The scopes it gives are listed below.

  | Construct                                                                           | Scope                                                                                                                                   |
  | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
  | Line and block comments (DSL-031)                                                   | `comment.line.double-slash`, `comment.block`                                                                                            |
  | `import`                                                                            | `keyword.control.import`                                                                                                                |
  | The type of a block, and the name of a schema block given a type (`Result: string`) | `entity.name.type`                                                                                                                      |
  | The id of a block, `Type(id)`                                                       | `entity.name.function`                                                                                                                  |
  | A reference, `@id`, as a value, in `Type(@id)` and as a type                        | `variable.other.constant.reference`                                                                                                     |
  | The name of an attribute or a property, and the key of an object value              | `variable.other.property`                                                                                                               |
  | `=`; `?` after a property's name; `\|` between enum values                          | `keyword.operator.assignment`, `keyword.operator.optional`, `keyword.operator.union`                                                    |
  | The `-` of a list's item                                                            | `punctuation.definition.list.begin`                                                                                                     |
  | Strings and their escapes; a line end inside a string                               | `string.quoted.double`, `string.quoted.single`, `constant.character.escape`; `invalid.illegal.newline`                                  |
  | Numbers (DSL-104)                                                                   | `constant.numeric`                                                                                                                      |
  | `true`, `false`, `null`                                                             | `constant.language.boolean`, `constant.language.null`                                                                                   |
  | Placeholders (DSL-052): the whole, its name, an environment variable's name         | `meta.placeholder`, `support.function.placeholder`, `variable.other.constant`                                                           |
  | The types of a schema (DSL-116): its type words, and formats                        | `support.type.primitive`, `support.type`                                                                                                |
  | An expression: the whole, its `{{` and `}}`, and its engine's selector              | `meta.expression`, `punctuation.section.embedded.begin` and `.end`, `entity.name.function.engine`                                       |
  | The code of an expression, by engine (EXT-012)                                      | `meta.embedded.expression.js`, `meta.embedded.expression.coffee`, `meta.embedded.expression.mustache`, `meta.embedded.expression.other` |

  Every scope ends in `.tessere`, except the scopes of an expression's code, which name its language.

- **EXT-012** (SHOULD) The code of an expression SHOULD be highlighted with the grammar of its engine's language, embedded in the Tessere grammar, so that a script reads as its expressions' languages do elsewhere. The grammar knows the selectors of the Standard Distribution (`packages/tessere/services.yaml`):
  - `(js)` and the default engine embed `source.js`, as do the expressions of templates, which always use the default engine;
  - `(pour)` embeds `source.coffee`;
  - `(mus)` is Mustache text, whose tags the grammar highlights itself.

  An expression with any other selector is plain text, and it ends at the `}}` that matches its `{{`. The `embeddedLanguages` of the grammar's contribution map the code of JavaScript and CoffeeScript expressions to the `javascript` and `coffeescript` languages, so that commenting and brackets in an expression follow its language.

- **EXT-013** (MUST) An expression MUST end where the DSL's tokenizer ends it, including when it spans lines and when its code holds `}}` in a string, a template literal or a comment. A template's expression MUST end at the template's closing quote at the latest.
- **EXT-014** (MUST) The grammar MUST be tested with scripts of the test's own (NFR-018), against each construct of EXT-011 and the ends of EXT-013. The test, `src/grammar.test.ts`, tokenizes them with `vscode-textmate` and `vscode-oniguruma`, the libraries VS Code uses. Stand-ins without rules replace the embedded grammars, which are VS Code's own.

A TextMate grammar reads a line at a time and cannot follow indentation, which a script's structure is. So the grammar tells what a line is from how it starts, and two kinds of line are ambiguous to it:

- **An upper-case name alone on its line** is highlighted as a block, although inside an object value it is a key (DSL-128).
- **A quoted string alone after `- `** is highlighted as a string, although it is the first key of an object when the lines below it are indented further.

The language server's semantic tokens (section 2.3) mark both as keys, `property`, and the extension turns semantic highlighting on for scripts, `editor.semanticHighlighting.enabled`, so that every theme shows them as keys.

### 2.2 Editor configuration

- **EXT-015** (SHOULD) The extension SHOULD configure the editor for the syntax of scripts, through `language-configuration.json` and `configurationDefaults`:
  - **Highlighting:** for the `tessere` language, `editor.semanticHighlighting.enabled` is true, so that the language server's semantic tokens correct what the grammar can't read (section 2.1).
  - **Indentation:** for the `tessere` language, `editor.tabSize` is 2, `editor.insertSpaces` is true and `editor.detectIndentation` is false, since a level is two spaces and tabs are not allowed (DSL-032). Enter indents after a block's header, a name alone on its line, a property declared without a type, and a line that ends with `{{`. `}}` at the start of a line outdents it. Enter after `- name = value` aligns the next line with `name`.
  - **Folding:** by indentation, with blank lines belonging to the block below them (`offSide`), and between `// #region` and `// #endregion`.
  - **Comments and pairs:** `//` and `/* */` are the comments. `{`, `[`, `(`, `"`, `'` and `/*` close automatically, so typing `{{` gives `{{}}`.
  - **Words:** a word includes hyphens, so that an id such as `my-http-listener` is one word.

### 2.3 Language server

Errors as you type (DBG-010) come from a language server of the extension's own, as [the draft proposal](../../docs/proposals/language-server.md) describes, whose four phases are implemented. Until it is accepted, its requirements have no ids.

- **The server** (`src/Server.ts`, started by `src/serve.ts`) is a process of its own on VS Code's Node.js, on `vscode-languageserver`. It bundles `@tessere/dsl` and the standard expression engines, and checks each script file as it is opened and changed, about 200 ms after the last change (`src/Checker.ts`): a file as part of the scripts that hold it, with `ScriptFinder` (DSL-086), and else as part of those that import it from elsewhere in the workspace folder; a test file attached to its scripts, as `tessere test` checks it; and a file that no script holds for its syntax only, with `Dsl.checkSyntax`: its syntax errors and those of its expressions. It publishes the problems of every file of those scripts, each over the range the DSL gives it, or the token at a point, such as where an engine finds an error in an expression; since the DSL recovers from syntax errors (DSL-101), a script shows every problem at once. Each has the DSL's code, linked to [section 11 of the DSL SPEC](../components/dsl/SPEC.md#11-diagnostics). It reads a file as the editor has it, and else from the disk, only if it is a regular file under 16 MB.
- **The distribution.** The server asks the client which distribution checks the scripts of a directory, and the client answers with its export, `tessere components --json`, which the server reads with `readExport`. Engines the extension doesn't have, such as an organization's own, are stand-ins whose expressions are found as the export says, and not checked (`src/Engines.ts`).
- **Choosing it** (`src/Distribution.ts`). `tessere.path` names a `tessere` command, absolute or relative to the workspace folder; else `tessere.image` names a Docker image. Without either, the client takes the project's own `tessere`, from the script's directory up to the workspace folder, `./tessere` before `node_modules/.bin/tessere` in each directory, then the first `tessere` on the `PATH`, then the Standard Distribution, whose export the extension carries. In a workspace that isn't trusted, the project's own commands, and entries of the `PATH` that are relative or inside the folder, are skipped, and the settings that name what runs are restricted.
- **Getting the export** (`src/Exporter.ts`). The client runs `tessere components --json` in a folder of its own, or the image with `docker run --rm --pull never --network none --read-only --tmpfs /tmp --cap-drop ALL` and nothing mounted, and keeps the export in its storage: a command's at once in a later session, made again in the background; an image's by its id. It doesn't run the image with `--security-opt no-new-privileges`, which Docker installed as a snap refuses: AppArmor then won't let the snap's confined daemon start the container's program, and with no capabilities a set-user-ID program gains none anyway. It asks before it pulls an image. A distribution that can't export is reported, and its scripts are checked against the Standard Distribution meanwhile. It warns when the export's DSL is of another line than the extension's (VER-007), and when an engine's expressions aren't checked.
- **Completion.** The server answers `textDocument/completion` with the DSL's `LanguageService.complete`, after the characters `@`, `(`, `%`, `"` and `=`, and as a name is typed: snippets that replace the word being written, indented as its line is, which complete again after an `@`. The definitions of the scripts that hold the file, for references, and the script files of its workspace folder, for imports, are read only when they are needed, from the checker (`definitionsOf`, `importableFrom`). Each item's documentation is made when the editor asks for it, with `completionItem/resolve`. A hover over a reference shows the definition it refers to.
- **Navigation.** `textDocument/definition` leads from an `@id`, or the id of a block written `Type(@id)`, to the definitions of the scripts that hold the file with that id (`Dsl.definitions`), or to the blocks of its type with that id, as an alias's handler (DSL-108); and from the path of an `import` or a file placeholder to its file. `textDocument/references` gives the references to the id at a position in every file of those scripts, and the blocks that have it if the editor asks (`Dsl.ids`). `textDocument/documentLink` makes the paths of imports and file placeholders links, but data URLs.
- **Quick fixes.** Each diagnostic for which the DSL suggests a fix (DSL-100) carries it in its `data`, as the edits of the protocol, and `textDocument/codeAction` gives it back as a quick fix: the name, type, id, key or enum value that was meant, or indenting an entry one level less. An edit that the file's text doesn't hold, such as indenting an empty line less, is left out.
- **Semantic tokens.** `textDocument/semanticTokens/full` marks the keys of objects that the grammar reads as blocks or strings (section 2.1), from the DSL's `LanguageService.semanticTokens`.
- **Outline.** The server answers `textDocument/documentSymbol` with the DSL's `LanguageService.symbols`: the blocks of the file that can be read, each with those inside it and the kind of its type, for the Outline view and the breadcrumbs.
- **Hover.** The server answers `textDocument/hover` with the DSL's `LanguageService` for the distribution of the file's directory: what a block's type, a child, a collection or an attribute is, from the manifests, as Markdown, with each entry marked `!` if it is required and `?` if it isn't. The block under the pointer is found from the indentation of the lines above it, so a hover works in a script that doesn't parse.
- **In the editor** (`src/extension.ts`). The status bar names the distribution of the script in the editor and where it comes from, and opens **Tessere: Select Distribution**, which writes `tessere.path` or `tessere.image` to the folder's settings, offering what the search finds and a service `Dockerfile`'s `FROM` image. **Tessere: Reload Distribution** and **Tessere: Show Output** go with it. The exports are made again, and the open scripts checked again with them, when a setting changes, the project's `tessere` or `node_modules/.bin/tessere` changes, a `manifest.yaml` or a `services.yaml` in the workspace changes, or the workspace is trusted. Once something has changed, a command is run again before its export is given; a kept export is given at once only at the start of a session.

The open points of the proposal, and what it leaves for later, such as completion inside expressions, are to come.

Commands and launch configurations for the CLI's tasks (EXT-002) are to be specified.

## 3. Packaging and dependencies

- **EXT-016** (MUST) The extension MUST be packaged as a `.vsix` with the id `tessere.tessere` (`publisher.name`), built with `@vscode/vsce` from `packages/vscode`. It is not an npm package: its `package.json` is `private`, and `.vscodeignore` leaves its tests and this document out of the package.

`packages/vscode` is a private npm workspace, as `packages/qa` is, and is among the references of the root `tsconfig.json`, so the build type-checks it, Jest runs its tests, and `npm run test:cov` measures them, with a floor in `EXEMPTIONS` for its entry points, which run only in VS Code. The packaging check and publishing leave it out, since it is private. It depends on `@tessere/core`, `@tessere/dsl` and the standard expression engines, and on `vscode-languageclient` and `vscode-languageserver`, and never on the runtime, `@tessere/distro` or a distribution: it reads a distribution only through its export.

`npm run vsix` (`scripts/vscode.mjs`) bundles the client with esbuild into one CommonJS file, `out/extension.js`, which VS Code loads, and the server into one ES module, `out/server.mjs`, writes the Standard Distribution's export beside them as `out/standard.json`, and packages the folder with `@vscode/vsce`, without `node_modules`. CI keeps the `.vsix` with each run. The extension needs VS Code 1.105 or later, for a Node.js that the JavaScript engine's Babel 8 runs on. It is not yet published to the Marketplace.

## Status

Syntax highlighting (EXT-010 to EXT-014) and the editor configuration (EXT-015) are implemented, and the extension packages as a `.vsix` (EXT-016). Errors as you type (DBG-010) are implemented as section 2.3 describes, the four phases of [the draft proposal](../../docs/proposals/language-server.md), and tested with stand-ins for the commands and Docker, and with the server driven over a pair of streams by a client of the protocol's own library. Since the DSL recovers from syntax errors (DSL-101) and gives ranges (DSL-100), a script shows every problem at once, each over what it concerns. The outline is implemented, with the proposal's second phase, completion and hover documentation, with its third, and navigation, quick fixes and semantic tokens, with its fourth. Formatting, the rest of EXT-001, since the DSL has no formatter yet (DSL-096), commands (EXT-002) and debugging (DBG-001 to DBG-006) are planned.
