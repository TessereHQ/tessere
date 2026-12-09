# @tessere/connector-graphql

Sends queries and mutations to GraphQL APIs, checking them against the API's schema before they are sent.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its type in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/graphql.md). Its settings, request, response, errors and events are in its [SPEC](SPEC.md).

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/connector-graphql
```

Requires Node.js 24 or later.

## Usage

A `GraphqlConnector` calls one API, at its `endpoint`. Its `Queries` are the documents that steps send by their ids, and its `schema`, the API's, a file of the project, checks them when the service starts:

```text
GraphqlConnector(catalog)
  Config
    endpoint = {{ config.catalog_url }}
    schema = %file("catalog.graphql")%
    headers
      Authorization = "Bearer {{ config.catalog_token }}"

  Queries
    Query(product)
      document = %file("graphql/product.graphql")%
```

A `ConnectorStep`'s `options` name one of the connector's queries, or give a document of the step's own, and give the values of its variables by name:

```text
ConnectorStep(product)
  connector = @catalog
  options
    query = @product
    variables
      sku = {{ params.sku }}

ConnectorStep(reserve)
  connector = @catalog
  options
    document = "mutation Reserve($sku: String!, $quantity: Int!) { reserve(sku: $sku, quantity: $quantity) }"
    variables
      sku = {{ params.sku }}
      quantity = {{ params.quantity }}
```

The step stores the response, whatever it holds: `status`, `headers`, `data`, `errors` and `extensions`. A response with errors is GraphQL's answer, not a failure, so the steps after it read `state.product.errors` to decide what to do. The step fails only for a request that can't be sent, such as variables that don't fit the schema (`GRAPHQL_INVALID_REQUEST`), a call that got no response (`GRAPHQL_CALL_FAILED`), and a response that isn't GraphQL's, such as a proxy's error page (`GRAPHQL_INVALID_RESPONSE`).

A document is never an expression, so that data can't change what a call asks for: only the values of its variables and headers are. A query that fails, such as one that times out, is tried again `retryCount` times; a mutation never is, since it may have run.

## License

[Apache-2.0](LICENSE)
