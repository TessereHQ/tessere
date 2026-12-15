import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { HOST, portOf, startService, until } from './Systems';

jest.setTimeout(60_000);

// The OpenTelemetry engine and sink-otel against the OpenTelemetry Collector
// (NFR-024): a request to a script's HTTP listener, exported over OTLP/HTTP
// as protobuf, the default, as JSON, and compressed with gzip, which the
// collector decodes and forwards as OTLP/JSON to a server of the test's own
// on the host (collector.yaml). So the test sees what a real collector made
// of what the engine sent: the spans, their tree and the types of their
// attributes, the request's duration in seconds, the records of sink-otel,
// and the resource. The unit tests, and packages/qa's own, read only what the
// engine sends. Each case gives its resource an attribute of its own, and its
// request a trace of its own, by which it finds what is its.

const collector = `http://${HOST}:${String(portOf('collector'))}`;
const forwardPort = forwardPortOf();

// The port of the host that the collector forwards to, which
// scripts/test-systems.mjs picks.
function forwardPortOf(): number {
  const port = Number(process.env.COLLECTOR_FORWARD_PORT);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(
      `The collector's forward port isn't given: run these tests with "npm run test:systems collector", which gives it`,
    );
  }
  return port;
}

// OTLP/JSON as the collector writes it: 64-bit integers, such as intValue,
// count and the times, as decimal strings, enums, such as a span's kind, as
// numbers, and ids as lowercase hex.
type AnyValue = {
  stringValue?: string;
  intValue?: string;
  boolValue?: boolean;
  doubleValue?: number;
  kvlistValue?: { values?: KeyValue[] };
};
type KeyValue = { key: string; value: AnyValue };
type Resource = { attributes?: KeyValue[] };
type Span = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  attributes?: KeyValue[];
};
type Metric = {
  name: string;
  unit?: string;
  histogram?: { dataPoints?: { count?: string; explicitBounds?: number[] }[] };
};
type LogRecord = {
  eventName?: string;
  severityNumber?: number;
  severityText?: string;
  traceId?: string;
  spanId?: string;
  attributes?: KeyValue[];
};
type Traces = { resourceSpans?: { resource?: Resource; scopeSpans?: { spans?: Span[] }[] }[] };
type Metrics = { resourceMetrics?: { resource?: Resource; scopeMetrics?: { metrics?: Metric[] }[] }[] };
type Logs = { resourceLogs?: { resource?: Resource; scopeLogs?: { logRecords?: LogRecord[] }[] }[] };

// The bounds that OpenTelemetry's HTTP conventions advise for a duration, in
// seconds (TOTEL-012).
const DURATION_BOUNDS = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10];

// An order service, whose route runs a workflow of one step, which calls
// nothing: a request makes three spans, one in another. Its app log goes to
// the collector alone, from info, for the record of the request's end, as
// startService gives the system log fatal.
const SCRIPT = `Service
  name = "Orders"
  version = "2.1.0"

  Config
    port = %env(PORT)%

  Logger
    level = "info"

    Sinks
      OpenTelemetrySink

  HttpListener(api)
    Config
      port = {{ config.port }}
      host = "${HOST}"

    Routes
      Route(get-order)
        method = "GET"
        path = "/orders/{id}"

        Handlers
          Handler
            Workflow(@lookup)
              params
                id = {{ request.params.id }}

            Responders
              Responder
                body = {{ workflow }}

  Workflow(lookup)
    Params
      id: string

    Result
      id: string
      item: string

    Steps
      DataStep(order)
        resolver = {{ ({ id: params.id, item: "tea" }) }}
`;

// The requests the collector forwarded: their path, their content type, and
// their body, as JSON, or as text if it isn't.
const forwarded: { path: string; type: string | undefined; body: unknown }[] = [];

// A server of the test's own, which the collector forwards to, on all the
// host's addresses, since the collector calls it at Docker's bridge.
const receiver = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    const text = Buffer.concat(chunks).toString('utf8');
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    forwarded.push({ path: request.url ?? '', type: request.headers['content-type'], body });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{}');
  });
});

// Whether the collector answers an export. One without spans, which it
// answers and forwards nothing of: Docker's proxy takes connections before
// the collector listens, so that a connection alone says nothing.
async function answers(): Promise<boolean> {
  try {
    const response = await fetch(`${collector}/v1/traces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(2000),
    });
    await response.arrayBuffer();
    return response.status === 200;
  } catch {
    return false;
  }
}

beforeAll(async () => {
  await new Promise<void>((resolve, reject) => {
    receiver.once('error', reject);
    receiver.listen(forwardPort, '0.0.0.0', () => {
      resolve();
    });
  });
  // The collector has no health check: it is ready once it answers.
  await until(answers, 30_000);
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    receiver.close(() => {
      resolve();
    });
    receiver.closeAllConnections();
  });
});

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('OTEL_')));
});

afterEach(() => {
  for (const name of Object.keys(process.env).filter((key) => key.startsWith('OTEL_'))) {
    Reflect.deleteProperty(process.env, name);
  }
  Object.assign(process.env, saved);
});

// The value of an attribute, as the collector wrote it.
function valueOf(attributes: readonly KeyValue[] | undefined, key: string): AnyValue | undefined {
  return attributes?.find((attribute) => attribute.key === key)?.value;
}

// What the collector forwarded of a case, found by its resource's attribute:
// its resources, of all three signals, its spans, its metrics and its log
// records.
function forwardedOf(name: string) {
  const ofCase = ({ resource }: { resource?: Resource }) =>
    valueOf(resource?.attributes, 'test.case')?.stringValue === name;
  const bodies = (path: string): unknown[] =>
    forwarded.filter((request) => request.path === path).map(({ body }) => body);
  const traces = (bodies('/v1/traces') as Traces[]).flatMap(({ resourceSpans = [] }) => resourceSpans.filter(ofCase));
  const metrics = (bodies('/v1/metrics') as Metrics[]).flatMap(({ resourceMetrics = [] }) =>
    resourceMetrics.filter(ofCase),
  );
  const logs = (bodies('/v1/logs') as Logs[]).flatMap(({ resourceLogs = [] }) => resourceLogs.filter(ofCase));
  return {
    resources: [...traces, ...metrics, ...logs].map(({ resource }) => resource),
    spans: traces.flatMap(({ scopeSpans = [] }) => scopeSpans.flatMap(({ spans = [] }) => spans)),
    metrics: metrics.flatMap(({ scopeMetrics = [] }) => scopeMetrics.flatMap(({ metrics: own = [] }) => own)),
    records: logs.flatMap(({ scopeLogs = [] }) => scopeLogs.flatMap(({ logRecords = [] }) => logRecords)),
  };
}

type Case = { title: string; name: string; variables: Readonly<Record<string, string>> };

const CASES: Case[] = [
  { title: 'as protobuf, by default', name: 'protobuf', variables: {} },
  { title: 'as JSON', name: 'json', variables: { OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json' } },
  {
    title: 'as protobuf compressed with gzip',
    name: 'gzip',
    variables: { OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf', OTEL_EXPORTER_OTLP_COMPRESSION: 'gzip' },
  },
];

describe('the OpenTelemetry Collector', () => {
  it.each(CASES)(
    "decodes a request's spans, its duration and its records, exported $title",
    async ({ name, variables }) => {
      // OpenTelemetry's variables are read from the process's environment,
      // as its exporters read them, and none but the case's.
      for (const variable of Object.keys(saved)) {
        Reflect.deleteProperty(process.env, variable);
      }
      Object.assign(process.env, {
        OTEL_EXPORTER_OTLP_ENDPOINT: collector,
        OTEL_RESOURCE_ATTRIBUTES: `test.case=${name}`,
        ...variables,
      });
      const incoming = { traceId: randomBytes(16).toString('hex'), spanId: randomBytes(8).toString('hex') };
      const before = forwarded.length;

      const service = await startService(SCRIPT, { TESSERE_TELEMETRY: 'true' });
      let answer: unknown;
      try {
        answer = await service.call('GET', '/orders/42', undefined, {
          traceparent: `00-${incoming.traceId}-${incoming.spanId}-01`,
        });
      } finally {
        // It exports what it holds as it stops, and its metrics only then.
        await service.close();
      }
      expect(answer).toEqual({ status: 200, body: { id: '42', item: 'tea' } });

      // The collector forwards before it answers the engine's export, so it
      // has, unless it can't reach the host.
      const missing = () => {
        const { spans, metrics, records } = forwardedOf(name);
        return [
          spans.some((span) => span.name === 'GET /orders/{id}') ? [] : ["the request's span"],
          metrics.some((metric) => metric.name === 'http.server.request.duration') ? [] : ["the request's duration"],
          records.some(({ eventName }) => eventName === 'request.completed') ? [] : ['the record of its end'],
        ].flat();
      };
      try {
        await until(() => missing().length === 0, 15_000);
      } catch (error) {
        throw new Error(
          forwarded.length === before
            ? `The collector forwarded nothing to port ${String(forwardPort)} of the host: it may not reach the host, as when a firewall drops traffic from Docker's bridge. Its logs say more.`
            : `Of what the service exported, the collector didn't forward ${missing().join(', ')}.`,
          { cause: error },
        );
      }
      const { resources, spans, metrics, records } = forwardedOf(name);
      expect(new Set(forwarded.slice(before).map(({ type }) => type))).toEqual(new Set(['application/json']));

      // The request's span continues the caller's trace, the workflow's is in
      // it, and the step's in the workflow's, all in the one trace.
      const named = (spanName: string): Span => {
        const span = spans.find((candidate) => candidate.name === spanName);
        if (span === undefined) {
          throw new Error(`No span named ${spanName}: ${spans.map((candidate) => candidate.name).join(', ')}`);
        }
        return span;
      };
      const server = named('GET /orders/{id}');
      const workflow = named('workflow lookup');
      const step = named('step order');
      expect(server).toMatchObject({ traceId: incoming.traceId, parentSpanId: incoming.spanId, kind: 2 });
      expect(server.spanId).toMatch(/^[0-9a-f]{16}$/);
      expect(workflow).toMatchObject({ parentSpanId: server.spanId, kind: 1 });
      expect(step).toMatchObject({ parentSpanId: workflow.spanId, kind: 1 });
      expect(new Set(spans.map(({ traceId }) => traceId))).toEqual(new Set([incoming.traceId]));
      // An integer, which OTLP/JSON writes as a string, and a string.
      expect(valueOf(server.attributes, 'http.response.status_code')).toEqual({ intValue: '200' });
      expect(valueOf(server.attributes, 'http.route')).toEqual({ stringValue: '/orders/{id}' });

      // Every span, metric and record is of the service's resource, of one
      // instance (TOTEL-009).
      const instances = new Set<string | undefined>();
      for (const resource of resources) {
        const attributes = resource?.attributes;
        expect(valueOf(attributes, 'service.name')).toEqual({ stringValue: 'Orders' });
        expect(valueOf(attributes, 'service.version')).toEqual({ stringValue: '2.1.0' });
        expect(valueOf(attributes, 'telemetry.distro.name')).toEqual({ stringValue: '@tessere/qa' });
        instances.add(valueOf(attributes, 'service.instance.id')?.stringValue);
      }
      expect([...instances]).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/)]);

      // The request's duration, a histogram in seconds (TOTEL-012).
      expect(metrics.find((metric) => metric.name === 'http.server.request.duration')).toMatchObject({
        unit: 's',
        histogram: { dataPoints: [{ count: '1', explicitBounds: DURATION_BOUNDS }] },
      });

      // The record of the request's end, tied to the request's span
      // (SOTEL-001), with its event's data as a map.
      const completed = records.find(({ eventName }) => eventName === 'request.completed');
      expect(completed).toMatchObject({
        severityNumber: 9,
        severityText: 'INFO',
        traceId: incoming.traceId,
        spanId: server.spanId,
      });
      const data = valueOf(completed?.attributes, 'tessere.event.data')?.kvlistValue?.values;
      expect(valueOf(data, 'method')).toEqual({ stringValue: 'GET' });
      expect(valueOf(data, 'statusCode')).toEqual({ intValue: '200' });
    },
  );
});
