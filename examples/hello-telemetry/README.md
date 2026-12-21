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

In the traces, the 404 fails the client span of the call, but not the server span, since a 4xx is the client's fault. The 500 fails the span of the call to the warehouse, the span of its step, the span of the `order` workflow and the server span, and the client span of the run's call to the API.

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

3. **From a record to its trace.** In the record's details, **View trace** opens its trace in a panel on the right. The spans that failed are marked. Open the server span `GET /orders/{id}` to see `http.response.status_code` 500 and `error.type`. Open the warehouse's `GET` span: it failed with `error.type` `TypeError`, because nothing listens.
4. **From a trace to its records.** In the trace panel, open a span. **Logs for this trace** shows the trace's records in Loki: the run's and the request's.
5. **Jaeger's own UI.** Open <http://localhost:16686>, choose the **Service** "Hello, Telemetry" and **Find Traces**. A trace of the 500 is marked as having errors. Open it for the same tree. To find one request, put `tessere.session.requestId=clock-…` in **Tags**, or `tessere.session.requestId=my-request` after the hand-made requests.
6. **Prometheus.** Open <http://localhost:9090> and run `sum by (http_response_status_code) (http_server_request_duration_seconds_count)` for the number of requests by status.

## Traces

Open Jaeger at <http://localhost:16686> and choose the service **Hello, Telemetry**. The same traces are in Grafana's **Explore**, with the **Jaeger** data source.

A run's trace is a tree:

```
schedule clock
└─ workflow customer
   ├─ step n, step id
   ├─ step ask
   │  └─ GET                        (client)
   │     └─ GET /orders/{id}        (server)
   │        └─ workflow order
   │           └─ its steps
   └─ step answered, and step refused for an answer of 400 and above
```

The schedule listener's `Session` and the API's `Session` both set `requestId`, and the listeners' `traced` puts it on their spans as `tessere.session.requestId`. The schedule listener's is `clock-` followed by the run's time, and the workflow sends it as the `x-request-id` header, so the server span has the same one.

## Logs

In Grafana, open **Explore** with the **Loki** data source, and run:

```
{service_name="Hello, Telemetry"}
```

Only the errors:

```
{service_name="Hello, Telemetry"} | severity_text="ERROR"
```

The sink sends levels in upper case. The service's `Logger` layout adds the request id to every record, so you can follow one request:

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
