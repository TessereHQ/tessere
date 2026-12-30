import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { IEventEmitter, LogInput } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';
import type { ModelEvent, ModelRequest } from '@tessere/agent';
import { AnthropicModel, PROVIDER } from '.';

type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown };
type Answer = {
  status?: number;
  content?: Block[];
  stop?: string;
  usage?: Record<string, number>;
  /** How many events are sent before the reply stalls, its connection left open. */
  stallAfter?: number;
  /** Milliseconds between the events. */
  gap?: number;
  /** Keep-alives sent after the first event, `every` milliseconds apart, before the others. */
  keepalive?: { count: number; every: number };
};

// A stand-in for the Messages API: it keeps each request it receives, and
// streams the next answer back as server-sent events.
const received: Record<string, unknown>[] = [];
const answers: Answer[] = [];
let server: Server;
let baseUrl: string;

async function stream(res: ServerResponse, answer: Answer): Promise<void> {
  const events: string[] = [];
  const event = (type: string, data: Record<string, unknown>) =>
    events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const usage = { input_tokens: 10, output_tokens: 0, cache_read_input_tokens: 4, cache_creation_input_tokens: 1 };
  event('message_start', {
    message: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-test',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { ...usage, ...answer.usage },
    },
  });
  (answer.content ?? []).forEach((block, index) => {
    if (block.type === 'text') {
      event('content_block_start', { index, content_block: { type: 'text', text: '' } });
      event('content_block_delta', { index, delta: { type: 'text_delta', text: block.text } });
    } else {
      event('content_block_start', { index, content_block: { ...block, input: {} } });
      event('content_block_delta', {
        index,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
      });
    }
    event('content_block_stop', { index });
  });
  event('message_delta', {
    delta: { stop_reason: answer.stop ?? 'end_turn', stop_sequence: null },
    usage: { output_tokens: 7 },
  });
  event('message_stop', {});
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const [index, line] of events.entries()) {
    if (index === answer.stallAfter) {
      return;
    }
    if (answer.gap !== undefined && index > 0) {
      await sleep(answer.gap);
    }
    res.write(line);
    for (let ping = 0; index === 0 && ping < (answer.keepalive?.count ?? 0); ping++) {
      await sleep(answer.keepalive?.every ?? 0);
      res.write('event: ping\ndata: {"type": "ping"}\n\n');
    }
  }
  res.end();
}

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      received.push({
        path: req.url,
        auth: req.headers.authorization,
        ...(JSON.parse(body) as Record<string, unknown>),
      });
      const answer = answers.shift() ?? {};
      if (answer.status !== undefined) {
        res.writeHead(answer.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Bad request' } }));
        return;
      }
      void stream(res, answer);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  // A reply that stalled leaves its connection open.
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

class Events implements IEventEmitter<ModelEvent> {
  readonly emitted: { name: string; data: unknown }[] = [];
  emit(name: ModelEvent, data?: LogInput): void {
    this.emitted.push({ name, data });
  }
}

function model(config: Partial<ConstructorParameters<typeof AnthropicModel>[2]> = {}, events = new Events()) {
  return new AnthropicModel(
    'claude',
    'Claude',
    { apiKey: 'test-key', model: 'claude-test', baseUrl, retryCount: 0, ...config },
    events,
  );
}

const request: ModelRequest = {
  instructions: 'Be brief.',
  messages: [{ role: 'user', text: 'What does a parcel to Germany cost?' }],
  tools: [
    {
      name: 'shipping-cost',
      description: 'Calculates the cost',
      inputSchema: {
        type: 'object',
        properties: { weight: { type: 'number' }, country: { type: 'string' } },
        required: ['weight', 'country'],
      },
    },
    { name: 'open', description: 'Open input', inputSchema: { type: 'object', properties: { a: {} } } },
  ],
  output: { type: 'object', properties: { answer: { type: 'string', minLength: 1 } }, required: ['answer'] },
};

describe('AnthropicModel', () => {
  it('sends the conversation, the tools and the shape of the answer, and reads the tool calls', async () => {
    received.length = 0;
    answers.push({
      content: [
        { type: 'text', text: 'Let me check.' },
        { type: 'tool_use', id: 'toolu_1', name: 'shipping-cost', input: { weight: 2, country: 'DE' } },
      ],
      stop: 'tool_use',
    });
    const events = new Events();
    const claude = model({ effort: 'medium', maxTokens: 1000 }, events);
    const reply = await claude.generate(request);

    expect(reply).toEqual({
      message: {
        role: 'assistant',
        text: 'Let me check.',
        calls: [{ id: 'toolu_1', name: 'shipping-cost', input: { weight: 2, country: 'DE' } }],
        native: { provider: PROVIDER, value: expect.any(Array) },
      },
      stop: 'tool_calls',
      usage: { input: 15, output: 7, cached: 4 },
    });
    expect(received[0]).toMatchObject({
      path: '/v1/messages',
      auth: 'Bearer test-key',
      model: 'claude-test',
      max_tokens: 1000,
      stream: true,
      cache_control: { type: 'ephemeral' },
      system: [{ type: 'text', text: 'Be brief.', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: 'What does a parcel to Germany cost?' }],
      output_config: {
        effort: 'medium',
        format: {
          type: 'json_schema',
          schema: {
            type: 'object',
            properties: { answer: { type: 'string' } },
            required: ['answer'],
            additionalProperties: false,
          },
        },
      },
      tool_choice: { type: 'auto', disable_parallel_tool_use: false },
    });
    const [strict, open] = received[0]?.tools as Record<string, unknown>[];
    expect(strict).toMatchObject({ name: 'shipping-cost', strict: true });
    expect(open).toEqual({ name: 'open', description: 'Open input', input_schema: request.tools[1]?.inputSchema });
    expect(events.emitted).toMatchObject([
      { name: 'call.completed', data: { model: 'claude-test', stop: 'tool_calls' } },
    ]);
    expect(claude.getModel()).toBe('claude-test');
    expect(claude.getProvider()).toBe('anthropic');
    expect(claude.getConfig().apiKey).toBe('test-key');
  });

  it("replays its own replies unchanged, another model's from their parts, and a turn's tool results together", async () => {
    received.length = 0;
    answers.push({ content: [{ type: 'text', text: '{"answer":"€9.50"}' }] });
    const native = [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'text', text: 'Mine' },
    ];
    await model({ structuredOutput: false }).generate({
      instructions: 'Be brief.',
      output: { type: 'object' },
      tools: [],
      parallelTools: false,
      messages: [
        { role: 'user', text: 'Hi' },
        { role: 'assistant', text: 'Mine', calls: [], native: { provider: PROVIDER, value: native } },
        {
          role: 'assistant',
          text: 'Theirs',
          calls: [{ id: 'c1', name: 't', input: { a: 1 } }],
          native: { provider: 'other', value: 'x' },
        },
        {
          role: 'tool',
          results: [
            { id: 'c1', output: '1', isError: false },
            { id: 'c2', output: 'no', isError: true },
          ],
        },
        { role: 'assistant', text: '', calls: [] },
      ],
    });
    const [sent] = received;
    if (sent === undefined) {
      throw new Error('Nothing was received');
    }
    expect(sent.messages).toEqual([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: native },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Theirs' },
          { type: 'tool_use', id: 'c1', name: 't', input: { a: 1 } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'c1', content: '1', is_error: false },
          { type: 'tool_result', tool_use_id: 'c2', content: 'no', is_error: true },
        ],
      },
      { role: 'assistant', content: [] },
    ]);
    // Without structured output, the shape goes in the instructions.
    expect((sent.system as { text: string }[])[0]?.text).toContain('matching this JSON Schema');
    expect(sent).not.toHaveProperty('output_config');
    expect(sent).not.toHaveProperty('tools');
  });

  it('asks for an answer with a map in its instructions, since structured output takes only closed objects', async () => {
    received.length = 0;
    answers.push({ content: [{ type: 'text', text: '{"stock":{"tea":3}}' }] });
    const output = {
      type: 'object',
      properties: { stock: { type: 'object', properties: {}, additionalProperties: { type: 'number' } } },
      required: ['stock'],
      additionalProperties: false,
    };
    await model({ effort: 'low' }).generate({
      instructions: 'Count the stock.',
      output,
      messages: [{ role: 'user', text: 'Hi' }],
      tools: [],
    });
    const [sent] = received;
    expect(sent?.output_config).toEqual({ effort: 'low' });
    expect((sent?.system as { text: string }[])[0]?.text).toBe(
      `Count the stock.\n\nGive your final answer as JSON only, with no other text, matching this JSON Schema: ${JSON.stringify(output)}`,
    );
  });

  it.each([
    ['refusal', 'refusal'],
    ['max_tokens', 'max_tokens'],
    ['model_context_window_exceeded', 'max_tokens'],
    ['end_turn', 'end'],
  ])('reads the stop reason %s as %s', async (reason, stop) => {
    answers.push({ content: [{ type: 'text', text: 'x' }], stop: reason });
    const reply = await model().generate({ instructions: '', messages: [{ role: 'user', text: 'Hi' }], tools: [] });
    expect(reply.stop).toBe(stop);
  });

  it('sends no system prompt for empty instructions, and reports a call the API rejects', async () => {
    received.length = 0;
    answers.push({ status: 400 });
    const events = new Events();
    await expect(
      model({}, events).generate({ instructions: '', messages: [{ role: 'user', text: 'Hi' }], tools: [] }),
    ).rejects.toMatchObject({ code: 'MODEL_CALL_FAILED' });
    expect(received[0]).not.toHaveProperty('system');
    expect(events.emitted).toMatchObject([{ name: 'call.failed', data: { model: 'claude-test' } }]);
  });

  it('fails a call whose reply stopped because its output did not match the schema', async () => {
    answers.push({
      content: [{ type: 'tool_use', id: 'toolu_1', name: 'shipping-cost', input: { weight: 2 } }],
      stop: 'schema_enforcement_failed',
    });
    const events = new Events();
    await expect(
      model({}, events).generate({ instructions: '', messages: [{ role: 'user', text: 'Hi' }], tools: [] }),
    ).rejects.toMatchObject({
      code: 'MODEL_CALL_FAILED',
      message: "The model 'claude' could not be called: The reply didn't match the schema it was asked for",
    });
    expect(events.emitted).toMatchObject([{ name: 'call.failed', data: { model: 'claude-test' } }]);
    expect(events.emitted).toHaveLength(1);
  });

  it('passes the signal that ends a call', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      model().generate({
        instructions: '',
        messages: [{ role: 'user', text: 'Hi' }],
        tools: [],
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: 'MODEL_CALL_FAILED' });
  });

  it('passes the text of a reply on as it arrives', async () => {
    answers.push({ content: [{ type: 'text', text: '{"answer":"€9.50"}' }] });
    const deltas: string[] = [];
    const reply = await model().generate({
      instructions: '',
      messages: [{ role: 'user', text: 'Hi' }],
      tools: [],
      onText: (delta) => deltas.push(delta),
    });
    expect(deltas.join('')).toBe('{"answer":"€9.50"}');
    expect(reply.message.text).toBe('{"answer":"€9.50"}');
  });

  it('fails a call whose reply stalls after its text began, without trying it again', async () => {
    received.length = 0;
    // message_start, content_block_start and the first text, then nothing.
    answers.push({ content: [{ type: 'text', text: 'Your order is' }], stallAfter: 3 });
    const events = new Events();
    const deltas: string[] = [];
    const start = performance.now();
    await expect(
      model({ timeout: 1000, retryCount: 2 }, events).generate({
        instructions: '',
        messages: [{ role: 'user', text: 'Where is my order?' }],
        tools: [],
        onText: (delta) => deltas.push(delta),
      }),
    ).rejects.toMatchObject({
      code: 'MODEL_CALL_FAILED',
      message: expect.stringContaining('nothing of it came for 1000 ms'),
    });
    expect(performance.now() - start).toBeLessThan(3000);
    expect(deltas.join('')).toBe('Your order is');
    expect(received).toHaveLength(1);
    expect(events.emitted).toMatchObject([{ name: 'call.failed' }]);
  });

  it('tries a reply that stalls before any of its text again', async () => {
    received.length = 0;
    answers.push(
      { content: [{ type: 'text', text: 'Shipped' }], stallAfter: 1 },
      { content: [{ type: 'text', text: 'Shipped' }] },
    );
    const deltas: string[] = [];
    const reply = await model({ timeout: 1000, retryCount: 1 }).generate({
      instructions: '',
      messages: [{ role: 'user', text: 'Where is my order?' }],
      tools: [],
      onText: (delta) => deltas.push(delta),
    });
    expect(reply.message.text).toBe('Shipped');
    expect(deltas.join('')).toBe('Shipped');
    expect(received).toHaveLength(2);
  });

  it('fails a call whose reply stalls on every try that retryCount allows', async () => {
    received.length = 0;
    answers.push({ stallAfter: 1 }, { stallAfter: 1 });
    await expect(
      model({ timeout: 1000, retryCount: 1 }).generate({
        instructions: '',
        messages: [{ role: 'user', text: 'Where is my order?' }],
        tools: [],
      }),
    ).rejects.toMatchObject({ code: 'MODEL_CALL_FAILED', message: expect.stringContaining('stalled') });
    expect(received).toHaveLength(2);
  });

  it("counts the SDK's own retries within retryCount", async () => {
    received.length = 0;
    // The SDK tries again after an error of the server, and the stall that
    // follows leaves no try for another.
    answers.push({ status: 500 }, { stallAfter: 1 }, {});
    await expect(
      model({ timeout: 1000, retryCount: 1 }).generate({
        instructions: '',
        messages: [{ role: 'user', text: 'Where is my order?' }],
        tools: [],
      }),
    ).rejects.toMatchObject({ code: 'MODEL_CALL_FAILED', message: expect.stringContaining('stalled') });
    expect(received).toHaveLength(2);
    answers.length = 0;
  });

  it('takes a reply that sends only keep-alives for longer than the timeout before it goes on', async () => {
    // As a model that thinks long sends nothing else meanwhile: 1.5 s of them.
    answers.push({ content: [{ type: 'text', text: 'Thought' }], keepalive: { count: 15, every: 100 } });
    const reply = await model({ timeout: 500 }).generate({
      instructions: '',
      messages: [{ role: 'user', text: 'Hi' }],
      tools: [],
    });
    expect(reply.message.text).toBe('Thought');
  });

  it('takes a reply that is slow but steady, whatever its whole length', async () => {
    // Six events, 150 ms apart, take longer than the timeout altogether.
    answers.push({ content: [{ type: 'text', text: 'Slowly' }], gap: 150 });
    const reply = await model({ timeout: 500 }).generate({
      instructions: '',
      messages: [{ role: 'user', text: 'Hi' }],
      tools: [],
    });
    expect(reply.message.text).toBe('Slowly');
  });

  it('records each call in a client span named after it, as the script reaches it, with its provider', async () => {
    answers.push({ content: [{ type: 'text', text: 'Hi' }] });
    const telemetry = new RecordingTelemetry();
    const named = new AnthropicModel(
      'claude',
      undefined,
      { apiKey: 'test-key', model: 'claude-test', baseUrl, retryCount: 0 },
      new Events(),
      telemetry.handle('AnthropicModel', 'claude'),
      { file: 'index.tess', importChain: [], line: 6, column: 3 },
    );
    await named.generate({ instructions: '', messages: [{ role: 'user', text: 'Hi' }], tools: [] });
    // A model is reached through a reference, `model = @claude` (OBS-011).
    expect(telemetry.spans).toEqual([
      expect.objectContaining({
        name: 'AnthropicModel(@claude)',
        kind: 'client',
        failure: undefined,
        attributes: expect.objectContaining({
          'tessere.block.type': 'AnthropicModel',
          'tessere.block.id': 'claude',
          'code.file.path': 'index.tess',
          'code.line.number': 7,
          'gen_ai.operation.name': 'chat',
          'gen_ai.provider.name': 'anthropic',
          'gen_ai.request.model': 'claude-test',
        }),
      }),
    ]);
  });

  it('defaults its address to Anthropic', () => {
    const claude = new AnthropicModel('c', undefined, { apiKey: 'k', model: 'm' }, new Events());
    expect(claude.getDescription()).toBeUndefined();
  });
});

describe('prompts (OBS-014)', () => {
  // What the provider answers next: a text, a call of a tool, or a text
  // whose stream fails before it ends.
  const answerText = (text: string) => answers.push({ content: [{ type: 'text', text }] });
  const answerCall = (id: string, name: string, input: unknown) =>
    answers.push({ content: [{ type: 'tool_use', id, name, input }], stop: 'tool_use' });
  const answerBroken = (text: string) => answers.push({ content: [{ type: 'text', text }], stallAfter: 3 });
  // A conversation that has been going on: the user's question, the model's
  // call of a tool, and the tool's result.
  const conversation: ModelRequest = {
    instructions: 'Be brief.',
    messages: [
      { role: 'user', text: 'What does a parcel to Germany cost?' },
      {
        role: 'assistant',
        text: 'Let me check.',
        calls: [{ id: 'call_1', name: 'shipping-cost', input: { weight: 2, country: 'DE' } }],
      },
      { role: 'tool', results: [{ id: 'call_1', output: '{"cost":9.5}', isError: false }] },
    ],
    tools: [],
  };

  function traced(telemetry: RecordingTelemetry, timeout?: number): AnthropicModel {
    return new AnthropicModel(
      'claude',
      undefined,
      {
        apiKey: 'test-key',
        model: 'claude-test',
        baseUrl,
        retryCount: 0,
        ...(timeout === undefined ? {} : { timeout }),
      },
      new Events(),
      telemetry.handle('AnthropicModel', 'claude'),
    );
  }

  // A written attribute, which holds JSON text.
  function written(telemetry: RecordingTelemetry, name: string): unknown {
    const value = telemetry.spans[0]?.attributes[name];
    return typeof value === 'string' ? JSON.parse(value) : value;
  }

  it("captures the call's instructions, the messages it sends and the reply, as OpenTelemetry's conventions give them", async () => {
    answerText('It costs €9.50.');
    const telemetry = new RecordingTelemetry(true, { capture: ['prompts'], when: 'always' });
    await traced(telemetry).generate(conversation);

    expect(written(telemetry, 'gen_ai.system_instructions')).toEqual([{ type: 'text', content: 'Be brief.' }]);
    expect(written(telemetry, 'gen_ai.input.messages')).toEqual([
      { role: 'user', parts: [{ type: 'text', content: 'What does a parcel to Germany cost?' }] },
      {
        role: 'assistant',
        parts: [
          { type: 'text', content: 'Let me check.' },
          { type: 'tool_call', id: 'call_1', name: 'shipping-cost', arguments: { weight: 2, country: 'DE' } },
        ],
      },
      // A tool's output that is JSON is given as the value it holds.
      { role: 'tool', parts: [{ type: 'tool_call_response', id: 'call_1', response: { cost: 9.5 } }] },
    ]);
    expect(written(telemetry, 'gen_ai.output.messages')).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'It costs €9.50.' }], finish_reason: 'stop' },
    ]);
    expect(telemetry.capturesBuilt).toBe(1);
  });

  it('captures a reply that calls a tool, with the arguments its caller shows, masked by its schemas', async () => {
    answerCall('call_2', 'pay', { card: '4111 1111 1111 1111' });
    const telemetry = new RecordingTelemetry(true, { capture: ['prompts'], when: 'always' });
    await traced(telemetry).generate({
      ...conversation,
      instructions: '',
      shown: {
        arguments: (call) => (call.name === 'pay' ? { card: '‹sensitive›' } : call.input),
        result: () => '‹sensitive›',
      },
    });

    // Without instructions, there are none to capture.
    expect(telemetry.spans[0]?.attributes).not.toHaveProperty('gen_ai.system_instructions');
    expect(written(telemetry, 'gen_ai.input.messages')).toEqual([
      expect.anything(),
      expect.anything(),
      { role: 'tool', parts: [{ type: 'tool_call_response', id: 'call_1', response: '‹sensitive›' }] },
    ]);
    expect(written(telemetry, 'gen_ai.output.messages')).toEqual([
      {
        role: 'assistant',
        parts: [{ type: 'tool_call', id: 'call_2', name: 'pay', arguments: { card: '‹sensitive›' } }],
        finish_reason: 'tool_call',
      },
    ]);
    expect(JSON.stringify(telemetry.spans[0]?.attributes)).not.toContain('4111');
  });

  it('cuts a long prompt by its structure, so that what it captures stays valid JSON', async () => {
    answerText('Noted.');
    const telemetry = new RecordingTelemetry(true, { capture: ['prompts'], when: 'always' });
    await traced(telemetry).generate({
      instructions: '',
      messages: [{ role: 'user', text: 'x'.repeat(5000) }],
      tools: [],
    });

    const value = telemetry.spans[0]?.attributes['gen_ai.input.messages'];
    expect(typeof value).toBe('string');
    expect((value as string).length).toBeLessThanOrEqual(4096);
    expect(JSON.parse(value as string)).toEqual([
      { role: 'user', parts: [{ type: 'text', content: expect.stringMatching(/^x+…$/) }] },
    ]);
  });

  it('builds nothing while prompts are not captured, or telemetry is off', async () => {
    answerText('Hi');
    answerText('Hi');
    const other = new RecordingTelemetry(true, { capture: ['params', 'calls'], when: 'always' });
    await traced(other).generate(conversation);
    const off = new RecordingTelemetry(false, { capture: ['prompts'], when: 'always' });
    await traced(off).generate(conversation);

    for (const telemetry of [other, off]) {
      expect(telemetry.captureCalls).toBe(0);
      expect(telemetry.capturesBuilt).toBe(0);
    }
    expect(Object.keys(other.spans[0]?.attributes ?? {}).filter((name) => name.includes('messages'))).toEqual([]);
  });

  it('under failed, captures a call that failed in its stream without a reply, and builds nothing for one that succeeded', async () => {
    answerText('Hi');
    const telemetry = new RecordingTelemetry(true, { capture: ['prompts'], when: 'failed' });
    await traced(telemetry).generate(conversation);
    expect(telemetry.captureCalls).toBe(1);
    expect(telemetry.capturesBuilt).toBe(0);
    expect(telemetry.spans[0]?.captured).toEqual([]);

    // Some of the reply's text arrives before the stream fails: nothing reads
    // the stream for telemetry, so the span holds no reply.
    answerBroken('It costs');
    await expect(traced(telemetry, 300).generate(conversation)).rejects.toMatchObject({
      code: 'MODEL_CALL_FAILED',
    });
    const [, failed] = telemetry.spans;
    expect(failed?.failure).toBeDefined();
    expect(
      Object.keys(failed?.attributes ?? {}).filter(
        (name) =>
          name.startsWith('gen_ai.') &&
          name !== 'gen_ai.operation.name' &&
          name !== 'gen_ai.provider.name' &&
          name !== 'gen_ai.request.model',
      ),
    ).toEqual(['gen_ai.system_instructions', 'gen_ai.input.messages']);
    expect(telemetry.capturesBuilt).toBe(1);
  });
});
