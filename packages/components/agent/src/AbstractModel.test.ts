import { describe, expect, it } from '@jest/globals';
import type { IEventEmitter, ITelemetry, LogInput } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';
import { AbstractModel } from './AbstractModel';
import type { ModelEvent } from './AbstractModel';
import { AgentError } from './Errors';
import type { ModelReply, ModelRequest } from './Model';

class Recorder implements IEventEmitter<ModelEvent> {
  readonly emitted: { name: string; data: unknown }[] = [];
  emit(name: ModelEvent, data?: LogInput): void {
    this.emitted.push({ name, data });
  }
}

class Stub extends AbstractModel {
  constructor(
    events: Recorder,
    private readonly answer: () => Promise<ModelReply>,
    telemetry?: ITelemetry,
  ) {
    super('stub', 'A stand-in', events, telemetry);
  }
  getModel(): string {
    return 'stub-1';
  }
  protected call(): Promise<ModelReply> {
    return this.answer();
  }
}

const request: ModelRequest = { instructions: '', messages: [], tools: [] };

describe('AbstractModel', () => {
  it('reports each call it completes, with the tokens it used', async () => {
    const events = new Recorder();
    const reply: ModelReply = {
      message: { role: 'assistant', text: 'hi', calls: [] },
      stop: 'end',
      usage: { input: 10, output: 2, cached: 4 },
    };
    const model = new Stub(events, () => Promise.resolve(reply));
    expect(model.getId()).toBe('stub');
    expect(model.getDescription()).toBe('A stand-in');
    expect(await model.generate(request)).toBe(reply);
    expect(events.emitted).toEqual([
      {
        name: 'call.completed',
        data: {
          model: 'stub-1',
          stop: 'end',
          tokens: { input: 10, output: 2, cached: 4 },
          duration: expect.any(Number),
        },
      },
    ]);
  });

  it('reports a call that fails, and wraps its error', async () => {
    const events = new Recorder();
    const model = new Stub(events, () => Promise.reject(new Error('connection refused')));
    const failure = model.generate(request);
    await expect(failure).rejects.toBeInstanceOf(AgentError);
    await expect(failure).rejects.toMatchObject({
      code: 'MODEL_CALL_FAILED',
      message: "The model 'stub' could not be called: connection refused",
    });
    expect(events.emitted).toEqual([
      { name: 'call.failed', data: { model: 'stub-1', error: 'connection refused', duration: expect.any(Number) } },
    ]);
  });

  it('passes an AgentError on as it is', async () => {
    const error = new AgentError('MODEL_REFUSED', 'no');
    const model = new Stub(new Recorder(), () => Promise.reject(error));
    await expect(model.generate(request)).rejects.toBe(error);
  });
});

describe('AbstractModel telemetry (OBS-003, OBS-004)', () => {
  const reply: ModelReply = {
    message: { role: 'assistant', text: 'the secret answer', calls: [] },
    stop: 'end',
    usage: { input: 10, output: 2, cached: 4 },
  };

  it('makes each call in a chat client span, with what it used and nothing that was said', async () => {
    const telemetry = new RecordingTelemetry();
    const model = new Stub(new Recorder(), () => Promise.resolve(reply), telemetry.handle('StubModel', 'stub'));
    await model.generate({ ...request, instructions: 'the secret instructions' });

    expect(telemetry.spans).toEqual([
      expect.objectContaining({
        name: 'chat stub-1',
        kind: 'client',
        attributes: {
          'tessere.component.type': 'StubModel',
          'tessere.component.id': 'stub',
          'gen_ai.operation.name': 'chat',
          'gen_ai.request.model': 'stub-1',
          'gen_ai.response.finish_reasons': ['end'],
          'gen_ai.usage.input_tokens': 10,
          'gen_ai.usage.output_tokens': 2,
          'gen_ai.usage.cache_read.input_tokens': 4,
        },
        failure: undefined,
      }),
    ]);
    expect(JSON.stringify(telemetry.spans)).not.toContain('secret');
    expect(telemetry.values('gen_ai.client.token.usage').map(({ value, attributes }) => [value, attributes])).toEqual([
      [10, { 'gen_ai.operation.name': 'chat', 'gen_ai.request.model': 'stub-1', 'gen_ai.token.type': 'input' }],
      [2, { 'gen_ai.operation.name': 'chat', 'gen_ai.request.model': 'stub-1', 'gen_ai.token.type': 'output' }],
    ]);
    const [duration] = telemetry.values('gen_ai.client.operation.duration');
    expect(duration?.options.duration).toBe(true);
    expect(duration?.options.buckets?.[0]).toBe(10);
  });

  it('fails the span of a call that fails', async () => {
    const telemetry = new RecordingTelemetry();
    const model = new Stub(
      new Recorder(),
      () => Promise.reject(new TypeError('fetch failed')),
      telemetry.handle('StubModel', 'stub'),
    );
    await expect(model.generate(request)).rejects.toBeInstanceOf(AgentError);
    expect(telemetry.spans[0]?.failure).toEqual({ type: 'TypeError', message: 'fetch failed' });
    expect(telemetry.values('gen_ai.client.operation.duration')[0]?.attributes['error.type']).toBe('TypeError');
  });

  it('records no telemetry while it is off', async () => {
    const telemetry = new RecordingTelemetry(false);
    const model = new Stub(new Recorder(), () => Promise.resolve(reply), telemetry.handle('StubModel', 'stub'));
    expect(await model.generate(request)).toBe(reply);
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });

  it('names no provider unless the model type gives one', () => {
    expect(new Stub(new Recorder(), () => Promise.resolve(reply)).getProvider()).toBeUndefined();
  });
});
