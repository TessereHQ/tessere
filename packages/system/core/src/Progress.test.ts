import { describe, expect, it } from '@jest/globals';
import type { ProgressEvent } from './Progress';
import { matchesEvent, ProgressChannel, ProgressEventForm, ProgressOptions } from './Progress';
import type { IResolver } from './Resolver';

function resolver(value: (context: Readonly<Record<string, unknown>>) => unknown): IResolver {
  return { resolve: (context) => Promise.resolve(value(context)) };
}

function event(name: string, workflow: string, more: Partial<ProgressEvent> = {}): ProgressEvent {
  return {
    name,
    type: 'Agent',
    component: workflow,
    message: `The event ${name}`,
    workflow,
    step: undefined,
    data: { tool: 'shipping-cost', secret: 'x' },
    public: { tool: 'shipping-cost' },
    ...more,
  };
}

// A channel that keeps what it would send, and the forms that failed.
class Recorder extends ProgressChannel {
  readonly sent: [string, unknown][] = [];
  readonly failures: string[] = [];
  open = 0;

  protected opened(): void {
    this.open += 1;
  }

  protected send(name: string, data: unknown): void {
    this.sent.push([name, data]);
  }

  protected formFailed(form: string, name: string, error: unknown): void {
    this.failures.push(`${form} on ${name}: ${(error as Error).message}`);
  }
}

describe('matchesEvent', () => {
  it('matches a name word for word, with a * for any one word', () => {
    expect(matchesEvent('tool.started', 'tool.started')).toBe(true);
    expect(matchesEvent('tool.*', 'tool.completed')).toBe(true);
    expect(matchesEvent('*.failed', 'step.failed')).toBe(true);
    expect(matchesEvent('tool.*', 'tool')).toBe(false);
    expect(matchesEvent('tool.*', 'tool.call.started')).toBe(false);
    expect(matchesEvent('step.*', 'tool.started')).toBe(false);
  });
});

describe('ProgressOptions', () => {
  it('names the events it sends as they are, and those its forms take', () => {
    const options = new ProgressOptions(['tool.*'], undefined, undefined, [
      new ProgressEventForm('status', 'step.started', undefined, undefined),
    ]);
    expect(options.names('tool.started')).toBe(true);
    expect(options.names('step.started')).toBe(true);
    expect(options.names('agent.started')).toBe(false);
    expect(options.sendsAsIs('step.started')).toBe(false);
    expect(options.formsFor('step.started').map((form) => form.getId())).toEqual(['status']);
    expect(options.nested).toBe(false);
    expect(options.nestedText).toBe(false);
    expect(new ProgressOptions(undefined).names('tool.started')).toBe(false);
  });
});

describe('ProgressChannel', () => {
  const values = () => ({ request: { method: 'POST' } });

  it("opens once the call's own run starts, and sends its text, its partial values and its retries", async () => {
    const channel = new Recorder('assistant', new ProgressOptions(undefined), values);
    expect(channel.hasStarted()).toBe(false);
    const nested = channel.started('advisor');
    const own = channel.started('assistant');
    channel.started('assistant');
    expect(channel.hasStarted()).toBe(true);
    channel.text(own, 'It ');
    channel.partial(own, { answer: 'It' });
    channel.retry(own);
    channel.text(nested, 'not sent');
    await channel.drained();
    expect(channel.open).toBe(1);
    expect(nested).toEqual({ id: 'advisor', run: 1 });
    expect(own).toEqual({ id: 'assistant', run: 2 });
    expect(channel.sent).toEqual([
      ['text', { delta: 'It ' }],
      ['partial', { value: { answer: 'It' } }],
      ['retry', {}],
    ]);
  });

  it("sends a nested agent's text only with nestedText, with the agent and its run", async () => {
    const channel = new Recorder('assistant', new ProgressOptions(undefined, false, true), values);
    channel.started('assistant');
    const nested = channel.started('advisor');
    channel.text(nested, 'Use a box.');
    channel.partial(nested, { advice: 'box' });
    channel.retry(nested);
    await channel.drained();
    expect(channel.sent).toEqual([
      ['nested-text', { agent: 'advisor', run: 2, delta: 'Use a box.' }],
      ['nested-partial', { agent: 'advisor', run: 2, value: { advice: 'box' } }],
      ['nested-retry', { agent: 'advisor', run: 2 }],
    ]);
  });

  it('accepts the events it names once the run started, from the call itself unless nested', () => {
    const own = new Recorder('assistant', new ProgressOptions(['tool.*']), values);
    expect(own.accepts('tool.started', { workflowId: 'assistant' })).toBe(false);
    own.started('assistant');
    expect(own.accepts('tool.started', { workflowId: 'assistant' })).toBe(true);
    expect(own.accepts('tool.started', { workflowId: 'advisor' })).toBe(false);
    expect(own.accepts('step.started', { workflowId: 'assistant' })).toBe(false);

    const nested = new Recorder('assistant', new ProgressOptions(['tool.*'], true), values);
    nested.started('assistant');
    expect(nested.accepts('tool.started', { workflowId: 'advisor' })).toBe(true);
    const answerOnly = new Recorder('assistant', undefined, values);
    answerOnly.started('assistant');
    expect(answerOnly.accepts('tool.started', { workflowId: 'assistant' })).toBe(false);
  });

  it('sends an event in its default form, with only its public data', async () => {
    const channel = new Recorder('assistant', new ProgressOptions(['tool.started']), values);
    channel.started('assistant');
    channel.event(event('tool.started', 'assistant', { step: 'ask' }));
    await channel.drained();
    expect(channel.sent).toEqual([
      [
        'tool.started',
        {
          type: 'Agent',
          component: 'assistant',
          workflow: 'assistant',
          step: 'ask',
          message: 'The event tool.started',
          data: { tool: 'shipping-cost' },
        },
      ],
    ]);
  });

  it("sends an event in the first form that takes it and whose condition holds, with all the event's data", async () => {
    const forms = [
      new ProgressEventForm(
        'skipped',
        'tool.*',
        resolver(() => false),
        resolver(() => 'never'),
      ),
      new ProgressEventForm(
        'status',
        'tool.started',
        resolver(({ event: seen }) => (seen as { data: { tool: string } }).data.tool === 'shipping-cost'),
        resolver(({ event: seen, request }) => ({
          secret: (seen as { data: { secret: string } }).data.secret,
          name: (seen as { name: string }).name,
          method: (request as { method: string }).method,
        })),
      ),
      new ProgressEventForm('plain', 'tool.completed', undefined, undefined),
    ];
    const channel = new Recorder('assistant', new ProgressOptions(undefined, false, false, forms), values);
    channel.started('assistant');
    channel.event(event('tool.started', 'assistant'));
    channel.event(event('tool.completed', 'assistant'));
    channel.event(event('tool.started', 'assistant', { data: { tool: 'boxes' } }));
    await channel.drained();
    expect(channel.sent).toEqual([
      ['status', { secret: 'x', name: 'tool.started', method: 'POST' }],
      ['plain', expect.objectContaining({ message: 'The event tool.completed', data: { tool: 'shipping-cost' } })],
    ]);
  });

  it('reports a form whose expression fails, sends nothing for that event, and goes on', async () => {
    const forms = [
      new ProgressEventForm('broken', 'tool.started', undefined, { resolve: () => Promise.reject(new Error('no')) }),
    ];
    const channel = new Recorder('assistant', new ProgressOptions(['tool.completed'], false, false, forms), values);
    channel.started('assistant');
    channel.event(event('tool.started', 'assistant'));
    channel.event(event('tool.completed', 'assistant'));
    await channel.drained();
    expect(channel.failures).toEqual(['broken on tool.started: no']);
    expect(channel.sent.map(([name]) => name)).toEqual(['tool.completed']);
  });

  it('keeps the order of what it sends, and tells the run when nobody listens any more', async () => {
    const forms = [
      new ProgressEventForm('slow', 'tool.started', undefined, {
        resolve: () =>
          new Promise((resolve) =>
            setTimeout(() => {
              resolve('slow');
            }, 10),
          ),
      }),
    ];
    const channel = new Recorder('assistant', new ProgressOptions(undefined, false, false, forms), values);
    const own = channel.started('assistant');
    channel.event(event('tool.started', 'assistant'));
    channel.text(own, 'after');
    await channel.drained();
    expect(channel.sent).toEqual([
      ['slow', 'slow'],
      ['text', { delta: 'after' }],
    ]);
    expect(channel.signal.aborted).toBe(false);
    channel.cancel();
    expect(channel.signal.aborted).toBe(true);
  });
});
