# @tessere/listener-graphql

Serves a GraphQL schema over HTTP, and resolves its fields with workflows and agents.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its type in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/graphql.md). Its settings, events and statuses are in its [SPEC](SPEC.md).

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/listener-graphql
```

Requires Node.js 24 or later.

## Usage

A `GraphqlListener` serves the schema of a file of the project, and resolves its fields as GraphQL's servers do, with a resolver for each field, named by it: in `Queries`, those of the query type, in `Mutations`, those of the mutation type, and in `Resolvers`, those of the other object types, by type. A resolver calls a workflow or an agent, or nothing:

```text
GraphqlListener(api)
  Config
    port = 4000
    schema = %file("schema.graphql")%
    graphiql = {{ config.env === "dev" }}

  Queries
    Query(order)
      Workflow(@get-order)
        params
          orderId = {{ args.id }}

      Errors
        Error(missing)
          condition = {{ workflow.order === null }}
          message = "No such order"
          code = "NOT_FOUND"

      value = {{ workflow.order }}

  Mutations
    Mutation(placeOrder)
      Workflow(@place-order)
        params
          items = {{ args.input.items }}

  Resolvers
    Type(Order)
      Field(total)
        value = {{ parent.totalCents / 100 }}

      Field(customer)
        Workflow(@get-customer)
          params
            customerId = {{ parent.customerId }}
```

A resolver runs only for the fields a request reads: `{ order(id: "o-17") { status } }` runs `get-order`, and `{ order(id: "o-17") { customer { name } } }` runs `get-customer` too, with the order as `parent`. A field's value is its resolver's `value`, or, without one, the result of its workflow, as `placeOrder`'s and `customer`'s are; `total` is worked out from its order, without a workflow. A field without a resolver, such as `Order.status`, reads the property of its name of the object its parent gave. An error answers the field with its `message`, whose `code` clients tell apart; a workflow that fails, or a value that doesn't fit the schema, answers `Internal error`, and the event `field.failed` says why. A resolver's `Handlers`, such as a check of a request's token, run before its workflow, and can answer with an error, so that it doesn't run.

With `graphiql`, a browser that opens the listener's path, as `http://localhost:4000/graphql`, gets [GraphiQL](https://github.com/graphql/graphiql), in which to read the schema and try queries and mutations. It is for development: it turns introspection on, which shows the schema to whoever can reach the port, and its page loads GraphiQL from esm.sh. Otherwise introspection is off unless `introspection = true`. A request may nest fields only `maxDepth` deep, 10 by default.

## License

[Apache-2.0](LICENSE)
