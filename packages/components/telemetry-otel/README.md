# @tessere/telemetry-otel

OpenTelemetry for Tessere: the engine that records the traces and metrics of a service's components, and exports them over OTLP to a collector or a backend.

> **Tessere is currently in BETA release. Any release may include breaking changes.**

A distribution wires it as its telemetry provider, which the Standard Distribution does:

```yaml
services:
  Telemetry:
    class: '@tessere/telemetry-otel#OpenTelemetry'
    args:
      - '%env(TESSERE_TELEMETRY)%'
      - capture: '%env(TESSERE_TELEMETRY_CAPTURE)%'
        captureWhen: '%env(TESSERE_TELEMETRY_CAPTURE_WHEN)%'
        captureHeaders: '%env(TESSERE_TELEMETRY_CAPTURE_HEADERS)%'

telemetry: '@Telemetry'
```

Telemetry is off until `TESSERE_TELEMETRY` is `true`. While it is off, the OpenTelemetry SDK isn't even loaded. Once it is on, it is configured by OpenTelemetry's own environment variables:

```sh
TESSERE_TELEMETRY=true
OTEL_SERVICE_NAME=orders
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
# One trace in ten, unless a caller's trace is sampled already.
OTEL_TRACES_SAMPLER=parentbased_traceidratio
OTEL_TRACES_SAMPLER_ARG=0.1
```

When a service starts, the engine writes one record to the system log: which signals it exports, and where, and what its spans capture.

Spans hold no values of the requests they trace unless the operator names the kinds to capture, for an incident: `params`, `results` and `outputs` of workflows, agents and steps, `calls` of connectors, `requests` of listeners, `conditions`, what the conditions of steps, routes, responders and outputs read and the value a switch switched on, `prompts`, experimental, of models and tool calls, or `all`, and the headers that `calls` and `requests` capture, never those that hold credentials. By default they are captured only on spans that failed, or that their protocol refused, such as a request answered with a 4xx; `always` captures them on every span. Values are masked, as the script's schemas and secrets say, and cut to a size. A kind the engine doesn't capture stops the service from starting:

```sh
TESSERE_TELEMETRY_CAPTURE=params,outputs,calls
TESSERE_TELEMETRY_CAPTURE_WHEN=failed
TESSERE_TELEMETRY_CAPTURE_HEADERS=content-type,x-request-id
```

In TypeScript, with an OpenTelemetry SDK the application sets up itself, give it `register: false`, and the components record into that SDK:

```ts
import { OpenTelemetry } from '@tessere/telemetry-otel';

const telemetry = new OpenTelemetry(true, { register: false });
```

There, the options take what spans capture too, as `{ register: false, capture: ['params', 'calls'], captureWhen: 'failed', captureHeaders: ['x-request-id'] }`.

Log records go over OTLP through a sink, [`@tessere/sink-otel`](../sink-otel/README.md). The behavior is specified in [SPEC.md](SPEC.md).

## License

[Apache-2.0](LICENSE)
