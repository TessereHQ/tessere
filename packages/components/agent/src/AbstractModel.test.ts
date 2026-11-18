import { describe, expect, it } from '@jest/globals';
import type { IEventEmitter, LogInput } from '@tessere/core';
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
  ) {
    super('stub', 'A stand-in', events);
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
