# @tessere/workflow

Workflow component for Tessere.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. Applications usually get it through `@tessere/framework`.

It provides `Workflow`, which runs its steps in order and returns a result, and the steps `DataStep`, `HaltStep`, `ConnectorStep` and `LogStep`. In a script:

```hcl
Workflow(greet) {
  // The parameters and the result, in JSON Schema.
  Params {
    schema = {
      type = "object"
      properties = {
        name = { type = "string" }
      }
      required = ["name"]
    }
  }

  Result {
    schema = {
      type = "object"
      properties = {
        message = { type = "string" }
      }
    }
    // Builds the result from params and state, the values of the steps by id.
    resolver = {{ ({ message: `${state.greeting}, ${params.name}!` }) }}
  }

  Steps [
    DataStep(greeting) {
      source = {{ config.greeting }}
    }
  ]
}
```

The workflow checks its parameters against `Params` before any step runs, applying their defaults, and its result against `Result` when it ends. Without a `resolver`, the result is the value of the last step; a `HaltStep` that ends the workflow gives the result itself. A workflow without steps goes straight to its resolver. Its expressions read `config`, `params` and `state` only: whatever a workflow needs from a request reaches it through its parameters.

## Installation

```bash
npm install @tessere/workflow
```

Requires Node.js 24 or later.

## License

[GPL-3.0-only](LICENSE)
