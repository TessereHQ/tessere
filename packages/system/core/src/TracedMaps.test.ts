import { describe, expect, it } from '@jest/globals';
import { SENSITIVE_MASK } from './Debugger';
import { RecordingTelemetry } from './RecordingTelemetry';
import type { IResolver } from './Resolver';
import { headerMask, TracedMaps, type TracedFailure } from './TracedMaps';

function resolver(read: (context: Readonly<Record<string, unknown>>) => unknown, reads?: string[]): IResolver {
  return {
    resolve: (context) => Promise.resolve(read(context)),
    ...(reads === undefined ? {} : { reads, readsComplete: true }),
    origin: { expression: 'x', location: { file: 'index.tess', importChain: [], line: 4, column: 8 } },
  };
}

describe('TracedMaps', () => {
  function maps(recording: RecordingTelemetry, mask?: (resolver: IResolver) => string | undefined) {
    const failures: TracedFailure[] = [];
    const telemetry = recording.handle('Route', 'order');
    const traced = new TracedMaps(telemetry, { failed: (data) => failures.push(data()), mask });
    return { telemetry, traced, failures };
  }

  it("evaluates a block's map in its scope, and gives its span the values, leaving out undefined and null", async () => {
    const recording = new RecordingTelemetry();
    const { telemetry, traced } = maps(recording);
    const map = {
      order: resolver(({ request }) => (request as { id: number }).id),
      none: resolver(() => null),
      missing: resolver(() => undefined),
    };
    await telemetry.span('Route(order)', {}, (span) =>
      traced.record(
        span,
        { key: map, type: 'Route', id: 'order', name: 'Route(order)', traced: map },
        {
          request: { id: 3 },
        },
      ),
    );
    expect(recording.spans[0]?.attributes).toMatchObject({ 'tessere.telemetry.order': 3 });
    expect(
      Object.keys(recording.spans[0]?.attributes ?? {}).filter((name) => name.startsWith('tessere.telemetry.')),
    ).toEqual(['tessere.telemetry.order']);
  });

  it('records a value as the mask it gives, asking once for each expression', async () => {
    const recording = new RecordingTelemetry();
    let asked = 0;
    const { telemetry, traced } = maps(recording, (given) => {
      asked += 1;
      return given.reads?.includes('params.card') === true ? SENSITIVE_MASK : undefined;
    });
    const map = { card: resolver(() => '4111', ['params.card']), id: resolver(() => 3, ['params.id']) };
    const block = { key: map, type: 'Workflow', id: 'order', name: 'Workflow(@order)', traced: map };
    for (let run = 0; run < 2; run += 1) {
      await telemetry.span('run', {}, (span) => traced.record(span, block, {}));
    }
    expect(recording.spans[1]?.attributes).toMatchObject({
      'tessere.telemetry.card': SENSITIVE_MASK,
      'tessere.telemetry.id': 3,
    });
    expect(asked).toBe(2);
  });

  it('records nothing for a value that fails, and reports it once for its block and name, counting each', async () => {
    const recording = new RecordingTelemetry();
    const { telemetry, traced, failures } = maps(recording);
    const map = {
      item: resolver(() => {
        throw new Error('state.order is null');
      }),
      id: resolver(() => 3),
    };
    const block = { key: map, type: 'Route', id: 'order', name: 'Route(order)', traced: map };
    for (let run = 0; run < 2; run += 1) {
      await telemetry.span('run', {}, (span) => traced.record(span, block, {}));
    }
    expect(failures).toEqual([
      { block: 'Route(order)', name: 'item', location: 'index.tess:5:9', error: { message: 'state.order is null' } },
    ]);
    expect(recording.values('tessere.telemetry.failures').map(({ value, attributes }) => [value, attributes])).toEqual([
      [1, { 'tessere.block.type': 'Route', 'tessere.block.id': 'order', 'tessere.telemetry_name': 'item' }],
      [1, { 'tessere.block.type': 'Route', 'tessere.block.id': 'order', 'tessere.telemetry_name': 'item' }],
    ]);
    expect(recording.spans[1]?.attributes).toMatchObject({ 'tessere.telemetry.id': 3 });
  });

  it("evaluates nothing for a span that isn't recording", async () => {
    const recording = new RecordingTelemetry();
    const { telemetry, traced } = maps(recording);
    let evaluated = 0;
    const map = {
      id: resolver(() => {
        evaluated += 1;
        return 3;
      }),
    };
    const span = telemetry.startSpan('run');
    span.end();
    await traced.record(span, { key: map, type: 'Route', name: 'Route', traced: map }, {});
    expect(evaluated).toBe(0);
  });
});

describe('headerMask', () => {
  const mask = headerMask(['request.headers']);

  it('gives REDACTED for an expression that reads a header of OBS-012, or all of them', () => {
    expect(mask(resolver(() => 1, ['request.headers.Authorization']))).toBe('REDACTED');
    expect(mask(resolver(() => 1, ['request.params.id', 'request.headers']))).toBe('REDACTED');
  });

  it('gives nothing for any other', () => {
    expect(mask(resolver(() => 1, ['request.headers.x-request-id']))).toBeUndefined();
    expect(mask(resolver(() => 1, []))).toBeUndefined();
  });

  it("gives REDACTED for an expression whose engine can't tell all it reads, or a resolver that doesn't say", () => {
    // As Mustache's {{#config}}{{request.headers.authorization}}{{/config}}.
    const section: IResolver = { ...resolver(() => 1), reads: ['config'], readsComplete: false };
    expect(mask(section)).toBe('REDACTED');
    expect(mask(resolver(() => 1))).toBe('REDACTED');
  });

  it("masks nothing it can't tell where no path holds headers or a query", () => {
    expect(headerMask([])(resolver(() => 1))).toBeUndefined();
  });

  describe('with credentials', () => {
    const masks = headerMask(['request.headers'], ['request.query'], ['request.cookies']);

    it('gives REDACTED for an expression that reads any value where every value holds credentials, or all of them', () => {
      expect(masks(resolver(() => 1, ['request.cookies.session']))).toBe('REDACTED');
      expect(masks(resolver(() => 1, ['request.cookies']))).toBe('REDACTED');
      expect(masks(resolver(() => 1, ['request.params.id']))).toBeUndefined();
    });

    it("gives REDACTED where only credentials are named and what it reads can't be told", () => {
      expect(headerMask([], [], ['request.cookies'])(resolver(() => 1))).toBe('REDACTED');
    });
  });

  describe('with a query', () => {
    const masks = headerMask(['request.headers'], ['request.query']);

    it('gives REDACTED for an expression that reads a query parameter of OBS-012, in any case, or all of them', () => {
      expect(masks(resolver(() => 1, ['request.query.token']))).toBe('REDACTED');
      expect(masks(resolver(() => 1, ['request.query.ACCESS_TOKEN']))).toBe('REDACTED');
      expect(masks(resolver(() => 1, ['request.query']))).toBe('REDACTED');
      expect(masks(resolver(() => 1, ['request']))).toBe('REDACTED');
      expect(masks(resolver(() => 1, ['request.headers.cookie']))).toBe('REDACTED');
    });

    it('gives nothing for any other parameter', () => {
      expect(masks(resolver(() => 1, ['request.query.page']))).toBeUndefined();
    });

    it("gives REDACTED where only the query is named and what it reads can't be told", () => {
      expect(headerMask([], ['request.query'])(resolver(() => 1))).toBe('REDACTED');
    });
  });
});
