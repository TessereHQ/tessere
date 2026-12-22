import { AsyncLocalStorage } from 'node:async_hooks';
import { connect } from 'node:net';
import { afterEach, describe, expect, it } from '@jest/globals';
import type {
  ExecutionScope,
  ExecutionStarter,
  ExecutionValues,
  IDebugger,
  IEventEmitter,
  IExecutionContext,
  ILogger,
  IProgress,
  ITelemetry,
  ScopeKey,
  Session,
  WorkflowRequest,
  WorkflowResolver,
} from '@tessere/core';
import {
  PROGRESS,
  ProgressEventForm,
  ProgressOptions,
  RecordingDebugger,
  RecordingTelemetry,
  WorkflowParamsError,
} from '@tessere/core';
import { Handler } from './Handler';
import { HttpListener } from './HttpListener';
import { HttpResponder } from './HttpResponder';
import { Route } from './Route';
import { Validator, ValidatorResponder } from './Validator';
import { AgentCall, WorkflowCall } from './WorkflowCall';

const quiet: ILogger = {
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  fatal: () => undefined,
};

type Frame = { values: Map<ScopeKey<unknown>, unknown>; scope: ExecutionScope };

// The runtime's part, as far as a listener that streams needs it: it
// starts executions, and keeps values for the code a listener runs.
class Runtime implements IExecutionContext {
  private readonly storage = new AsyncLocalStorage<Frame>();

  readonly execute: ExecutionStarter = (input, fn) => {
    let values: ExecutionValues = { config: {}, ...input.values, session: { id: 's1' }, vars: {} };
    return this.storage.run({ values: new Map<ScopeKey<unknown>, unknown>(), scope: {} }, () =>
      fn({
        session: { id: 's1' },
        values: () => values,
        set: (name, value) => {
          values = { ...values, [name]: value };
        },
      }),
    );
  };

  session(): Session | undefined {
    return undefined;
  }

  values(): ExecutionValues {
    return { config: {} };
  }

  scope(): ExecutionScope {
    return this.storage.getStore()?.scope ?? {};
  }

  get<T>(key: ScopeKey<T>): T | undefined {
    return this.storage.getStore()?.values.get(key) as T | undefined;
  }

  trace(): undefined {
    return undefined;
  }

  within<T>(scope: ExecutionScope, fn: () => T): T {
    const frame = this.storage.getStore() ?? { values: new Map<ScopeKey<unknown>, unknown>(), scope: {} };
    return this.storage.run({ ...frame, scope: { ...frame.scope, ...scope } }, fn);
  }

  withValue<V, T>(key: ScopeKey<V>, value: V, fn: () => T): T {
    const frame = this.storage.getStore() ?? { values: new Map<ScopeKey<unknown>, unknown>(), scope: {} };
    return this.storage.run({ ...frame, values: new Map(frame.values).set(key, value) }, fn);
  }
}

class Events implements IEventEmitter {
  readonly emitted: { name: string; data: unknown }[] = [];

  emit(name: string, data?: unknown): void {
    this.emitted.push({ name, data });
  }
}

// Reports an event as the runtime's emitter does: to the channel of the
// code running now, if it wants it, with the public part of its data.
function emit(
  runtime: Runtime,
  name: string,
  data: Record<string, unknown>,
  publicPart: Record<string, unknown> = data,
): void {
  const progress = runtime.get(PROGRESS);
  const scope = runtime.scope();
  if (progress?.accepts(name, scope) === true) {
    progress.event({
      name,
      type: 'Agent',
      component: scope.workflowId,
      message: `The event ${name}`,
      workflow: scope.workflowId,
      step: scope.stepId,
      data,
      public: publicPart,
    });
  }
}

// How a test's workflow or agent runs: with the channel it finds, if any.
type Run = (progress: IProgress | undefined, runtime: Runtime, params: WorkflowRequest) => Promise<unknown>;

const running: HttpListener[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((listener) => listener.stop()));
});

async function serve(
  run: Run,
  options: {
    stream?: ProgressOptions | undefined;
    agent?: boolean;
    keepAlive?: number;
    drainTimeout?: number;
    validators?: Validator[];
    telemetry?: ITelemetry;
    debug?: IDebugger;
  } = {},
): Promise<{ url: string; events: Events; listener: HttpListener; warnings: string[] }> {
  const runtime = new Runtime();
  const events = new Events();
  const warnings: string[] = [];
  const listener = new HttpListener(
    'api',
    { port: 0, host: '127.0.0.1', keepAlive: options.keepAlive, drainTimeout: options.drainTimeout },
    {
      ...quiet,
      warn: (message) => {
        warnings.push(message);
      },
    },
    events,
    runtime,
    {
      ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
      ...(options.debug === undefined ? {} : { debug: options.debug }),
    },
  );
  const params = {
    resolve: ({ request }: Record<string, unknown>) => Promise.resolve((request as { body: unknown }).body),
  };
  const stream = 'stream' in options ? options.stream : new ProgressOptions(undefined);
  const call =
    options.agent === false
      ? new WorkflowCall('assistant', { params, stream })
      : new AgentCall('assistant', { params, stream });
  const answer = new HttpResponder({
    id: 'answer',
    body: {
      resolve: ({ agent, workflow }) => Promise.resolve({ answer: agent ?? workflow }),
    },
  });
  const handler = new Handler({
    workflow: call instanceof AgentCall ? undefined : call,
    agent: call instanceof AgentCall ? call : undefined,
    responders: [answer],
    validators: options.validators,
  });
  listener.setRoutes([new Route('ask', 'POST', '/ask', [handler])]);
  const resolve: WorkflowResolver = (id, request) =>
    runtime.within({ workflowId: id, stepId: undefined }, () => run(runtime.get(PROGRESS), runtime, request));
  await listener.start({ workflowResolver: resolve, config: {}, execute: runtime.execute });
  running.push(listener);
  const address = (listener as unknown as { server: { server: { address: () => { port: number } } } }).server.server;
  return { url: `http://127.0.0.1:${address.address().port}/ask`, events, listener, warnings };
}

// `value`, after `ms` milliseconds, on a timer that keeps nothing running.
function delay<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(resolve, ms, value).unref());
}

// Resolves once the listener at `url` refuses connections: its server has
// closed, and waits only for the connections it has. Fastify closes it a
// little after `close` is called, once its hooks have run.
async function refusing(url: string): Promise<void> {
  const { hostname, port } = new URL(url);
  for (;;) {
    const refused = await new Promise<boolean>((resolve) => {
      const socket = connect(Number(port), hostname);
      socket.once('connect', () => {
        socket.destroy();
        resolve(false);
      });
      socket.once('error', () => {
        resolve(true);
      });
    });
    if (refused) {
      return;
    }
    await delay(5, undefined);
  }
}

function ask(url: string, body: unknown, accept = 'text/event-stream', signal?: AbortSignal): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept },
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  });
}

// The events of a stream, in order, with their data parsed.
function eventsOf(text: string): { event: string; data: unknown }[] {
  return text
    .split('\n\n')
    .filter((frame) => frame.startsWith('event: '))
    .map((frame) => {
      const [event, data] = frame.split('\n');
      return { event: event?.slice(7) ?? '', data: JSON.parse(data?.slice(6) ?? 'null') as unknown };
    });
}

// An agent that starts, uses a tool, and writes its answer in two pieces.
const shippingAssistant: Run = (progress, runtime) => {
  const run = progress?.started('assistant');
  emit(runtime, 'tool.started', { tool: 'shipping-cost', secret: 'x' }, { tool: 'shipping-cost' });
  runtime.within({ workflowId: 'shipping-cost' }, () => {
    emit(runtime, 'step.completed', { output: 'x' }, {});
  });
  if (run !== undefined) {
    progress?.partial(run, { answer: 'It costs' });
    progress?.partial(run, { answer: 'It costs €9.50.' });
  }
  return Promise.resolve('It costs €9.50.');
};

describe('a streaming call', () => {
  it('answers a client that asks for events with a stream, ended by the response', async () => {
    const { url, events } = await serve(shippingAssistant, {
      stream: new ProgressOptions(['tool.*']),
    });
    const response = await ask(url, { question: 'How much?' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(eventsOf(await response.text())).toEqual([
      { event: 'start', data: {} },
      {
        event: 'tool.started',
        data: {
          type: 'Agent',
          component: 'assistant',
          workflow: 'assistant',
          message: 'The event tool.started',
          data: { tool: 'shipping-cost' },
        },
      },
      { event: 'partial', data: { value: { answer: 'It costs' } } },
      { event: 'partial', data: { value: { answer: 'It costs €9.50.' } } },
      { event: 'result', data: { status: 200, body: { answer: 'It costs €9.50.' } } },
    ]);
    expect(events.emitted.at(-1)).toMatchObject({
      name: 'request.completed',
      data: { route: 'ask', agent: 'assistant', responder: 'answer', streamed: true, statusCode: 200 },
    });
  });

  it('answers as before a client that does not ask for events, and a call without a Stream block', async () => {
    const { url } = await serve(shippingAssistant);
    const plain = await ask(url, { question: 'How much?' }, 'application/json');
    expect(plain.headers.get('content-type')).toContain('application/json');
    expect(await plain.json()).toEqual({ answer: 'It costs €9.50.' });

    const unstreamed = await serve(shippingAssistant, { stream: undefined });
    const response = await ask(unstreamed.url, { question: 'How much?' });
    expect(await response.json()).toEqual({ answer: 'It costs €9.50.' });
  });

  it('answers with the usual 500, without a stream, when the run rejects its parameters before it starts', async () => {
    const { url, events } = await serve((_progress, _framework, params) =>
      Promise.reject(
        new WorkflowParamsError('assistant', [
          { path: 'question', code: 'required', message: `question is required, not in ${JSON.stringify(params)}` },
        ]),
      ),
    );
    const response = await ask(url, {});
    expect(response.status).toBe(500);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(events.emitted.map(({ name }) => name)).toEqual(['request.received', 'request.failed']);
  });

  it("answers with a validator's response, without a stream or a run, when the request doesn't pass it", async () => {
    let ran = false;
    const asked = new Validator(
      new ValidatorResponder({
        statusCode: 422,
        body: {
          resolve: () => Promise.resolve({ message: 'Ask something' }),
        },
      }),
      {
        id: 'asked',
        condition: { resolve: ({ request }) => Promise.resolve('question' in (request as { body: object }).body) },
      },
    );
    const { url, events } = await serve(
      () => {
        ran = true;
        return Promise.resolve('An answer');
      },
      { validators: [asked] },
    );
    const response = await ask(url, {});
    expect(response.status).toBe(422);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ message: 'Ask something' });
    expect(ran).toBe(false);
    expect(events.emitted.map(({ name }) => name)).toEqual(['request.received', 'request.rejected']);
  });

  it("sends a run's failure after it started as the error response, without details", async () => {
    const { url, events } = await serve((progress) => {
      progress?.started('assistant');
      return Promise.reject(new Error('The database password is wrong'));
    });
    const response = await ask(url, { question: 'How much?' });
    expect(eventsOf(await response.text())).toEqual([
      { event: 'start', data: {} },
      { event: 'error', data: { status: 500, body: { message: 'Internal Server Error' } } },
    ]);
    expect(events.emitted.at(-1)).toMatchObject({ name: 'request.failed', data: { reason: 'agent', streamed: true } });
  });

  it("sends the events of the runs the call's own runs only with nested, and their text only with nestedText", async () => {
    const run: Run = (progress, runtime) => {
      const own = progress?.started('assistant');
      runtime.within({ workflowId: 'advisor' }, () => {
        const nested = progress?.started('advisor');
        emit(runtime, 'tool.completed', { tool: 'boxes' });
        if (nested !== undefined) {
          progress?.text(nested, 'Use a box.');
          progress?.retry(nested);
        }
      });
      if (own !== undefined) {
        progress?.text(own, 'A box.');
      }
      return Promise.resolve('A box.');
    };
    const own = await serve(run, { stream: new ProgressOptions(['tool.completed']) });
    expect(eventsOf(await (await ask(own.url, {})).text()).map(({ event }) => event)).toEqual([
      'start',
      'text',
      'result',
    ]);

    const nested = await serve(run, { stream: new ProgressOptions(['tool.completed'], true, true) });
    expect(eventsOf(await (await ask(nested.url, {})).text())).toEqual([
      { event: 'start', data: {} },
      expect.objectContaining({ event: 'tool.completed' }),
      { event: 'nested-text', data: { agent: 'advisor', run: 2, delta: 'Use a box.' } },
      { event: 'nested-retry', data: { agent: 'advisor', run: 2 } },
      { event: 'text', data: { delta: 'A box.' } },
      { event: 'result', data: { status: 200, body: { answer: 'A box.' } } },
    ]);
  });

  it('sends an event in the form of the first Event block whose condition holds, with all its data', async () => {
    const forms = [
      new ProgressEventForm(
        'other',
        'tool.started',
        { resolve: () => Promise.resolve(false) },
        { resolve: () => Promise.resolve('never') },
      ),
      new ProgressEventForm('status', 'tool.*', undefined, {
        resolve: ({ event, request }) =>
          Promise.resolve({
            text: `Using ${(event as { data: { tool: string } }).data.tool}`,
            secret: (event as { data: { secret: string } }).data.secret,
            method: (request as { method: string }).method,
          }),
      }),
      new ProgressEventForm('failing', 'step.completed', undefined, {
        resolve: () => Promise.reject(new Error('no such field')),
      }),
    ];
    const { url, events } = await serve(shippingAssistant, {
      stream: new ProgressOptions(undefined, true, false, forms),
    });
    expect(eventsOf(await (await ask(url, {})).text()).map(({ event, data }) => [event, data])).toEqual([
      ['start', {}],
      ['status', { text: 'Using shipping-cost', secret: 'x', method: 'POST' }],
      ['partial', { value: { answer: 'It costs' } }],
      ['partial', { value: { answer: 'It costs €9.50.' } }],
      ['result', { status: 200, body: { answer: 'It costs €9.50.' } }],
    ]);
    expect(events.emitted.find(({ name }) => name === 'stream.event.failed')).toEqual({
      name: 'stream.event.failed',
      data: { route: 'ask', form: 'failing', event: 'step.completed', error: 'no such field' },
    });
  });

  it("streams a workflow's run, and sends a comment while nothing happens", async () => {
    const { url } = await serve(
      async (progress) => {
        progress?.started('assistant');
        await new Promise((resolve) => setTimeout(resolve, 60));
        return 'done';
      },
      { agent: false, keepAlive: 10 },
    );
    const text = await (await ask(url, {})).text();
    expect(text).toContain(': keep-alive\n\n');
    expect(eventsOf(text)).toEqual([
      { event: 'start', data: {} },
      { event: 'result', data: { status: 200, body: { answer: 'done' } } },
    ]);
  });

  it('cancels the run when the client goes away, and reports it', async () => {
    let cancelled: (() => void) | undefined;
    const aborted = new Promise<void>((resolve) => (cancelled = resolve));
    const { url, events } = await serve(async (progress) => {
      progress?.started('assistant');
      await new Promise<void>((resolve) => {
        progress?.signal.addEventListener('abort', () => {
          resolve();
        });
      });
      cancelled?.();
      throw new Error('cancelled');
    });
    const client = new AbortController();
    const response = await ask(url, {}, 'text/event-stream', client.signal);
    const reader = response.body?.getReader();
    await reader?.read();
    client.abort();
    await aborted;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events.emitted.at(-1)).toMatchObject({
      name: 'request.cancelled',
      data: { route: 'ask', agent: 'assistant', method: 'POST', path: '/ask' },
    });
  });
});

describe('the spans of a stream (OBS-011)', () => {
  it('ends the span of the responder whose response ends a stream, and of its handler, with the stream', async () => {
    const telemetry = new RecordingTelemetry();
    const debug = new RecordingDebugger();
    debug.pauseAt(({ name }) => name === 'reply');
    const { url } = await serve(shippingAssistant, {
      telemetry: telemetry.handle('HttpListener', 'api'),
      debug: debug.handle('HttpListener', 'api'),
    });
    const response = ask(url, { question: 'How much?' });
    const paused = await debug.nextPause();
    // The response has been given, but not yet sent as the stream's last event.
    const [handler] = telemetry.named('Handler');
    const [answer] = telemetry.named('Responder(answer)');
    expect(answer?.parentSpanId).toBe(handler?.spanId);
    expect(answer?.endTime).toBeUndefined();
    expect(handler?.endTime).toBeUndefined();
    debug.resume(paused);
    const text = await (await response).text();
    expect(eventsOf(text).at(-1)).toMatchObject({ event: 'result' });
    expect(answer?.endTime).toEqual(expect.any(Number));
    expect(handler?.endTime).toBeGreaterThanOrEqual(answer?.endTime ?? Infinity);
  });

  it('captures a response sent as a stream by its type and headers, never reading the stream (OBS-014)', async () => {
    const telemetry = new RecordingTelemetry(true, {
      capture: ['requests'],
      when: 'always',
      headers: ['content-type'],
    });
    const { url } = await serve(shippingAssistant, { telemetry: telemetry.handle('HttpListener', 'api') });
    const text = await (await ask(url, { question: 'How much?' })).text();
    expect(eventsOf(text).at(-1)).toMatchObject({ event: 'result' });

    expect(telemetry.named('HttpListener(api)')[0]?.attributes).toMatchObject({
      'http.request.body.content': '{"question":"How much?"}',
      'http.response.header.content-type': ['text/event-stream; charset=utf-8'],
      'http.response.body.content': '‹stream text/event-stream›',
    });
  });

  it("emits the listener's own events in the request's span, a form's failure among them", async () => {
    const telemetry = new RecordingTelemetry();
    const failing = new ProgressEventForm('failing', 'tool.started', undefined, {
      resolve: () => Promise.reject(new Error('no such field')),
    });
    const { url, events } = await serve(shippingAssistant, {
      stream: new ProgressOptions(['tool.*'], false, false, [failing]),
      telemetry: telemetry.handle('HttpListener', 'api'),
    });
    // The span each event is emitted in, which its record carries.
    const emittedIn: [string, string | undefined][] = [];
    const emit = events.emit.bind(events);
    events.emit = (name, data) => {
      emittedIn.push([name, telemetry.current()?.spanId]);
      emit(name, data);
    };
    await (await ask(url, { question: 'How much?' })).text();
    const request = telemetry.named('HttpListener(api)')[0]?.spanId;
    expect(emittedIn).toEqual([
      ['request.received', request],
      ['stream.event.failed', request],
      ['request.completed', request],
    ]);
  });

  it('ends the span of a responder whose response is not a stream once it is given', async () => {
    const telemetry = new RecordingTelemetry();
    const debug = new RecordingDebugger();
    debug.pauseAt(({ name }) => name === 'reply');
    const { url } = await serve(shippingAssistant, {
      telemetry: telemetry.handle('HttpListener', 'api'),
      debug: debug.handle('HttpListener', 'api'),
    });
    const response = ask(url, { question: 'How much?' }, 'application/json');
    const paused = await debug.nextPause();
    expect(telemetry.named('Responder(answer)')[0]?.endTime).toEqual(expect.any(Number));
    expect(telemetry.named('Handler')[0]?.endTime).toEqual(expect.any(Number));
    debug.resume(paused);
    expect((await response).status).toBe(200);
  });

  it('ends the spans a stream holds when its client goes away while the reply is paused', async () => {
    const telemetry = new RecordingTelemetry();
    const debug = new RecordingDebugger();
    debug.pauseAt(({ name }) => name === 'reply');
    const { url, events, listener } = await serve(shippingAssistant, {
      telemetry: telemetry.handle('HttpListener', 'api'),
      debug: debug.handle('HttpListener', 'api'),
    });
    const leaving = new AbortController();
    await ask(url, { question: 'How much?' }, 'text/event-stream', leaving.signal);
    const paused = await debug.nextPause();
    leaving.abort();
    // The listener forgets the connection once it has seen it close.
    const { connections } = listener as unknown as { connections: Map<unknown, number> };
    while (connections.size > 0) {
      await delay(5, undefined);
    }
    debug.resume(paused);
    while (!events.emitted.some(({ name }) => name === 'request.cancelled')) {
      await delay(5, undefined);
    }
    expect(telemetry.named('Responder(answer)')[0]?.endTime).toEqual(expect.any(Number));
    expect(telemetry.spans.filter(({ endTime }) => endTime === undefined)).toEqual([]);
  });
});

describe('a stream while the listener stops', () => {
  // A run that waits until it is released, after it started, or before.
  function gated(startFirst: boolean): { run: Run; arrived: Promise<void>; release: () => void } {
    let release: () => void = () => undefined;
    let arrive: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run: Run = async (progress) => {
      if (startFirst) {
        progress?.started('assistant');
      }
      arrive();
      await released;
      if (!startFirst) {
        progress?.started('assistant');
      }
      return 'done';
    };
    return { run, arrived, release };
  }

  it('ends the connection of a stream that started before the stop with the stream', async () => {
    const { run, arrived, release } = gated(true);
    const { url, listener, warnings } = await serve(run, { agent: false, drainTimeout: 60_000 });
    const response = await ask(url, {});
    await arrived;
    // The headers went out before the stop, keeping the connection.
    expect(response.headers.get('connection')).toBe('keep-alive');
    const stopped = listener.stop();
    await refusing(url);
    release();
    expect(eventsOf(await response.text()).at(-1)).toEqual({
      event: 'result',
      data: { status: 200, body: { answer: 'done' } },
    });
    expect(await Promise.race([stopped.then(() => 'stopped'), delay(2_000, 'still draining')])).toBe('stopped');
    expect(warnings).toEqual([]);
  });

  it('answers with Connection: close in a stream that starts while the listener stops', async () => {
    const { run, arrived, release } = gated(false);
    const { url, listener, warnings } = await serve(run, { agent: false, drainTimeout: 60_000 });
    const response = ask(url, {});
    await arrived;
    const stopped = listener.stop();
    await refusing(url);
    release();
    const answer = await response;
    expect(answer.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(answer.headers.get('connection')).toBe('close');
    expect(eventsOf(await answer.text()).at(-1)).toEqual({
      event: 'result',
      data: { status: 200, body: { answer: 'done' } },
    });
    expect(await Promise.race([stopped.then(() => 'stopped'), delay(2_000, 'still draining')])).toBe('stopped');
    expect(warnings).toEqual([]);
  });
});
