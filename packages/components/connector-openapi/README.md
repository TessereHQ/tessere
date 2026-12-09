# @tessere/connector-openapi

Calls the operations an OpenAPI document describes, checking each request against the document before it is sent.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its type in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/openapi-connector.md). Its settings, request, errors and events are in the [Reference](../../../docs/reference.md#openapiconnector).

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/connector-openapi
```

Requires Node.js 24 or later.

## Usage

An `OpenApiConnector` reads the OpenAPI 3.0 or 3.1 document of the API it calls, a file of the project. A `ConnectorStep` names an operation, by its `operationId` or by its method and path, and gives its parameters and body:

```text
OpenApiConnector(warehouse)
  Config
    spec = %yaml("warehouse.yaml")%
    baseUrl = {{ config.warehouse_url }}
    headers
      Authorization = "Bearer {{ config.warehouse_token }}"

ConnectorStep(stock)
  connector = @warehouse
  options
    operationId = "getStock"
    params
      item = {{ params.item }}

ConnectorStep(reserve)
  connector = @warehouse
  options
    method = "POST"
    path = "/stock/{item}/reservations"
    params
      item = {{ params.item }}
    body
      quantity = {{ params.quantity }}
```

A request that doesn't match the document isn't sent: the step fails with the code `OPENAPI_INVALID_REQUEST`, and a message that names each problem. An operation is checked when a step first calls it, so a misspelt `operationId` is found when its step runs, not by `tessere validate`.

## License

[Apache-2.0](LICENSE)
