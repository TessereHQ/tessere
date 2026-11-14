# @tessere/dsl

The Tessere DSL. It reads a Tessere script, checks it against the components your distribution offers, and turns it into a service model that the runtime starts.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/runtime`, which runs your scripts with the `tessere` command.

## Installation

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

You get a list of `diagnostics` every time, and a `model` only if none of them is an error. Warnings don't stop a model from being built. Syntax errors and files that can't be read are reported as diagnostics too.

In the model, each component is a node with its `type`, `kind`, `id`, `attributes` and `children`, with defaults from the manifests already applied. Environment variables, secrets, expressions and templates stay as they are, marked with a `$__value__` property, because they are only known when the service runs. A reference such as `@my-workflow` holds the node it points to.

## Parser API

```ts
import { Parser } from '@tessere/dsl';

const nodes = new Parser('Project { title = "Example" }').parse();
```

The parser returns an array of AST nodes, of kind `Instance`, `Collection` or
`Import`. Attribute values are:

| Syntax                        | AST value                                                     |
| ----------------------------- | ------------------------------------------------------------- |
| String, number, boolean, null | `string`, keeping any quotes, so `null` differs from `"null"` |
| `[ ... ]`                     | `ListValue`                                                   |
| `{ key = value }`             | `ObjectValue`                                                 |
| `{{ ... }}`                   | `Expression`, with its text left unparsed                     |
| `"Bearer {{ ... }}"`          | `Template`: its text and `Expression` parts, in order         |
| `%env(NAME)%`                 | `EnvPlaceholder`                                              |
| `%env(NAME, "default")%`      | `EnvPlaceholder` with a default for a variable that isn't set |
| `%secret(NAME)%`              | `SecretPlaceholder`                                           |
| `@id`                         | `IdReference`                                                 |

The parser works on one source string. It records imports as `Import` nodes and
does not read files, and it records `@id` references without checking that the
id exists. Write `\{{` in a string for a literal `{{`.

To check expressions as they are parsed, pass the expression engines to `Parser`
or `ParserLoader` as a second argument. An invalid expression, or a selector that
names no engine, is then reported like any other syntax error. Without engines,
the text of an expression is not checked. See
[`@tessere/expression-javascript`](../expression-javascript) and
[`@tessere/expression-mustache`](../expression-mustache).

To load a script and its imports, use `ParserLoader`. You give it a function that
reads a file, and it returns one AST in which each `Import` node is replaced by
the blocks of the imported file:

```ts
import { readFile } from 'node:fs/promises';
import { ParserLoader } from '@tessere/dsl';

const loader = new ParserLoader((path) => readFile(path, 'utf8'));
const nodes = await loader.load('./index.tess');
```

Import paths are relative to the importing file. Any problem loading a script is
reported as a `ParserLoaderException`, including syntax errors. Its `file` names
the file concerned, `importChain` lists the files that led to it, nearest first,
and its message includes both.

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

const [root] = await new ParserLoader(read, engines).load('index.tess');
const diagnostics = new Validator(manifests, engines, 'Project').validate(root);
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
- An expression, placeholder or reference where the manifest does not permit one.
- Keys of an object that do not match the collection it is tied to, such as a
  handler's `params` and its workflow's `Params`.
- An `@id` that is not defined directly in a collection of the root block, or
  is not of the kind the manifest expects, and ids repeated there.
- A name in an expression that is not in scope at that position. `config` is
  always in scope, and the rest comes from `x-tessere.scope` in the manifests.
- An id repeated in one collection, or expression results that differ between
  runs where an expression runs more than once.
- A `config` key that is never defined, or in `Config`, that is read above where
  it is defined.
- Problems the expression engines report, including warnings.

## Grammar

```ebnf
script     = block ;                  (* the main file *)
imported   = block { NL block } ;     (* an imported file *)
block      = Name [ "(" Id ")" ] body ;
body       = "{" [ entry { NL entry } ] "}" ;
entry      = attribute | block | collection ;
attribute  = Name "=" value ;
collection = Name "[" [ member { NL member } ] "]" ;
member     = block | import ;
import     = "import" String ;

value      = String | Number | Boolean | Null | list | object | Reference
           | EnvPlaceholder | SecretPlaceholder | Expression ;
list       = "[" [ value { "," value } ] "]" ;
object     = "{" [ pair { NL pair } ] "}" ;
pair       = ( Key | String ) "=" value ;
```

| Terminal            | Form                                                                            |
| ------------------- | ------------------------------------------------------------------------------- |
| `NL`                | One or more newlines                                                            |
| `Name`              | A letter or `_`, then letters, digits or `_`                                    |
| `Id`, `Key`         | A `Name` that may also contain `-` after the first character                    |
| `String`            | `" ... "` or `' ... '`                                                          |
| `Number`            | Integer, float or exponent, optionally negative, or `0x`, `0b` or `0o` prefixed |
| `Boolean`           | `true` or `false`                                                               |
| `Null`              | `null`                                                                          |
| `Reference`         | `@` followed by an `Id`                                                         |
| `EnvPlaceholder`    | `%env(` `Id` [ `,` `String` ] `)%`, on one line                                 |
| `SecretPlaceholder` | `%secret(` `Id` `)%`                                                            |
| `Expression`        | `{{ ... }}` or `(engine){{ ... }}`, which may span lines                        |

Line comments (`// ...`) and block comments (`/* ... */`) may appear between any
tokens. Newlines may also follow `=` or an opening `{` or `[`, and precede a
closing `}` or `]`. Commas are used only in lists, where they alone separate
items and newlines are just whitespace. A comma must always be followed by
another item, so trailing commas are not valid. `true`, `false` and `null` are
reserved and cannot be used as names, ids or keys.

A key in an object can be quoted to hold any other text, such as `"$ref"`,
`"application/json"` or `"null"`. `Content-Type` needs no quotes. A quoted key
cannot contain an expression; write `\{{` for a literal `{{`. The key
`"$__value__"` is reserved by Tessere.

## Syntax

```hcl
// The root block. Its type, Project, is the root type named in the distribution's
// service definition (services.yaml). What it may contain is declared in the
// Project manifest (packages/components/project/manifest.yaml).
Project {
  // Project attributes. String literals are always quoted, with single or double
  // quotes, as in JavaScript.
  title = "Title of this project"
  description = "A brief description of the project."
  version = "1.0.0"
  authors = [
    {
      name = "Your Name"
      email = "yourname@example.com"
    },
    {
      name = "Your Name"
      email = "yourname@example.com"
    }
  ]
  license = "MIT"

  // Project global config, a component of kind "config" provided by
  // @tessere/config (packages/components/config/manifest.yaml). Only here are
  // placeholders such as %env(...)% and %secret(...)% allowed, because only the
  // Config manifest permits them. If a component, such as a listener, requires
  // an environment variable, it reads it through the global config. The keys
  // are the project's own: the Config manifest lets it hold any keys.
  Config {
    env = %env(MODE, "DEV")%
    key_a = %secret(SECRET)%
    key_b = "a literal string value"
    key_c = {{ config.key_a == 'FOO' ? 'FOO' : 'BAR' }}
    log_level = %env(APP_LOG_LEVEL)%
    // Read by the distribution's log layouts (services.yaml).
    service_name = "my-service"
    splunk_token = %secret(SPLUNK_TOKEN)%
  }

  // This is where an end-user can configure the application logger: from which
  // level it is written, how each record is written, and where to. Without this
  // block, the app log goes with the system log, in the layout the
  // distribution gives it (services.yaml).
  Logger {
    level = {{ config.log_level }}

    // How each app record is written, replacing the distribution's layout. The
    // values are evaluated for each record that is written, and can read `log`,
    // the log record Tessere builds; `session` and `request`, of the request it
    // belongs to; `workflow`, of the workflow and step it belongs to; and
    // `config`. Outside a request or a workflow, `session`, `request` and
    // `workflow` are undefined, and a field whose value is undefined is left
    // out.
    layout = {
      "@timestamp" = {{ log.timestamp }}
      severity = {{ log.level.toLowerCase() }}
      message = {{ log.message }}
      environment = {{ config.env }}
      event = {{ log.event.name }}
      component = {{ log.component }}
      session = {{ session?.id }}
      workflow = {{ workflow?.id }}
      step = {{ workflow?.stepId }}
      request_id = {{ request?.headers["x-request-id"] }}
      data = {{ log.event.data }}
    }

    // Sinks accepts any type of kind "sink" in the distribution, so sinks can be
    // contributed as 3rd party components. This is different than Routes in an
    // HttpListener, which accepts only the HttpListener's own Route. Nothing
    // refers to a sink, so sinks have no id.
    Sinks [
      ConsoleSink {
        enabled = {{ config.env !== 'PROD' }}
      }

      SplunkSink {
        enabled = {{ config.env == 'PROD' }}
        Config {
          baseUrl = "https://location.of.my.splunk.hec:8181"
          token = {{ config.splunk_token }}
        }
      }
    ]
  }

  // Globally defined list of connectors. Connectors accepts any type of kind
  // "connector" in the distribution.
  Connectors [
    /*
    HttpConnector resolves to the type declared in the manifest of the
    connector-http component (packages/components/connector-http/manifest.yaml).
    The value between the parentheses is always the instance's id. The manifest
    declares everything else: that the id is required, that description is
    optional, and that Config is a required data child whose schema requires
    baseUrl. Whether an
    attribute is required is never marked in the script.

    The manifest also declares how the instance is constructed: its id,
    description and Config are passed to the HttpConnector constructor in that
    order (construct.args).
    */
    HttpConnector(my-http-api-connector) {
      description = "A connector for HTTP APIs"

      Config {
        baseUrl = "https://api.example.com"
        timeout = 30_000
        headers = {
          // Evaluated once, when the connector is instantiated: the manifest
          // marks these values as "instantiation" expressions.
          x-custom = {{ config.key_b }}
          Authorization = "Bearer {{ config.key_a }}"
        }
      }
    }
  ]

  // Everything that applies to connectors also applies to listeners.
  Listeners [
    HttpListener(my-http-listener) {
      description = "A listener for HTTP requests"

      Config {
        port = 8080
      }

      Routes [
        // Route is a nested type of HttpListener, so it resolves to
        // HttpListener/Route, not to the Route of OpenApiListener.
        Route(my-http-route) {
          method = "POST"
          path = "/api/v1/resource"

          Validators [
            // JsonSchemaValidator is not a nested type of Route or
            // HttpListener, so it resolves to the top-level type from the
            // validator-jsonschema component.
            JsonSchemaValidator(my-json-validator) {
              schema = {
                type = "object"
                properties = {
                  firstname = { type = "string" }
                  lastname = { type = "string" }
                  email = {
                    type = "string"
                    format = "email"
                  }
                }
                required = ["firstname", "lastname", "email"]
              }
            }
          ]

          // The Handler manifest requires workflow, a reference to a workflow.
          // The keys of params are checked against that workflow's Params.
          // Route declares that "request" is in scope inside its Handler.
          Handler {
            workflow = @my-workflow
            params = {
              firstname = {{ request.body.firstname }}
              lastname = {{ request.body.lastname }}
              email = {{ request.body.email }}
            }
          }

          // Route declares that "result", the workflow result, is in scope
          // inside its Responders. The first responder whose condition holds
          // replies; a responder without a condition always matches.
          Responders [
            HttpResponder(my-http-responder) {
              condition = {{ result.status == 'success' }}
              statusCode = 200
              body = {
                message = {{ result.message }}
              }
            }

            // An import is replaced by the blocks in the imported file, at
            // this position, and they are validated as if written here. Each
            // import inserts its own copy, so routes can share a responder.
            import "./server-error.responder.tess"
          ]
        }
      ]
    }

    // An example of a different type of listener.
    GrpcListener(my-grpc-listener) {
      description = "A listener for gRPC requests"

      Config {
        port = 50051
        service_name = "my_service"
      }
    }

    // An example of a different type of listener. Its Route is the nested
    // type OpenApiListener/Route, which selects an operation by its id instead
    // of a method and path.
    OpenApiListener(my-openapi-listener) {
      description = "A listener for OpenAPI requests"

      Config {
        port = 8082
        openapi_spec = "/path/to/openapi.yaml"
      }

      Routes [
        Route(createResource) {
          Handler {
            workflow = @my-workflow
            params = {
              firstname = {{ request.body.firstname }}
              lastname = {{ request.body.lastname }}
              email = {{ request.body.email }}
            }
          }

          Responders [
            HttpResponder(my-http-responder) {
              condition = {{ result.status == 'success' }}
              statusCode = 200
              body = {
                message = {{ result.message }}
              }
            }

            import "./server-error.responder.tess"
          ]
        }
      ]
    }
  ]

  // The same rules that apply to connectors and listeners also apply to
  // workflows.
  Workflows [
    Workflow(my-workflow) {
      description = "A simple workflow"

      // Field is a nested type of Workflow.
      Params [
        Field(firstname) {
          type = "string"
          description = "A parameter for the workflow"
        }

        Field(lastname) {
          type = "string"
          description = "Another parameter for the workflow"
        }

        Field(email) {
          type = "email"
          description = "An email parameter for the workflow"
        }
      ]

      Result [
        Field(status) {
          type = "string"
          description = "The status of the workflow"
        }

        Field(message) {
          type = "string"
          description = "A message from the workflow"
        }
      ]

      // Steps accepts any type of kind "step". Step ids use "_" rather than
      // "-" because expressions refer to them (OQ-2).
      Steps [
        ConnectorStep(resource_data) {
          // While this step runs, the app log is written from debug up,
          // whatever the Logger's level: the step's start and end, with what
          // it produced, and the connector's call.
          logLevel = "debug"
          connector = @my-http-api-connector
          options = {
            method = "GET"
            path = "/test"
          }
        }

        // Writes one app record on purpose, with a level, a message and data of
        // the author's choosing, if its condition holds. It produces no value,
        // so it leaves the state and the workflow's result as they were.
        LogStep(fetch_failed) {
          condition = {{ state.resource_data.status !== 200 }}
          level = "warn"
          message = "The resource could not be fetched"
          data = {
            status = {{ state.resource_data.status }}
          }
        }

        HaltStep(check) {
          condition = {{ state.resource_data.status !== 200 }}
          handler = {{
            return {
              status: 'error',
              message: 'Failed to fetch resource data'
            }
          }}
        }

        DataStep(new_data) {
          source = {{ state.resource_data.data.key }}
        }

        ConnectorStep(update_data) {
          connector = @my-http-api-connector
          options = {
            method = "POST"
            path = "/submit"
            body = {{ state.new_data }}
          }
        }
      ]
    }
  ]
}
```

## License

[GPL-3.0-only](LICENSE)
