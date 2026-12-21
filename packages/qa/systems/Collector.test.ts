import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { HOST, portOf, startService, until } from './Systems';

jest.setTimeout(60_000);

// The OpenTelemetry engine and sink-otel against the OpenTelemetry Collector
// (NFR-024): a request to a script's HTTP listener, whose telemetry the
// engine exports over OTLP/HTTP as protobuf, the default, as JSON, and as
// protobuf compressed with gzip. A proxy of the test's own, on its way to the
// collector, keeps how the engine sent each export, and the collector decodes
// it and writes it as OTLP/JSON to a file in the folder that
// scripts/test-systems.mjs makes for the run (collector.yaml). So the test
// sees that the engine sent each encoding, and what a real collector made of
// it: the spans, their tree and the types of their attributes, the request's
// duration in seconds, the records of sink-otel, and the resource. The unit
// tests, and packages/qa's own, read only what the engine sends. Each case
// gives its resource an attribute of its own, and its request a trace of its
// own, by which it finds what is its.

const collector = `http://${HOST}:${String(portOf('collector'))}`;
const file = join(outputOf(), 'telemetry.json');

// The folder that the collector writes to, which scripts/test-systems.mjs
// makes for the run.
function outputOf(): string {
  const output = process.env.COLLECTOR_OUTPUT;
  if (output === undefined || output === '') {
    throw new Error(`The collector's folder isn't given: run these tests with "npm run test:systems collector"`);
  }
  return output;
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
// nothing: a request makes a span for each block that acts, six, named as
// the script writes them and nested as it nests them (OBS-011). Its app log
// goes to the collector alone, from info, for the record of the request's
// end, as startService gives the system log fatal.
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

// The exports that the collector has written, each as it decoded it, one
// line of OTLP/JSON each. The text after the last line may still be being
// written, and while there is no file, nothing is.
async function written(): Promise<unknown[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }
  return text
    .slice(0, text.lastIndexOf('\n') + 1)
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as unknown);
}

// How the engine sent each export: its path, its content type, and its
// content encoding, if it had one.
const sent: { path: string; type: string | undefined; encoding: string | undefined }[] = [];

// A proxy of the test's own, between the engine and the collector, which
// keeps how each export was sent, and passes it on as it is, with its bytes
// and those headers, and the collector's answer back.
const proxy = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    const path = request.url ?? '';
    const type = request.headers['content-type'];
    const encoding = request.headers['content-encoding'];
    sent.push({ path, type, encoding });
    const headers: Record<string, string> = {};
    if (type !== undefined) {
      headers['content-type'] = type;
    }
    if (encoding !== undefined) {
      headers['content-encoding'] = encoding;
    }
    fetch(`${collector}${path}`, { method: request.method ?? 'POST', headers, body: Buffer.concat(chunks) })
      .then(async (answer) => {
        const body = Buffer.from(await answer.arrayBuffer());
        response.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'text/plain' });
        response.end(body);
      })
      .catch((error: unknown) => {
        response.writeHead(502, { 'content-type': 'text/plain' });
        response.end(String(error));
      });
  });
});
let proxied: string;

// Whether the collector answers an export. One without spans, which it
// answers and writes nothing of: Docker's proxy takes connections before the
// collector listens, so that a connection alone says nothing.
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
    proxy.once('error', reject);
    proxy.listen(0, HOST, () => {
      resolve();
    });
  });
  proxied = `http://${HOST}:${String((proxy.address() as AddressInfo).port)}`;
  // The collector has no health check: it is ready once it answers.
  await until(answers, 30_000);
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    proxy.close(() => {
      resolve();
    });
    proxy.closeAllConnections();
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

// What the collector wrote of a case, found by its resource's attribute: its
// resources, of all three signals, its spans, its metrics and its log
// records. Each export holds one signal, which its key says.
async function decodedOf(name: string) {
  const ofCase = ({ resource }: { resource?: Resource }) =>
    valueOf(resource?.attributes, 'test.case')?.stringValue === name;
  const decoded = (await written()) as (Traces & Metrics & Logs)[];
  const traces = decoded.flatMap(({ resourceSpans = [] }) => resourceSpans.filter(ofCase));
  const metrics = decoded.flatMap(({ resourceMetrics = [] }) => resourceMetrics.filter(ofCase));
  const logs = decoded.flatMap(({ resourceLogs = [] }) => resourceLogs.filter(ofCase));
  return {
    resources: [...traces, ...metrics, ...logs].map(({ resource }) => resource),
    spans: traces.flatMap(({ scopeSpans = [] }) => scopeSpans.flatMap(({ spans = [] }) => spans)),
    metrics: metrics.flatMap(({ scopeMetrics = [] }) => scopeMetrics.flatMap(({ metrics: own = [] }) => own)),
    records: logs.flatMap(({ scopeLogs = [] }) => scopeLogs.flatMap(({ logRecords = [] }) => logRecords)),
  };
}

// A case: its OpenTelemetry variables, and how the engine then sends each
// export.
type Case = {
  title: string;
  name: string;
  variables: Readonly<Record<string, string>>;
  type: string;
  encoding?: string;
};

const CASES: Case[] = [
  { title: 'as protobuf, by default', name: 'protobuf', variables: {}, type: 'application/x-protobuf' },
  {
    title: 'as JSON',
    name: 'json',
    variables: { OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json' },
    type: 'application/json',
  },
  {
    title: 'as protobuf compressed with gzip',
    name: 'gzip',
    variables: { OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf', OTEL_EXPORTER_OTLP_COMPRESSION: 'gzip' },
    type: 'application/x-protobuf',
    encoding: 'gzip',
  },
];

describe('the OpenTelemetry Collector', () => {
  it.each(CASES)(
    "decodes a request's spans, its duration and its records, exported $title",
    async ({ name, variables, type, encoding }) => {
      // OpenTelemetry's variables are read from the process's environment,
      // as its exporters read them, and none but the case's.
      for (const variable of Object.keys(saved)) {
        Reflect.deleteProperty(process.env, variable);
      }
      Object.assign(process.env, {
        OTEL_EXPORTER_OTLP_ENDPOINT: proxied,
        OTEL_RESOURCE_ATTRIBUTES: `test.case=${name}`,
        ...variables,
      });
      const incoming = { traceId: randomBytes(16).toString('hex'), spanId: randomBytes(8).toString('hex') };
      const sentBefore = sent.length;
      const writtenBefore = (await written()).length;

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

      // The engine sent each signal in the case's encoding.
      const sentNow = sent.slice(sentBefore);
      expect(new Set(sentNow.map(({ path }) => path))).toEqual(new Set(['/v1/traces', '/v1/metrics', '/v1/logs']));
      expect(sentNow.filter((request) => request.type !== type || request.encoding !== encoding)).toEqual([]);

      // The collector writes what it decoded to the file within a second.
      const missing = async () => {
        const { spans, metrics, records } = await decodedOf(name);
        return [
          spans.some((span) => span.name === 'HttpListener(api)') ? [] : ["the request's span"],
          metrics.some((metric) => metric.name === 'http.server.request.duration') ? [] : ["the request's duration"],
          records.some(({ eventName }) => eventName === 'request.completed') ? [] : ['the record of its end'],
        ].flat();
      };
      try {
        await until(async () => (await missing()).length === 0, 15_000);
      } catch (error) {
        throw new Error(
          (await written()).length === writtenBefore
            ? `The collector wrote nothing of what the service exported to ${file}: the folder may not be there, or not writable for the collector's user, or the collector failed, as its logs say`
            : `Of what the service exported, the collector didn't write ${(await missing()).join(', ')} to ${file}`,
          { cause: error },
        );
      }
      const { resources, spans, metrics, records } = await decodedOf(name);

      // The request's span, the listener's, continues the caller's trace, and
      // the spans of the blocks that acted are in it, as the script nests
      // them: the route, its handler, the workflow the handler runs, named
      // with its @, with its step, and the handler's responder, all internal
      // and all in the one trace.
      const named = (spanName: string): Span => {
        const span = spans.find((candidate) => candidate.name === spanName);
        if (span === undefined) {
          throw new Error(`No span named ${spanName}: ${spans.map((candidate) => candidate.name).join(', ')}`);
        }
        return span;
      };
      expect(spans.map((span) => span.name).sort()).toEqual([
        'DataStep(order)',
        'Handler',
        'HttpListener(api)',
        'Responder',
        'Route(get-order)',
        'Workflow(@lookup)',
      ]);
      const server = named('HttpListener(api)');
      const route = named('Route(get-order)');
      const handler = named('Handler');
      const workflow = named('Workflow(@lookup)');
      const step = named('DataStep(order)');
      const responder = named('Responder');
      expect(server).toMatchObject({ traceId: incoming.traceId, parentSpanId: incoming.spanId, kind: 2 });
      expect(server.spanId).toMatch(/^[0-9a-f]{16}$/);
      expect(route).toMatchObject({ parentSpanId: server.spanId, kind: 1 });
      expect(handler).toMatchObject({ parentSpanId: route.spanId, kind: 1 });
      expect(workflow).toMatchObject({ parentSpanId: handler.spanId, kind: 1 });
      expect(step).toMatchObject({ parentSpanId: workflow.spanId, kind: 1 });
      expect(responder).toMatchObject({ parentSpanId: handler.spanId, kind: 1 });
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
