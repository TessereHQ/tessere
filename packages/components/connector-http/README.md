# @tessere/connector-http

Calls HTTP APIs on behalf of a workflow.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/connector-http
```

Requires Node.js 24 or later.

## Usage

Declare an `HttpConnector` once, directly in `Service`, and call it from any number of steps with a `ConnectorStep`:

```text
Config
  warehouse_token = %env(WAREHOUSE_TOKEN)%

HttpConnector(warehouse_api)
  description = "The warehouse API"

  Config
    baseUrl = {{ config.warehouse_url }}
    headers
      Authorization = "Bearer {{ config.warehouse_token }}"
    retryCount = 2
    retryDelay = 500
```

```text
ConnectorStep(stock)
  connector = @warehouse_api
  options
    method = "GET"
    path = "/stock/{{ params.item }}"
```

The step stores the response under its id, so the steps after it read it as `state.stock`.

### Config

| Attribute    | Default  | Meaning                                                        |
| ------------ | -------- | -------------------------------------------------------------- |
| `baseUrl`    | required | The address that every call's path is added to                 |
| `headers`    | none     | Headers sent with every call, such as `Authorization`          |
| `timeout`    | `30000`  | How many milliseconds a call may take before it fails          |
| `retryCount` | `0`      | How many times a call that fails is tried again                |
| `retryDelay` | `0`      | How many milliseconds to wait before each retry, such as `500` |

Each value can be an expression evaluated when the service starts, so that it can come from the service's config, as in `baseUrl = {{ config.warehouse_url }}`.

### The request

A `ConnectorStep`'s `options` say what to call:

| Field     | Meaning                                                                         |
| --------- | ------------------------------------------------------------------------------- |
| `method`  | `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS` or `TRACE`. Required |
| `path`    | Added to `baseUrl`. Required                                                    |
| `query`   | Query parameters, as an object, such as one with `page = "2"` below it          |
| `headers` | Headers for this call. They replace the connector's headers of the same name    |
| `body`    | The body                                                                        |

How the body is sent depends on its content type, from the step's `headers` or else the connector's:

| Content type                          | The body is sent as                                                                       |
| ------------------------------------- | ----------------------------------------------------------------------------------------- |
| None                                  | A string as text. Anything else as JSON, with the header `content-type: application/json` |
| `application/json`, or a `+json` type | JSON                                                                                      |
| `application/x-www-form-urlencoded`   | A form, from an object                                                                    |
| Anything else                         | As it is. The body must then be text, such as XML built with a template                   |

### The response

| `state.<step id>.` | What it holds                                  |
| ------------------ | ---------------------------------------------- |
| `status`           | The status code, such as `200`                 |
| `statusText`       | The status text, such as `"OK"`                |
| `headers`          | The response's headers, with lower-case names  |
| `data`             | The body: parsed if it is JSON, otherwise text |

A response with an error status, such as 404 or 500, doesn't fail the step, so check `status` where it matters:

```text
HaltStep(unknown_item)
  condition = {{ state.stock.status === 404 }}
  resolver = {{ ({ accepted: false, message: "No such item" }) }}
```

### When a call fails

A call fails when it can't be completed: the host doesn't answer, the connection drops, or the call takes longer than `timeout`.

- If `retryCount` is above 0, and the method is safe to repeat, the call is tried again after `retryDelay` milliseconds, up to `retryCount` times. The methods that are safe to repeat are `GET`, `HEAD`, `OPTIONS`, `TRACE`, `PUT` and `DELETE`. `POST` and `PATCH` are never tried again, since repeating them could, for example, place an order twice.
- If the call still fails, the step fails, and so does its workflow.

A request that can't be sent at all, such as an object as the body of a call whose content type is `text/plain`, fails at once, without being tried again.

### Logs

Each call is reported in the app log. The URL is given without its query string, which can hold secrets:

| Event            | Level   | When                             |
| ---------------- | ------- | -------------------------------- |
| `call.completed` | `debug` | The other system answered        |
| `call.retried`   | `info`  | A call failed and is tried again |
| `call.failed`    | `warn`  | A call failed for good           |

To see every call a step makes, set `logLevel = "debug"` on the step. The [Reference](../../../docs/reference.md#httpconnector) has every detail.

## License

[Apache-2.0](LICENSE)
