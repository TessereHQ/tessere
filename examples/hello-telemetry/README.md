# Hello, Telemetry

The telemetry that the Standard Distribution gives out of the box, from logs to dashboards. A schedule calls the service's own HTTP API every 5 seconds, so each run is one trace across a client call and a server request. The service sends its logs, traces and metrics over OTLP/HTTP to one OpenTelemetry Collector, which sends the logs to [Grafana Loki](https://grafana.com/oss/loki/), the traces to [Jaeger](https://www.jaegertracing.io) and the metrics to [Prometheus](https://prometheus.io). [Grafana](https://grafana.com/oss/grafana/) shows all three, with links between a record and its trace, and a dashboard. The [User Guide](../../docs/user-guide.md#traces-and-metrics) explains logging and telemetry.

| Signal  | From Tessere                      | Backend    | Where to look                     |
| ------- | --------------------------------- | ---------- | --------------------------------- |
| Logs    | The app log's `OpenTelemetrySink` | Loki       | Grafana, Explore, with Loki       |
| Traces  | A span for each piece of work     | Jaeger     | <http://localhost:16686>, Grafana |
| Metrics | Durations and counts              | Prometheus | Grafana's dashboard, Prometheus   |

The folder holds:

- `index.tess`, the service;
- `index.test.tess`, its tests;
- `index.http`, requests to try by hand;
- `compose.yaml`, which starts the Collector, Loki, Jaeger, Prometheus and Grafana;
- `otel-collector.yaml`, the Collector's configuration, which routes each signal to its backend;
- `loki.yaml`, the configuration of a Loki of one process, which keeps the logs in memory;
- `prometheus.yml`, the configuration of Prometheus, which labels the metrics it takes over OTLP with the service's name and version (`compose.yaml` turns its OTLP receiver on);
- `grafana/datasources.yaml`, which gives Grafana its three data sources, linked;
- `grafana/dashboards.yaml` and `grafana/dashboards/hello-telemetry.json`, the **Hello, Telemetry** dashboard.

## Start the backends

From the repository's root, with Docker:

```bash
docker compose -f examples/hello-telemetry/compose.yaml up -d --wait
```

It returns once all of them are ready. Every port is bound to localhost only, since Grafana has no login. With `OTLP_PORT`, `GRAFANA_PORT`, `JAEGER_PORT`, `JAEGER_OTLP_PORT`, `PROMETHEUS_PORT` or `LOKI_PORT` set, that service listens on that port of the host instead of 4318, 3000, 16686, 14318, 9090 or 3100. With `OTLP_PORT` set, the service then needs `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:<port>` too, and the commands below assume the default ports.

### Versions

The images are pinned, so the stack runs the same each time:

| Image                                 | Version |
| ------------------------------------- | ------- |
| `otel/opentelemetry-collector` (core) | 0.167.0 |
| `grafana/loki`                        | 3.7.11  |
| `jaegertracing/jaeger`                | 2.20.0  |
| `prom/prometheus`                     | v3.17.0 |
| `grafana/grafana`                     | 13.3.3  |

Jaeger isn't newer on purpose. Jaeger 2.21 removed the HTTP API that Grafana's Jaeger data source calls (`/api/services` and `/api/traces`), and Grafana's plugin still searches through `/api/traces` ([grafana-jaeger-datasource issue 87](https://github.com/grafana/grafana-jaeger-datasource/issues/87)). So the example stays on 2.20. Grafana's plugins are bundled in its image, and `GF_PLUGINS_PREINSTALL_AUTO_UPDATE` is `false`, so they don't update themselves at start.

## Run the service

```bash
TESSERE_TELEMETRY=true OTEL_METRIC_EXPORT_INTERVAL=5000 tessere run --script examples/hello-telemetry/index.tess
```

The variables:

- `TESSERE_TELEMETRY=true` turns telemetry on, which is off until you do.
- `OTEL_METRIC_EXPORT_INTERVAL=5000` exports metrics every 5 seconds. By default it is every 60, which leaves the dashboard still for a minute.

The service sends to OpenTelemetry's default endpoint, `http://localhost:4318`, where the Collector listens, so no endpoint variable is needed. `OTEL_EXPORTER_OTLP_ENDPOINT` sends it elsewhere. The records also go to the terminal. Stop the service with Ctrl+C: it sends what it still holds before it exits.

## What each minute brings

A minute has 12 runs:

- 10 are answered with 200: orders 1 and 2, in turn.
- The run at :45 asks for order 99, which doesn't exist: a 404.
- The run at :55 asks for order 3, which waits for stock, so its workflow asks the warehouse. Nothing listens there, so the call is refused: a 500.

In the traces, the 404 fails the client span of the call, `HttpConnector(@shop)`, but not the server span, `HttpListener(api)`, nor `Route(order)`, since a 4xx is the client's fault.

The 500 is an error of the script's own blocks. It is recorded on the span of the block where it occurred, `HttpConnector(@warehouse)`, and fails the spans it passes through, up to the component that handles it: `ConnectorStep(stock)`, `Workflow(@order)` and `Handler`. The listener answers with 500, which fails `Route(order)` and `HttpListener(api)`. The run's call to the API gets the 500 too, so `HttpConnector(@shop)` fails. The run's steps, `Workflow(@customer)` and `ScheduleListener(jobs)` don't fail: a status is an answer, not an error.

In the logs, the 500 writes `call.failed` and `step.failed` at WARN, and `workflow.failed` and `request.failed` at ERROR. The run also writes a record at WARN for each answer of 400 and above.

In the metrics, the failed workflow run has `tessere_outcome="failed"`, and the failed calls have an `error_type`.

## A tour

A walk from a graph to the logs, to a trace, and back. Run the backends and the service first, and let the service run for at least two minutes: a rate needs two of a series' samples, so the first 404 and 500 don't show on the dashboard yet.

1. **The dashboard.** Open Grafana at <http://localhost:3000> (no login). In the menu, open **Dashboards**, then **Hello, Telemetry**. In **Requests by route and status**, the `/orders/{id} 404` and `/orders/{id} 500` lines show about one a minute each. **Workflow runs by outcome** shows `order failed`. **Outbound HTTP calls by connector and outcome** shows `warehouse TypeError`: the refused call, which has no status code, so the panel shows its error type.
2. **The errors in the logs.** In the menu, open **Explore** and choose the data source **Loki**. Switch the query editor to **Code**, enter the query below and choose **Run query**.

   ```
   {service_name="Hello, Telemetry"} | severity_text="ERROR"
   ```

   Each 500 has a `workflow.failed` and a `request.failed` record. Click a record to open its details: its fields include `trace_id` and `tessere_session_requestId`.

3. **From a record to its trace.** In the record's details, **View trace** opens its trace in a panel on the right. The spans that failed are marked. Open the server span `HttpListener(api)` to see `http.route` `/orders/{id}`, `http.response.status_code` 500 and `error.type`. Open the warehouse's client span, `HttpConnector(@warehouse)`: it failed with `error.type` `TypeError`, because nothing listens.
   Open `Route(order)` for the values its `Telemetry` names: `tessere.telemetry.order`, the order asked for, and `tessere.telemetry.outcome`, what the workflow found, which the 500 lacks.
4. **From a trace to its records.** In the trace panel, open a span. **Logs for this trace** shows the trace's records in Loki: the run's and the request's.
5. **Jaeger's own UI.** Open <http://localhost:16686>, choose the **Service** "Hello, Telemetry" and **Find Traces**. A trace of the 500 is marked as having errors. Open it for the same tree. A trace is titled by its root span, so each is `ScheduleListener(jobs)`: the route isn't in the title. Search by the tag `http.route=/orders/{id}` to find the requests of one route. To find one request, put `tessere.session.requestId=clock-…` in **Tags**, or `tessere.session.requestId=my-request` after the hand-made requests.
6. **Prometheus.** Open <http://localhost:9090> and run `sum by (http_response_status_code) (http_server_request_duration_seconds_count)` for the number of requests by status.

## Traces

Open Jaeger at <http://localhost:16686> and choose the service **Hello, Telemetry**. The same traces are in Grafana's **Explore**, with the **Jaeger** data source.

A span is named as the script writes its block, and nested as the script nests. The tree of a run:

```
ScheduleListener(jobs)
└─ Schedule(clock)
   └─ Workflow(@customer)
      ├─ DataStep(n)
      ├─ DataStep(id)
      ├─ ConnectorStep(ask)
      │  └─ HttpConnector(@shop)               (client)
      │     └─ HttpListener(api)               (server)
      │        └─ Route(order)
      │           └─ Handler
      │              ├─ Validator
      │              ├─ Workflow(@order)
      │              │  ├─ DataStep(order)
      │              │  ├─ HaltStep(unknown)      tessere.condition = false
      │              │  ├─ ConnectorStep(stock)   tessere.condition = false
      │              │  └─ DataStep(result)
      │              ├─ Responder(unknown)        tessere.condition = false
      │              └─ Responder(found)
      ├─ LogStep(answered)
      └─ LogStep(refused)                         tessere.condition = false
```

Notes on it:

- A block that only holds others, such as `Routes`, `Handlers` and `Steps`, has no span.
- A step or a responder whose condition was false has a span, with `tessere.condition` false. A responder after the one that answered was never tried, so it has none. `LogStep(refused)` has a condition, so it is there on every run, and holds a record only for an answer of 400 and above.
- The order that doesn't exist, 99, stops at `HaltStep(unknown)`, which ends the workflow: `ConnectorStep(stock)` and `DataStep(result)` have no spans, and `Responder(unknown)` answers 404, so `Responder(found)` has none.
- Order 3 runs `ConnectorStep(stock)`, whose child is `HttpConnector(@warehouse)`, the client span of the refused call. The run then ends in the 500.
- A `Validator` that the request fails has a `Responder` of its own as its child. Here the id is an integer, so the validator passes.
- `HttpListener(api)` and `HttpConnector(@shop)` are a server span and a client span, with their own kinds. The names don't hold the method or the path: they are in the attributes `http.request.method`, `http.route` and `url.path`.

"Hello, Telemetry" in front of every row is the service's name, `service.name`, which a trace view shows for each span. It isn't a span: `Service` has none.

The run and the request are two sessions in one trace. A listener's span is where a session starts, and every span of its run carries the session's `tessere.session.id` and its values. `ScheduleListener(jobs)` and `HttpListener(api)` each have their own `tessere.session.id`, which differ. The `tessere.session.requestId` is the same on both. To tell them apart in a trace view, look at `tessere.session.id`. The rows from `ScheduleListener(jobs)` down to `HttpConnector(@shop)` carry the schedule's session, and those below `HttpListener(api)` the API's.

The schedule listener's `Session` and the API's `Session` both set `requestId`, and every span of each run carries it as `tessere.session.requestId`, without the script naming it. The schedule listener's is `clock-` followed by the run's time, and the workflow sends it as the `x-request-id` header, so the server span has the same one.

### Jaeger's Monitor tab

Jaeger's **Monitor** tab groups the server spans of a service by span name, and names them by the listener now: there is one operation, `HttpListener(api)`, for all the routes, where it was one for each route. Choose **Internal** in the tab for `Route(order)` and the other blocks. For a rate by route, use the metrics instead: `http_server_request_duration_seconds_count` by `http_route`, as the dashboard does.

To get OpenTelemetry's names back for the server and client spans, such as `GET /orders/{id}`, the Collector can rename them. `otel-collector.yaml` has the `transform` processor that does it, commented out, with what to change. The original name is kept in the `original_span_name` attribute.

### Values on the spans

Two things put values on the spans, which hold none of a request by default.

**The script names them.** `Route(order)` of the API has a `Telemetry` block, and so have `Workflow(order)`, `ConnectorStep(stock)` and `ConnectorStep(ask)`:

- `Route(order)` gives `tessere.telemetry.order`, the id in the request's path, and `tessere.telemetry.outcome`, what the workflow found, `found` or `unknown`. It reads the request as the route's handlers read it, and `workflow`, what the workflow gave, once the request is answered. The 500 has no outcome: the workflow failed, and gave nothing. Had the workflow's `Result` marked a part of it `sensitive`, a value that reads that part would be `‹sensitive›`.
- `Workflow(order)` gives `tessere.telemetry.order`, the order's id, and `tessere.telemetry.stage`, its status. Order 99, which doesn't exist, has no stage.
- `ConnectorStep(stock)` gives `tessere.telemetry.item`, the item the warehouse is asked for. The step runs for order 3 only.
- `ConnectorStep(ask)` gives `tessere.telemetry.status`, the status of the answer. It reads `state.ask?.status`: a call that failed has no value, so there is no status for it.

Search for them as attributes, such as `tessere.telemetry.order=3` in Jaeger's **Tags**, which finds both the route's span and the workflow's. They are there whenever telemetry is on. A name that fails writes a `telemetry.failed` warning once, and counts `tessere.telemetry.failures`; none fails here.

**The operator captures them.** With capture on, the spans of the workflows hold what they were given and gave back, what each step produced, and the spans of the calls what they sent and got back:

```bash
TESSERE_TELEMETRY=true TESSERE_TELEMETRY_CAPTURE=all TESSERE_TELEMETRY_CAPTURE_WHEN=failed OTEL_METRIC_EXPORT_INTERVAL=5000 tessere run --script examples/hello-telemetry/index.tess
```

- `TESSERE_TELEMETRY_CAPTURE` names the kinds: `params`, `results`, `outputs`, `calls`, `requests`, `conditions` and `prompts`, and `all` for every kind the engine implements. This script has no agent or model, so `prompts` captures nothing here. A kind it doesn't know stops the service from starting.
- `TESSERE_TELEMETRY_CAPTURE_HEADERS`, which isn't set here, would name the headers that `calls` and `requests` capture, such as `content-type`. Without it, no header is captured.
- `TESSERE_TELEMETRY_CAPTURE_WHEN` is `failed`, which is the default, or `always`. With `failed`, only the spans that failed capture, and those that their protocol refused, such as a request answered with a 4xx.

In the trace of the 500, `Workflow(@order)` failed, so its span has `tessere.params`, which holds `{"id":3}`. `ConnectorStep(stock)` failed too, and its span has no `tessere.output`: a step that fails stores nothing. `DataStep(order)` succeeded, so under `failed` its span has no `tessere.output`: what it found of the order is there as `tessere.telemetry.stage`. The span of `ConnectorStep(stock)` also has `tessere.condition.reads`, what its condition read, under `conditions`: `{"state.order.status":"awaiting stock"}`, which says why the workflow asked the warehouse. `HttpConnector(@warehouse)` failed, so its span has `url.full`, the URL it called, and `tessere.error.causes`, which says why the call got no answer, such as `["connect ECONNREFUSED 127.0.0.1:59999"]`. In the trace of the 404, `HttpConnector(@shop)` failed, and its span has `http.response.body.content`, what the API answered, `{"message":"No such order"}`. With `always`, every span of a workflow and its steps has its value: `tessere.params` and `tessere.result` on each run of `Workflow(@order)`, `tessere.output` on each step that stores one, `tessere.condition.reads` on each step with a condition, such as `{"state.order":null}` on `HaltStep(unknown)` for order 99, and every call its bodies.

In the trace of the 500, `HttpListener(api)` failed too, so its span has what the request held and was answered with, under `requests`: `http.response.body.content`, the 500's body. The 404 that the route's workflow answered is refused, the client's mistake, so the API's span of it has `http.response.body.content`, `{"message":"No such order"}`, under `failed` too. `Workflow(customer)` has `Result: any`, which no schema can mask: only the script's secrets are masked in what it captures. Mark what is `sensitive` in a `Result` to keep it off a trace. The [User Guide](../../docs/user-guide.md#capturing-values-for-an-incident) says what else to check before turning capture on.

## Logs

In Grafana, open **Explore** with the **Loki** data source, and run:

```
{service_name="Hello, Telemetry"}
```

Only the errors:

```
{service_name="Hello, Telemetry"} | severity_text="ERROR"
```

The sink sends levels in upper case. Every record carries its session's values, the request id among them, as the spans do, so you can follow one request:

```
{service_name="Hello, Telemetry"} | tessere_session_requestId="clock-…"
```

Loki names attributes with underscores for dots. Each record's trace id is Loki's structured metadata, `trace_id`, and the **View trace** link next to it opens the trace beside the records. From a span of a trace in Grafana, **Logs for this trace** opens its records in Loki.

## Metrics

Open Grafana's **Dashboards**, and choose **Hello, Telemetry**. Its panels show:

- requests by route and status;
- the 95th percentile of the requests' duration, by route;
- the ratio of server errors (5xx);
- outbound HTTP calls by connector and outcome;
- the 95th percentile of the workflows' duration;
- workflow runs by outcome;
- schedule runs;
- active requests.

Prometheus names a metric with underscores for dots, and adds `_seconds` for a unit of seconds. So `http.server.request.duration` is `http_server_request_duration_seconds_bucket`, `_count` and `_sum`. The others are `http.client.request.duration`, `tessere.workflow.duration`, `tessere.listener.run.duration` and `http.server.active_requests`. `service_name` is a label of each, because `prometheus.yml` promotes it from the resource. The [Reference](../../docs/reference.md#metrics) lists the metrics.

Prometheus has its own UI at <http://localhost:9090>.

## Quick checks from the terminal

Loki's services, which should give `"Hello, Telemetry"`:

```bash
curl -s localhost:3100/loki/api/v1/label/service_name/values
```

Jaeger's services:

```bash
curl -s localhost:16686/api/v3/services
```

A Prometheus query, the number of requests the server has seen:

```bash
curl -s -G localhost:9090/api/v1/query --data-urlencode 'query=sum(http_server_request_duration_seconds_count)'
```

## Try it by hand

Send the requests of `index.http` with a RESTClient, or run the commands:

```bash
curl -H 'x-request-id: my-request' localhost:8080/orders/1    # 200
curl -H 'x-request-id: my-request' localhost:8080/orders/99   # 404
curl -H 'x-request-id: my-request' localhost:8080/orders/3    # 500
```

The logs and the trace of these requests share the id `my-request`. In Grafana's **Explore**, with Loki:

```
{service_name="Hello, Telemetry"} | tessere_session_requestId="my-request"
```

In Jaeger, put `tessere.session.requestId=my-request` in the **Tags** field.

## Stop

```bash
docker compose -f examples/hello-telemetry/compose.yaml down
```

Everything is kept in memory, so it goes with the containers, and the next start begins empty.

## Without a collector

The service can send each signal straight to its backend, with OpenTelemetry's variables for each signal. They are used as given, path included:

```bash
TESSERE_TELEMETRY=true OTEL_METRIC_EXPORT_INTERVAL=5000 \
  OTEL_EXPORTER_OTLP_LOGS_ENDPOINT=http://localhost:3100/otlp/v1/logs \
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://localhost:14318/v1/traces \
  OTEL_EXPORTER_OTLP_METRICS_ENDPOINT=http://localhost:9090/api/v1/otlp/v1/metrics \
  tessere run --script examples/hello-telemetry/index.tess
```

Logs go to Loki, traces to Jaeger's own OTLP port, which `compose.yaml` publishes on 14318 for this, and metrics to Prometheus's OTLP receiver.

In production, a collector is usual: the service has one endpoint, and the collector routes, retries and samples. Tessere sends OTLP over HTTP only, not gRPC, and pushes its metrics: Prometheus doesn't scrape it.
