---
description: >-
  Read it before you call another system's API from its OpenAPI document: naming an operation, how parameters and the
  body are written and checked, what the document refuses before anything is sent, the responses that nothing checks,
  credentials, what isn't supported, and what a mock doesn't show.
---

# Calling an API from its OpenAPI document

`tessere export components --type OpenApiConnector` lists its settings, what a step's `options` take, and what the step stores. It calls as an HTTP connector does, with the same timeout and retries, and stores the same `status`, `headers` and `data`. What the document adds is a check of each request before it is sent.

```tess
OpenApiConnector(carrier)
  Config
    // Read when the service starts. Neither validate nor a mock reads it.
    spec = %yaml("carrier.yaml")%
    // With the /v2 of the document's server, which isn't read.
    baseUrl = {{ config.carrier_url }}
    timeout = 10_000
    // The document's security isn't applied: send the token yourself.
    headers
      authorization = "Bearer {{ config.carrier_token }}"
```

- **The document is a file of the project,** OpenAPI 3.0 or 3.1. Swagger 2.0, a document that isn't valid, and one with a `$ref` to another file, which `redocly bundle` folds in, stop the start.
- **An API key in the query or a cookie** goes in the step's `query` or `cookies`, by the name that the document's scheme gives it.

## A call

```tess
ConnectorStep(booking)
  connector = @carrier
  options
    // Looked up when the step runs.
    operationId = "bookShipment"
    // A parameter of the document, so checked: a UUID.
    headers
      idempotency-key = {{ params.order }}
    // Checked against the document, then sent as JSON.
    body
      reference = {{ params.order }}
      // Left out when it is undefined, and the carrier's default applies.
      service = {{ params.service }}
      recipient = {{ params.recipient }}
      parcels = {{ params.parcels }}

// The carrier's refusal is a response: the step didn't fail.
HaltStep(refused)
  condition = {{ state.booking.status === 422 }}
  resolver
    outcome = "refused"
    reason = {{ state.booking.data.detail }}
// ...
// Nothing checks a response against the document.
AssertStep(tracked)
  condition = {{ typeof state.booking.data.trackingNumber === "string" }}
  message = "A booked shipment has a trackingNumber"
```

- **Name the operation** by its `operationId`, or by `method` and `path` as the document writes them, with the names of its parameters: `path = "/shipments/{shipmentId}"`. Neither can be an expression. One that the document doesn't have fails the step when it runs, with `OPENAPI_UNKNOWN_OPERATION`: neither `validate`, the start nor a test with a mock sees it. Its message lists the operationIds for an `operationId`, and not for a `method` and `path`.
- **Each place has its key:** `params` holds only the path's parameters, and `query`, `headers`, `cookies` and `body` the others. A name that the operation doesn't declare in `params`, `query` or `cookies` is refused. A header that it doesn't declare is sent as it is.
- **Parameters are written as the document says,** lists and objects by their `style` and `explode`, and a path parameter as one segment: `a/b` is sent as `a%2Fb`, and `..` is refused.
- **They are checked as a server reads them,** so `"2"` is an integer there. A body is checked as JSON, where `"2"` isn't one, also a form before it is written. `undefined` is left out everywhere. `null` is sent as an empty text for a single value whose schema allows null, as a parameter, as an item or a property of one, or as a property of a form, and is refused otherwise, even for a string, a list or an object. It is sent as `null` for a property of a JSON body, while `body = {{ null }}` is no body.
- **The document's defaults aren't added:** a request is sent as the script writes it.
- **A body is sent as the operation's JSON,** else as the form or the text that it documents, unless the step's `content-type` header names another. A form writes each property as a query parameter, as the document's `encoding` says, by default `tags=a&tags=b` for a list and the object's own keys for an object, or as JSON where its `contentType` is JSON. A list or an object inside a property, which only JSON carries, is refused with `OPENAPI_INVALID_REQUEST`, as are a value that its style can't carry and a key that two properties write, such as `name` and an object with a `name` of its own. `multipart/form-data` and files can't be sent: the step fails with `OPENAPI_UNSUPPORTED_OPERATION` when the operation documents nothing else, and with `OPENAPI_INVALID_REQUEST` when the `content-type` header names it.

## What fails the step, and what doesn't

| When                                                  | The step                                                                                                 |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| The document refuses the request                      | Fails with `OPENAPI_INVALID_REQUEST`, whose message names each problem. Nothing is sent, nor tried again |
| The system answers, with any status, as the 422 above | Stores the response, which isn't checked against the document                                            |
| The system doesn't answer, after the retries          | Fails with `OPENAPI_CALL_FAILED`                                                                         |

- **A request that the document refuses is the script's mistake.** The workflow fails, and a client of an HTTP API gets a 500. The log has `call.rejected`, with each problem, such as `parcels[0].weightGrams must be at most 30000`. So check what comes from outside against the document's limits where it comes in, such as in the validator of a route, so that the client gets a 400 that it can act on.
- **Nothing checks a response,** neither its status nor its body. A property that the system renames is `undefined` without a word, and so is the result that the workflow gives of it: check what you read, as `AssertStep(tracked)` does, or give the `Result` required properties.
- When the system's document changes, put its new version in the file, and run the service against the system or a stand-in: a renamed operation or a new required parameter fails each step that calls it, and not the start.

## In tests

```tess
Connector(@carrier)
  Call
    times = 1
    // What the step's options write: the operation, and no
    // authorization, which is the connector's own.
    request
      operationId = "bookShipment"
      headers
        idempotency-key = "0b9f3c1e-5d2a-4f6b-9c8e-7a1d2e3f4a5b"
      body
        reference = "0b9f3c1e-5d2a-4f6b-9c8e-7a1d2e3f4a5b"
        parcels
          - weightGrams = 800
    response
      status = 201
      data
        id = "S-1"
        trackingNumber = "3SABC0001"
        label = "https://labels.carrier.example.com/S-1.pdf"
```

- **A mock replaces the connector, document and all.** No test reads `spec`: a request that the document refuses, a misspelt `operationId`, and even a document of Swagger 2.0 pass. Run the service against the system or a stand-in once for each operation that the script calls, or say that you didn't.
- The `request` has the path's parameters in `params`, not in an address, and the `response` any status, also one that the document doesn't list.
- Mock what fails the step as an `error`, with its code:

```tess
Call
  error
    message = "The request for bookShipment doesn't match the document, and wasn't sent"
    code = "OPENAPI_INVALID_REQUEST"
```
