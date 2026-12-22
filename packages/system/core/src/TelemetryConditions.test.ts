import { describe, expect, it } from '@jest/globals';
import { SENSITIVE_MASK } from './Debugger';
import { RecordingTelemetry } from './RecordingTelemetry';
import type { IResolver } from './Resolver';
import { REDACTED } from './TelemetryCapture';
import { captureConditionReads, conditionReads, readsVars, readValue } from './TelemetryConditions';
import { headerMask } from './TracedMaps';

function condition(reads?: string[], readsComplete = true): IResolver {
  return {
    resolve: () => Promise.resolve(true),
    ...(reads === undefined ? {} : { reads, readsComplete }),
  };
}

describe('readsVars', () => {
  it('tells a path in vars, and vars itself, from any other', () => {
    expect(readsVars('vars')).toBe(true);
    expect(readsVars('vars.token')).toBe(true);
    expect(readsVars('variables.token')).toBe(false);
    expect(readsVars('params.vars')).toBe(false);
  });
});

describe('conditionReads', () => {
  it('gives the value of each path the condition read, read again from its context', () => {
    const context = { state: { order: { status: 'awaiting stock', items: [1, 2, 3] } }, params: { id: 3 } };
    expect(conditionReads(condition(['state.order.status', 'params.id']), context)).toEqual({
      'state.order.status': 'awaiting stock',
      'params.id': 3,
    });
  });

  it('gives the value a method is called on, by its path, and a property of a list or a string', () => {
    const context = { params: { name: 'Ada', items: [1, 2, 3] } };
    expect(
      conditionReads(condition(['params.name.toLowerCase', 'params.items.length', 'params.name.length']), context),
    ).toEqual({ 'params.name': 'Ada', 'params.items.length': 3, 'params.name.length': 3 });
  });

  it('leaves out a path that it cannot follow, and keeps a null', () => {
    const context = { state: { order: null, gone: undefined }, params: { note: null } };
    expect(
      conditionReads(condition(['state.order.status', 'state.gone.x', 'params.note', 'util.when']), context),
    ).toEqual({ 'params.note': null });
  });

  it('never follows what a value only inherits, other than a method', () => {
    const context = { params: Object.create({ inherited: 'x' }) as Record<string, unknown> };
    expect(conditionReads(condition(['params.inherited']), context)).toEqual({});
  });

  it('records a path in vars as REDACTED, its path kept', () => {
    expect(
      conditionReads(condition(['vars.token', 'params.id']), { vars: { token: 't0k' }, params: { id: 3 } }),
    ).toEqual({ 'vars.token': REDACTED, 'params.id': 3 });
  });

  it('masks each path as the mask says for an expression that reads only it', () => {
    const context = {
      request: { headers: { authorization: 'Bearer x', 'x-tier': 'gold' }, query: { token: 't', page: '2' } },
      params: { card: '4111', id: 3 },
    };
    const headers = headerMask(['request.headers'], ['request.query']);
    const mask = (resolver: IResolver) =>
      headers(resolver) ?? (resolver.reads?.includes('params.card') === true ? SENSITIVE_MASK : undefined);
    expect(
      conditionReads(
        condition([
          'request.headers.authorization.startsWith',
          'request.headers.x-tier',
          'request.query.token',
          'request.query.page',
          'params.card',
          'params.id',
        ]),
        context,
        mask,
      ),
    ).toEqual({
      'request.headers.authorization': REDACTED,
      'request.headers.x-tier': 'gold',
      'request.query.token': REDACTED,
      'request.query.page': '2',
      'params.card': SENSITIVE_MASK,
      'params.id': 3,
    });
  });

  it('is REDACTED, whole, for a condition whose reads are incomplete or unknown', () => {
    expect(conditionReads(condition(['params.id'], false), { params: { id: 3 } })).toBe(REDACTED);
    expect(conditionReads(condition(), { params: { id: 3 } })).toBe(REDACTED);
  });

  it('is empty for a condition that reads nothing', () => {
    expect(conditionReads(condition([]), { params: { id: 3 } })).toEqual({});
  });
});

describe('readValue', () => {
  it('gives the value, or what the mask gives for its expression', () => {
    expect(readValue(condition(['params.tier']), 'gold')).toBe('gold');
    expect(readValue(condition(['params.card']), '4111', () => SENSITIVE_MASK)).toBe(SENSITIVE_MASK);
  });

  it('is REDACTED for an expression that reads vars, or whose reads are incomplete or unknown', () => {
    expect(readValue(condition(['vars.tier']), 'gold')).toBe(REDACTED);
    expect(readValue(condition(['params.tier'], false), 'gold')).toBe(REDACTED);
    expect(readValue(condition(), 'gold')).toBe(REDACTED);
  });
});

describe('captureConditionReads', () => {
  it('gives a span that fails what its condition read, built when it ends', () => {
    const recording = new RecordingTelemetry(true, { capture: ['conditions'] });
    const telemetry = recording.handle('Route', 'order');
    const span = telemetry.startSpan('Route(order)');
    const context = { request: { body: { id: 3 } } };
    captureConditionReads(telemetry, span, condition(['request.body.id']), context);
    expect(recording.capturesBuilt).toBe(0);
    span.fail(new Error('No'));
    span.end();
    expect(recording.spans[0]?.attributes['tessere.condition.reads']).toBe('{"request.body.id":3}');
    expect(recording.capturesBuilt).toBe(1);
  });

  it('keeps nothing while conditions are not captured, for a block without a condition, or a span that is not recording', () => {
    const recording = new RecordingTelemetry(true, { capture: ['params'], when: 'always' });
    const telemetry = recording.handle('Route', 'order');
    const span = telemetry.startSpan('Route(order)');
    captureConditionReads(telemetry, span, condition(['params.id']), {});
    span.end();
    const all = new RecordingTelemetry(true, { capture: 'all', when: 'always' });
    const handle = all.handle('Route', 'order');
    const other = handle.startSpan('Route(order)');
    captureConditionReads(handle, other, undefined, {});
    other.end();
    captureConditionReads(handle, other, condition(['params.id']), {});
    expect(recording.captureCalls + all.captureCalls).toBe(0);
    expect(all.spans[0]?.attributes['tessere.condition.reads']).toBeUndefined();
  });

  it('records nothing on a span that succeeds under failed', () => {
    const recording = new RecordingTelemetry(true, { capture: ['conditions'] });
    const telemetry = recording.handle('Route', 'order');
    const span = telemetry.startSpan('Route(order)');
    captureConditionReads(telemetry, span, condition(['params.id']), { params: { id: 3 } });
    span.end();
    expect(recording.captureCalls).toBe(1);
    expect(recording.capturesBuilt).toBe(0);
    expect(recording.spans[0]?.attributes['tessere.condition.reads']).toBeUndefined();
  });
});
