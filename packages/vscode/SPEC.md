# Tessere VS Code extension specification

This document specifies the Tessere VS Code extension in detail. It is part of the Tessere specification: read [section 6 of the top-level SPEC.md](../../SPEC.md#6-vs-code-extension) first, which explains the extension's role and holds its user-facing requirements. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

> This document is a draft. Syntax highlighting is specified; the rest of the extension will be specified here as it is designed.

## 1. Debugging

To be specified: how the extension connects to a service's debug session (DBG-012) over the Debug Adapter Protocol, locally and in a container (DBG-001, DBG-007), and how it presents breakpoints, stepping and inspection (DBG-002 to DBG-006).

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

### 2.2 Editor configuration

- **EXT-015** (SHOULD) The extension SHOULD configure the editor for the syntax of scripts, through `language-configuration.json` and `configurationDefaults`:
  - **Indentation:** for the `tessere` language, `editor.tabSize` is 2, `editor.insertSpaces` is true and `editor.detectIndentation` is false, since a level is two spaces and tabs are not allowed (DSL-032). Enter indents after a block's header, a name alone on its line, a property declared without a type, and a line that ends with `{{`. `}}` at the start of a line outdents it. Enter after `- name = value` aligns the next line with `name`.
  - **Folding:** by indentation, with blank lines belonging to the block below them (`offSide`), and between `// #region` and `// #endregion`.
  - **Comments and pairs:** `//` and `/* */` are the comments. `{`, `[`, `(`, `"`, `'` and `/*` close automatically, so typing `{{` gives `{{}}`.
  - **Words:** a word includes hyphens, so that an id such as `my-http-listener` is one word.

### 2.3 Language server

To be specified: diagnostics as an author types (DBG-010), with completion and hover documentation for component types, attributes, configuration keys and references, preferably through a language server. These points are open:

- **Which types a script can use.** They come from the target distribution's manifests (DSL-020). Its exported service wiring (DIST-005) does not exist yet. The server could read the `services.yaml` of a project, or the Standard Distribution's, with the manifests of its packages, through `@tessere/manifest`. The DSL's `Validator` also needs the distribution's expression engines, which are code rather than data.
- **Where the server runs.** Tessere's packages require Node.js 24 or later (NFR-007), which VS Code's own runtime may not provide, so the server may need a Node.js of the author's.
- **Loading a project's code.** The engines, and the packages a project's `services.yaml` names, are code of the project. The server should load them only in a trusted workspace.
- **Incomplete scripts.** The parser stops at the first syntax error (DSL-101), so completion in a script that is being written needs either recovery in the parser or a reading of the lines around the cursor of the server's own.
- **Repository tooling.** The extension would then have code, dependencies and a build. It would become an npm workspace with TypeScript sources, which the scripts must build and test without treating it as an npm package (see section 3).
- **Formatting.** The formatter (DSL-096) belongs to the DSL component. The extension would call it.

Commands and launch configurations for the CLI's tasks (EXT-002) are to be specified.

## 3. Packaging and dependencies

- **EXT-016** (MUST) The extension MUST be packaged as a `.vsix` with the id `tessere.tessere` (`publisher.name`), built with `@vscode/vsce` from `packages/vscode`. It is not an npm package: its `package.json` is `private`, and `.vscodeignore` leaves its tests and this document out of the package.

While the extension is declarative, with contributions and no code, `packages/vscode` is in neither the npm workspaces nor the references of the root `tsconfig.json`. The scripts that build, test and pack packages therefore leave it alone (`test:packages` checks every referenced package as an npm library). Prettier and ESLint check its files, Jest runs its test, and the test's libraries are development dependencies of the root `package.json`.

Which Tessere packages the extension builds on, once it has code, is to be specified with the language server (section 2.3). It is not yet published to the Marketplace.

## Status

Syntax highlighting (EXT-010 to EXT-014) and the editor configuration (EXT-015) are implemented, and the extension packages as a `.vsix` (EXT-016). Formatting, the rest of EXT-001, is not, since the DSL has no formatter yet (DSL-096). The language server (DBG-010), commands (EXT-002) and debugging (DBG-001 to DBG-006) are planned.
