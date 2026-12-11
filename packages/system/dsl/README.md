# @tessere/dsl

The Tessere DSL. It reads a Tessere script, checks it against the components your distribution offers, and turns it into a service model that the runtime starts.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere`, which runs your scripts with the `tessere` command.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/dsl
```

Requires Node.js 24 or later.

## Processing a script

`Dsl` reads a script and its imports, checks it against your distribution's components, and returns a service model for the runtime to start:

```ts
import { readFile } from 'node:fs/promises';
import { Dsl } from '@tessere/dsl';

const dsl = new Dsl({
  read: (path) => readFile(path, 'utf8'),
  manifests,
  engines,
  rootType: 'Project',
});

const { diagnostics, model } = await dsl.process('index.tess');
diagnostics.forEach((diagnostic) => console.error(String(diagnostic)));
```

You get a list of `diagnostics` every time, and a `model` only if none of them is an error. Warnings don't stop a model from being built. Syntax errors and files that can't be read are reported as diagnostics too, and don't stop the rest of the script from being checked: you get every problem at once. A block with a syntax error isn't also said to lack what it may have lost, such as a required entry. Each diagnostic's `location` has the range of what it concerns, with its `end`.

`dsl.checkSyntax(path)` checks a file read on its own, such as one that no script imports: its syntax errors, and what its expressions' engines find wrong with them.

In the model, each component is a node with its `type`, `kind`, `id`, `attributes` and `children`, with defaults from the manifests already applied. Environment variables, secrets, expressions and templates stay as they are, marked with a `$__value__` property, because they are only known when the service runs. A reference such as `@my-workflow` holds the node it points to.

### The project root

Imports and the paths of `%file(...)%`, `%json(...)%` and `%yaml(...)%` are relative to the file that holds them, and can't leave the project root, which is the directory of the main file unless you give another:

```ts
await dsl.process('src/index.tess', { projectRoot: '.' });
```

A file's path can also be a `data:` URL, which holds the file's text. `decodeDataUrl`, `encodeDataUrl`, `isDataUrl` and `mediaTypeOf` read and write them.

## Bundling a script

`bundle` validates a script and, if it has no errors, gives it as one file: each import replaced by the text of the file it names, indented to its place and with its comments, and each file it reads embedded as a base64 data URL.

```ts
const { diagnostics, bundle } = await dsl.bundle('src/index.tess', { projectRoot: '.' });
if (bundle !== null) {
  await writeFile('dist/index.tess', bundle.source);
}
```

`bundle.sources` lists the absolute paths of the `.tess` files it was made from. `Bundler` does the bundling, for a script you have already validated.

## Parser API

```ts
import { Parser } from '@tessere/dsl';

const nodes = new Parser('Project\n  title = "Example"').parse();
```

`parse` returns an array of AST nodes, of kind `Instance`, `Collection` or
`Import`, and throws an `UnexpectedTokenException` for the first syntax error.
`parseAll` reads past syntax errors instead, as an editor needs: it gives the
nodes it can read, every syntax error as a `Diagnostic`, and whether a block at
the top of the file couldn't be read. After an entry it can't read, it goes on at
the next line indented no deeper than that entry, and marks the block, object or
list that held it `incomplete`:

```ts
const { nodes, diagnostics, incomplete } = new Parser('Project\n  title = ?\n  version = "1"').parseAll();
```

Each node and value has a `location`: its file, the files that imported it, the
line and column where it starts, and the `end` of its range. A block's location
is its header; `Node.end` is where its body ends. Attribute values are:

| Syntax                        | AST value                                                     |
| ----------------------------- | ------------------------------------------------------------- |
| String, number, boolean, null | `string`, keeping any quotes, so `null` differs from `"null"` |
| `["a", "b"]`, or `- ` items   | `ListValue`                                                   |
| `key = value` entries below   | `ObjectValue`                                                 |
| `{{ ... }}`                   | `Expression`, with its text left unparsed                     |
| `"Bearer {{ ... }}"`          | `Template`: its text and `Expression` parts, in order         |
| `%env(NAME)%`                 | `EnvPlaceholder`                                              |
| `%env(NAME, "default")%`      | `EnvPlaceholder` with a default for a variable that isn't set |
| `%secret(NAME)%`              | `SecretPlaceholder`                                           |
| `@id`                         | `IdReference`                                                 |

The parser works on one source string. It records imports as `Import` nodes and
does not read files, and it records `@id` references without checking that the
id exists. Write `\{{` in a string for a literal `{{`.

To find where each expression ends as its engine does, pass the expression
engines, or only their `scan`s, to `Parser` or `ParserLoader` as a second
argument: an engine of templates, such as Mustache, is scanned as text. Without
them, every expression is scanned as code. The parser doesn't check the text of
an expression: the validator does, and `Dsl.checkSyntax` checks the expressions
of a file read on its own. See
[`@tessere/expression-javascript`](../../components/expression-javascript),
[`@tessere/expression-mustache`](../../components/expression-mustache) and
[`@tessere/expression-coffeescript`](../../components/expression-coffeescript).

To load a script and its imports, use `ParserLoader`. You give it a function that
reads a file, and it returns one AST in which each `Import` node is replaced by
the blocks of the imported file:

```ts
import { readFile } from 'node:fs/promises';
import { ParserLoader } from '@tessere/dsl';

const loader = new ParserLoader((path) => readFile(path, 'utf8'));
const { root, diagnostics } = await loader.load('./index.tess');
```

Import paths are relative to the importing file. `load` gives the main file's
root block, undefined if it can't be read, and the problems of every file: their
syntax errors, and each import that fails, reported where the import is written,
as `DSL_IMPORT`. A main file that can't be read is `DSL_SCRIPT_NOT_FOUND`, without
a location, and its message names the file by its full path and says why, as in
`Cannot read the script /home/me/shop/index.tess: no such file or directory`. It
loads what it can: an import that fails is left out, and its block marked
`incomplete`. A diagnostic's `location` names the file concerned, and its
`importChain` the files that led to it, nearest first.

`Tokenizer`, token types, AST classes, and `UnexpectedTokenException` are also
exported.
`TokenType` is a numeric enum: compare token types against its members rather
than string names or fixed numeric values. Diagnostic output uses the names.

For a diagnostic token and AST listing, run
`node node_modules/@tessere/dsl/dist/cli.js path/to/script.tess`, or call
`visualize(source)` from TypeScript. Invalid input is reported as an error.

## Validator API

`Validator` runs after the script and its imports are loaded. It is given the
distribution's component manifests, as data, its expression engines, and the
type of a script's root block:

```ts
import { ParserLoader, Validator } from '@tessere/dsl';

const { root } = await new ParserLoader(read, engines).load('index.tess');
const diagnostics = root === undefined ? [] : new Validator(manifests, engines, 'Project').validate(root);
```

It returns a list of diagnostics, each with a `severity`, a `code`, a `message`
and a `location`, and `toString()` prints one for a reader:

```
index.tess:137:24: error DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'my-workflw'. Available: my-workflow
```

It reports:

- A block whose type is unknown or not accepted where it is written, and an id
  that is missing, or given where its type takes none.
- An entry its manifest does not declare, a missing required one, one written in
  the wrong form or more than once, and a value that does not match its schema.
- A collection whose manifest marks it `inline`, such as the project's
  listeners, written under its name rather than as the blocks it holds,
  directly in its block's body, and a block there that no collection of the
  block accepts.
- A block that can never be used, because a block above it in a collection
  whose manifest declares `firstMatch`, such as a handler's responders, always
  matches first (a warning).
- An expression, placeholder or reference where the manifest does not permit one,
  and a file placeholder, such as `%json("rates.json")%`, where a value must be
  known when validating or must be a reference.
- A file placeholder whose file cannot be read, or, for `%json(...)%` and
  `%yaml(...)%`, does not hold valid JSON or YAML.
- Keys of an object that do not match the schema it is tied to, such as the
  `params` of a handler's `Workflow(@id)` and that workflow's `Params`, and
  values written as literals that do not match it.
- Schema blocks, such as `Params`, with a keyword the schema language does not
  have, a type that conflicts with what its keywords imply, or a default that
  does not match it.
- A property an expression reads that the schema of what it reads does not
  declare, such as `params.nmae`.
- An `@id` that is not one of the root block's definitions, the blocks of its
  collections, or is not of the kind the manifest expects, and ids repeated
  among them.
- An alias, such as `Handler(@check)`, that stands for no definition of its type
  in an enclosing block's collections, has a body, or is not an entry of a
  collection.
- A name an expression declares that is already one it is given, such as
  `const state = ...` in a step.
- A name in an expression that is not in scope at that position. `config` is
  always in scope, and the rest comes from `x-tessere.scope` in the manifests.
- An id repeated in one collection, or expression results that differ between
  runs where an expression runs more than once.
- A `config` key that is never defined, or in `Config`, that is read above where
  it is defined.
- Problems the expression engines report, including warnings, where the engine
  finds them in the expression.

A block, an object or a list that the parser marked `incomplete`, because an
entry of it couldn't be read, isn't said to lack an entry, a key, an id, or
blocks or items it needs at least some of.

## Grammar

The structure of a script is its indentation: the entries of a block, an
object or a list are the lines below it, indented by exactly two more spaces.

```ebnf
script     = block ;                                 (* the main file *)
imported   = block { block } ;                       (* an imported file *)
block      = header NL [ INDENT { entry } DEDENT ] ;
header     = Name [ "(" [ "@" ] Id ")" ] [ ":" type ] ;
entry      = attribute | object | block | property | import ;
attribute  = Name "=" value NL ;
object     = Name NL [ INDENT ( { pair } | { item } ) DEDENT ] ;
pair       = Key "=" value NL | Key NL [ INDENT ( { pair } | { item } ) DEDENT ] ;
item       = "- " ( value NL | pair { pair } ) ;
import     = "import" String NL ;

property   = Key [ "?" ] ":" [ type ] [ "=" value ] NL [ INDENT { entry } DEDENT ] ;
type       = Name | Reference | "[" type "]" | "map(" type ")"
           | literal { "|" literal } ;

value      = String | Number | Boolean | Null | list | Reference
           | EnvPlaceholder | SecretPlaceholder | FilePlaceholder | Expression ;
list       = "[" [ value { "," value } ] "]" ;
Key        = Id | String ;
```

A `property` is written only in a schema block, such as a workflow's `Params`,
where the entries below it are its keywords and, for a list, its `- ` item.

| Terminal            | Form                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------- |
| `NL`                | The end of a line                                                                            |
| `INDENT`, `DEDENT`  | The start of the lines indented by two more spaces, and of the line indented less after them |
| `Name`              | A letter or `_`, then letters, digits or `_`                                                 |
| `Id`, `Key`         | A `Name` that may also contain `-` after the first character                                 |
| `String`            | `" ... "` or `' ... '`                                                                       |
| `Number`            | Integer, float or exponent, optionally negative, or `0x`, `0b` or `0o` prefixed              |
| `Boolean`           | `true` or `false`                                                                            |
| `Null`              | `null`                                                                                       |
| `Reference`         | `@` followed by an `Id`                                                                      |
| `EnvPlaceholder`    | `%env(` `Id` [ `,` `String` ] `)%`, on one line                                              |
| `SecretPlaceholder` | `%secret(` `Id` `)%`                                                                         |
| `FilePlaceholder`   | `%file(`, `%json(` or `%yaml(`, then `String` `)%`, on one line                              |
| `Expression`        | `{{ ... }}` or `(engine){{ ... }}`, which may span lines                                     |

A name that starts with a capital letter is a block, and one that starts with a
lower-case letter or `_` an attribute. A line indented by an odd number of
spaces, with a tab, or more than one level deeper than its entries is an error,
and so is a `{` or `}` outside an expression. Blank lines and lines that hold
only a comment don't count. Inside an expression, a string, a block comment and
a list in brackets, indentation and newlines are not significant.

Line comments (`// ...`) and block comments (`/* ... */`) may appear between any
tokens. Commas are used only in lists in brackets, where they alone separate
items. A comma must always be followed by another item, so trailing commas are
not valid. `true`, `false` and `null` are reserved and cannot be used as names,
ids or keys.

A key in an object, and the name of a property, can be quoted to hold any other
text, such as `"$ref"`, `"application/json"` or `"null"`. `Content-Type` needs
no quotes. A quoted key cannot contain an expression; write `\{{` for a literal
`{{`. The key `"$__value__"` is reserved by Tessere.

## Syntax

A complete service, [examples/hello/index.tess](../../../examples/hello/index.tess):

```text
// The smallest service that does something: an HTTP route whose handler
// runs a workflow and turns its result into a response.
//
// Run it with:   tessere run --script examples/hello/index.tess
// Then call it:  curl -X POST localhost:8080/hello -H 'content-type: application/json' -d '{"name":"Ada"}'
Project
  title = "Hello"

  // Every expression can read these as config.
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

        // Handlers run in order, until one of them answers. This one calls
        // the workflow, with parameters mapped from the request.
        Handlers
          Handler
            Workflow(@greet)
              params
                name = {{ request.body?.name }}

            // Turns the workflow's result, `workflow`, into the response.
            Responders
              Responder(greeting)
                body
                  message = {{ workflow.message }}

  Workflow(greet)
    // Params and Result are schemas: each property is its name and its type,
    // and must be given unless its name ends in ?.
    Params
      name: string

    Result
      message: string

    // The result is the value of the last step.
    Steps
      DataStep(message)
        resolver = {{
          return {
            message: `${config.greeting}, ${params.name}!`
          }
        }}
```

[examples/extended/index.tess](../../../examples/extended/index.tess) shows every part of the syntax, with comments on each: the execution flow of a request, reusable handlers and the aliases routes run them with, the calls of workflows, responders that replace the listener's own responses, workflows with schemas of their parameters and results, rules and named schemas, and the app log's layout.

## License

[Apache-2.0](LICENSE)
