import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { IEventEmitter, LogInput } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';
import type { ModelEvent, ModelRequest } from '@tessere/agent';
import { OpenAIModel, PROVIDER } from '.';

type Answer = {
  status?: number;
  output?: unknown[];
  incomplete?: string;
  usage?: boolean;
  /** A response that ends as failed or cancelled, with the error's message, if any. */
  ended?: 'failed' | 'cancelled';
  error?: string;
  /** How many events are sent before the reply stalls, its connection left open. */
  stallAfter?: number;
  /** Milliseconds between the events. */
  gap?: number;
  /** Keep-alives sent after the first event, `every` milliseconds apart, before the others. */
  keepalive?: { count: number; every: number };
};

// Sends a response as the Responses API streams it: its output items one by
// one, the text of each message in two parts, then the response itself, in
// the event of its status. It may stall after some of them, or wait between
// them.
async function streamResponse(
  res: ServerResponse,
  response: { status: string; output: unknown[] } & Record<string, unknown>,
  { stallAfter, gap, keepalive }: Answer,
): Promise<void> {
  const events: string[] = [];
  const send = (type: string, data: Record<string, unknown>) => {
    events.push(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: events.length, ...data })}\n\n`);
  };
  send('response.created', { response: { ...response, status: 'in_progress', output: [] } });
  response.output.forEach((output, index) => {
    const item = output as { type: string; id?: string; content?: { type: string; text?: string }[] };
    if (item.type !== 'message') {
      send('response.output_item.added', { output_index: index, item });
      send('response.output_item.done', { output_index: index, item });
      return;
    }
    send('response.output_item.added', { output_index: index, item: { ...item, status: 'in_progress', content: [] } });
    (item.content ?? []).forEach((part, content) => {
      const at = { output_index: index, content_index: content, item_id: item.id };
      if (part.type !== 'output_text') {
        send('response.content_part.added', { ...at, part });
        send('response.content_part.done', { ...at, part });
        return;
      }
      const text = part.text ?? '';
      send('response.content_part.added', { ...at, part: { ...part, text: '' } });
      for (const delta of [text.slice(0, 4), text.slice(4)].filter((piece) => piece !== '')) {
        send('response.output_text.delta', { ...at, delta, logprobs: [] });
      }
      send('response.output_text.done', { ...at, text, logprobs: [] });
      send('response.content_part.done', { ...at, part });
    });
    send('response.output_item.done', { output_index: index, item });
  });
  // The API has no event of its own for a cancelled response, so the SDK
  // gives it as it gives a failed one.
  const ending: Record<string, string> = {
    incomplete: 'response.incomplete',
    failed: 'response.failed',
    cancelled: 'response.failed',
  };
  send(ending[response.status] ?? 'response.completed', { response });
  for (const [index, line] of events.entries()) {
    if (index === stallAfter) {
      return;
    }
    if (gap !== undefined && index > 0) {
      await sleep(gap);
    }
    res.write(line);
    for (let ping = 0; index === 0 && ping < (keepalive?.count ?? 0); ping++) {
      await sleep(keepalive?.every ?? 0);
      res.write(': keepalive\n\n');
    }
  }
  res.end();
}

// A stand-in for the Responses API: it keeps each request it receives, and
// answers with the next response.
const received: Record<string, unknown>[] = [];
const answers: Answer[] = [];
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      received.push({
        path: req.url,
        auth: req.headers.authorization,
        organization: req.headers['openai-organization'],
        ...(JSON.parse(body) as Record<string, unknown>),
      });
      // The API rejects what it does not know, such as the parsed forms the
      // SDK adds to the output it gives back.
      if (/"parsed(_arguments)?"/.test(body)) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: { message: "Unknown parameter: 'parsed_arguments'.", type: 'invalid_request_error' },
          }),
        );
        return;
      }
      const answer = answers.shift() ?? {};
      if (answer.status !== undefined) {
        res.writeHead(answer.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Bad request', type: 'invalid_request_error' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      void streamResponse(
        res,
        {
          id: 'resp_1',
          object: 'response',
          created_at: 0,
          model: 'gpt-test',
          status: answer.ended ?? (answer.incomplete === undefined ? 'completed' : 'incomplete'),
          incomplete_details: answer.incomplete === undefined ? null : { reason: answer.incomplete },
          error: answer.error === undefined ? null : { code: 'server_error', message: answer.error },
          output: answer.output ?? [],
          ...(answer.usage === false
            ? {}
            : {
                usage: {
                  input_tokens: 12,
                  input_tokens_details: { cached_tokens: 5 },
                  output_tokens: 3,
                  output_tokens_details: { reasoning_tokens: 0 },
                  total_tokens: 15,
                },
              }),
        },
        answer,
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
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

function model(config: Partial<ConstructorParameters<typeof OpenAIModel>[2]> = {}, events = new Events()) {
  return new OpenAIModel(
    'gpt',
    'GPT',
    { apiKey: 'test-key', model: 'gpt-test', baseUrl, retryCount: 0, ...config },
    events,
  );
}

const message = (text: string) => ({
  type: 'message',
  id: 'msg_1',
  role: 'assistant',
  status: 'completed',
  content: [{ type: 'output_text', text, annotations: [] }],
});

describe('OpenAIModel', () => {
  it('sends the whole conversation, the tools and the shape of the answer, and reads the tool calls', async () => {
    received.length = 0;
    const call = {
      type: 'function_call',
      id: 'fc_1',
      call_id: 'call_1',
      name: 'shipping-cost',
      arguments: '{"weight":2}',
    };
    answers.push({ output: [{ type: 'reasoning', id: 'rs_1', summary: [] }, call] });
    const events = new Events();
    const request: ModelRequest = {
      instructions: 'Be brief.',
      messages: [{ role: 'user', text: 'What does it cost?' }],
      tools: [
        {
          name: 'shipping-cost',
          description: 'Calculates the cost',
          inputSchema: { type: 'object', properties: { weight: { type: 'number' } }, required: ['weight'] },
        },
        { name: 'open', description: 'Optional input', inputSchema: { type: 'object', properties: { a: {} } } },
      ],
      output: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
    };
    const gpt = model({ effort: 'low', organization: 'org-test', maxTokens: 500 }, events);
    const reply = await gpt.generate(request);

    expect(reply).toEqual({
      message: {
        role: 'assistant',
        text: '',
        calls: [{ id: 'call_1', name: 'shipping-cost', input: { weight: 2 } }],
        native: { provider: PROVIDER, value: expect.any(Array) },
      },
      stop: 'tool_calls',
      usage: { input: 12, output: 3, cached: 5 },
    });
    expect(received[0]).toMatchObject({
      path: '/v1/responses',
      auth: 'Bearer test-key',
      organization: 'org-test',
      model: 'gpt-test',
      instructions: 'Be brief.',
      input: [{ role: 'user', content: 'What does it cost?' }],
      max_output_tokens: 500,
      store: false,
      include: ['reasoning.encrypted_content'],
      reasoning: { effort: 'low' },
      parallel_tool_calls: true,
      text: { format: { type: 'json_schema', name: 'answer', strict: true } },
    });
    const [strict, open] = received[0]?.tools as Record<string, unknown>[];
    expect(strict).toMatchObject({ type: 'function', name: 'shipping-cost', strict: true });
    expect(open).toMatchObject({ name: 'open', strict: false, parameters: { type: 'object', properties: { a: {} } } });
    expect(events.emitted).toMatchObject([{ name: 'call.completed', data: { model: 'gpt-test', stop: 'tool_calls' } }]);
    expect(gpt.getModel()).toBe('gpt-test');
    expect(gpt.getProvider()).toBe('openai');
    expect(gpt.getConfig().organization).toBe('org-test');
  });

  it("replays its own output items, another model's replies from their parts, and tool results", async () => {
    received.length = 0;
    answers.push({ output: [message('{"answer":"€9.50"}')] });
    const own = [{ type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'enc' }];
    const reply = await model({ structuredOutput: false }).generate({
      instructions: 'Be brief.',
      output: { type: 'object' },
      tools: [{ name: 't', description: '', inputSchema: { type: 'object' } }],
      parallelTools: false,
      messages: [
        { role: 'user', text: 'Hi' },
        { role: 'assistant', text: '', calls: [], native: { provider: PROVIDER, value: own } },
        { role: 'assistant', text: 'Theirs', calls: [{ id: 'c1', name: 't', input: { a: 1 } }] },
        { role: 'tool', results: [{ id: 'c1', output: '1', isError: false }] },
        { role: 'assistant', text: '', calls: [] },
      ],
    });
    expect(reply.message.text).toBe('{"answer":"€9.50"}');
    expect(reply.stop).toBe('end');
    const [sent] = received;
    if (sent === undefined) {
      throw new Error('Nothing was received');
    }
    expect(sent.input).toEqual([
      { role: 'user', content: 'Hi' },
      ...own,
      { role: 'assistant', content: 'Theirs' },
      { type: 'function_call', call_id: 'c1', name: 't', arguments: '{"a":1}' },
      { type: 'function_call_output', call_id: 'c1', output: '1' },
    ]);
    expect(sent.instructions).toContain('matching this JSON Schema');
    expect(sent).not.toHaveProperty('text');
    expect(sent.parallel_tool_calls).toBe(false);
  });

  it('asks for an answer with a map as structured output without strict mode, its keys left free', async () => {
    received.length = 0;
    answers.push({ output: [message('{"stock":{"tea":3}}')] });
    const stock = { type: 'object', properties: {}, additionalProperties: { type: 'number' } };
    await model().generate({
      instructions: 'Count the stock.',
      output: { type: 'object', properties: { stock }, required: ['stock'], additionalProperties: false },
      messages: [{ role: 'user', text: 'Hi' }],
      tools: [],
    });
    expect(received[0]).toMatchObject({
      instructions: 'Count the stock.',
      text: {
        format: {
          type: 'json_schema',
          name: 'answer',
          strict: false,
          schema: { type: 'object', properties: { stock }, required: ['stock'], additionalProperties: false },
        },
      },
    });
  });

  it('reads a refusal, a reply cut off, and arguments that are not JSON', async () => {
    answers.push({
      output: [
        {
          type: 'message',
          id: 'm',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'refusal', refusal: 'No' }],
        },
      ],
    });
    const ask = () => model().generate({ instructions: '', messages: [{ role: 'user', text: 'Hi' }], tools: [] });
    expect((await ask()).stop).toBe('refusal');
    answers.push({ output: [message('partial')], incomplete: 'max_output_tokens', usage: false });
    const truncated = await ask();
    expect(truncated.stop).toBe('max_tokens');
    expect(truncated.usage).toEqual({ input: 0, output: 0, cached: 0 });
    answers.push({ output: [{ type: 'function_call', id: 'f', call_id: 'c', name: 't', arguments: 'nope' }] });
    expect((await ask()).message.calls).toEqual([{ id: 'c', name: 't', input: {} }]);
  });

  it("fails a call whose response fails, before any text or after part of it, with the provider's message", async () => {
    for (const output of [[], [message('Your order is')]]) {
      answers.push({ output, ended: 'failed', error: 'The server had an error while processing your request.' });
      const events = new Events();
      const deltas: string[] = [];
      await expect(
        model({}, events).generate({
          instructions: '',
          messages: [{ role: 'user', text: 'Where is my order?' }],
          tools: [],
          onText: (delta) => deltas.push(delta),
        }),
      ).rejects.toMatchObject({
        code: 'MODEL_CALL_FAILED',
        message: expect.stringContaining('The server had an error while processing your request.'),
      });
      expect(events.emitted).toEqual([
        { name: 'call.failed', data: expect.objectContaining({ model: 'gpt-test', error: expect.any(String) }) },
      ]);
      expect(deltas.join('')).toBe(output.length === 0 ? '' : 'Your order is');
    }
  });

  it('fails a call whose response is cancelled, or stopped for a reason that is not its length or the filter', async () => {
    const ask = (events: Events) =>
      model({}, events).generate({ instructions: '', messages: [{ role: 'user', text: 'Hi' }], tools: [] });
    for (const [answer, reason] of [
      [{ output: [message('Your order is')], ended: 'cancelled' }, 'The response ended as cancelled'],
      [{ output: [message('Your order is')], incomplete: 'max_messages' }, 'The response is incomplete: max_messages'],
      [{ output: [message('Your order is')], incomplete: 'steered' }, 'The response is incomplete: steered'],
    ] satisfies [Answer, string][]) {
      answers.push(answer);
      const events = new Events();
      await expect(ask(events)).rejects.toMatchObject({
        code: 'MODEL_CALL_FAILED',
        message: expect.stringContaining(reason),
      });
      expect(events.emitted).toMatchObject([{ name: 'call.failed' }]);
    }
  });

  it('reads a reply the content filter stopped as a refusal', async () => {
    answers.push({ output: [message('Your order is')], incomplete: 'content_filter' });
    const events = new Events();
    const reply = await model({}, events).generate({
      instructions: '',
      messages: [{ role: 'user', text: 'Hi' }],
      tools: [],
    });
    expect(reply.stop).toBe('refusal');
    expect(reply.message.text).toBe('Your order is');
    expect(events.emitted).toMatchObject([{ name: 'call.completed', data: { stop: 'refusal' } }]);
  });

  it('sends no instructions when there are none, and reports a call the API rejects', async () => {
    received.length = 0;
    answers.push({ status: 400 });
    const events = new Events();
    const controller = new AbortController();
    await expect(
      model({}, events).generate({
        instructions: '',
        messages: [{ role: 'user', text: 'Hi' }],
        tools: [],
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: 'MODEL_CALL_FAILED' });
    expect(received[0]).not.toHaveProperty('instructions');
    expect(events.emitted).toMatchObject([{ name: 'call.failed' }]);
  });

  it('streams the reply, and passes its text on as it arrives', async () => {
    received.length = 0;
    answers.push({ output: [message('{"answer":"€9.50"}')] });
    const deltas: string[] = [];
    const reply = await model().generate({
      instructions: '',
      messages: [{ role: 'user', text: 'Hi' }],
      tools: [],
      onText: (delta) => deltas.push(delta),
    });
    expect(deltas).toEqual(['{"an', 'swer":"€9.50"}']);
    expect(reply.message.text).toBe('{"answer":"€9.50"}');
    expect(received[0]).toMatchObject({ stream: true });
  });

  it('sends back its own output as the API wrote it, without the forms the SDK parsed', async () => {
    received.length = 0;
    const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'cost', arguments: '{"weight":2}' };
    answers.push({ output: [call, message('{"answer":"€9.50"}')] }, { output: [message('{"answer":"Done"}')] });
    // A tool whose schema qualifies for strict mode, for which the SDK parses
    // the arguments, and a structured answer, which it parses too.
    const tools = [
      {
        name: 'cost',
        description: 'The cost',
        inputSchema: { type: 'object', properties: { weight: { type: 'number' } }, required: ['weight'] },
      },
    ];
    const output = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] };
    const first = await model().generate({ instructions: '', messages: [{ role: 'user', text: 'Hi' }], tools, output });
    const second = await model().generate({
      instructions: '',
      messages: [{ role: 'user', text: 'Hi' }, first.message, { role: 'user', text: 'And?' }],
      tools,
      output,
    });
    expect(second.message.text).toBe('{"answer":"Done"}');
    expect(JSON.stringify(received[1])).not.toMatch(/"parsed(_arguments)?"/);
    expect((received[1] as { input: unknown[] }).input[1]).toEqual(call);
  });

  it('fails a call whose reply stalls after its text began, without trying it again', async () => {
    received.length = 0;
    // The response, its message, its part and the first piece of text, then nothing.
    answers.push({ output: [message('Your order is')], stallAfter: 4 });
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
    expect(deltas.join('')).toBe('Your');
    expect(received).toHaveLength(1);
    expect(events.emitted).toMatchObject([{ name: 'call.failed' }]);
  });

  it('tries a reply that stalls before any of its text again', async () => {
    received.length = 0;
    answers.push({ output: [message('Shipped')], stallAfter: 1 }, { output: [message('Shipped')] });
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
    answers.push({ output: [message('Thought')], keepalive: { count: 15, every: 100 } });
    const reply = await model({ timeout: 500 }).generate({
      instructions: '',
      messages: [{ role: 'user', text: 'Hi' }],
      tools: [],
    });
    expect(reply.message.text).toBe('Thought');
  });

  it('takes a reply that is slow but steady, whatever its whole length', async () => {
    // Nine events, 150 ms apart, take longer than the timeout altogether.
    answers.push({ output: [message('Slowly')], gap: 150 });
    const reply = await model({ timeout: 500 }).generate({
      instructions: '',
      messages: [{ role: 'user', text: 'Hi' }],
      tools: [],
    });
    expect(reply.message.text).toBe('Slowly');
  });

  it('records each call in a client span named after it, as the script reaches it, with its provider', async () => {
    answers.push({ output: [message('Hi')] });
    const telemetry = new RecordingTelemetry();
    const named = new OpenAIModel(
      'gpt',
      undefined,
      { apiKey: 'test-key', model: 'gpt-test', baseUrl, retryCount: 0 },
      new Events(),
      telemetry.handle('OpenAIModel', 'gpt'),
      { file: 'index.tess', importChain: [], line: 6, column: 3 },
    );
    await named.generate({ instructions: '', messages: [{ role: 'user', text: 'Hi' }], tools: [] });
    // A model is reached through a reference, `model = @gpt` (OBS-011).
    expect(telemetry.spans).toEqual([
      expect.objectContaining({
        name: 'OpenAIModel(@gpt)',
        kind: 'client',
        failure: undefined,
        attributes: expect.objectContaining({
          'tessere.block.type': 'OpenAIModel',
          'tessere.block.id': 'gpt',
          'code.file.path': 'index.tess',
          'code.line.number': 7,
          'gen_ai.operation.name': 'chat',
          'gen_ai.provider.name': 'openai',
          'gen_ai.request.model': 'gpt-test',
        }),
      }),
    ]);
  });

  it('defaults its address to OpenAI', () => {
    expect(new OpenAIModel('g', undefined, { apiKey: 'k', model: 'm' }, new Events()).getDescription()).toBeUndefined();
  });
});

describe('prompts (OBS-014)', () => {
  // What the provider answers next: a text, a call of a tool, or a text
  // whose stream fails before it ends.
  const answerText = (text: string) => answers.push({ output: [message(text)] });
  const answerCall = (id: string, name: string, input: unknown) =>
    answers.push({
      output: [
        { type: 'function_call', id: 'fc_2', call_id: id, name, arguments: JSON.stringify(input), status: 'completed' },
      ],
    });
  const answerBroken = (text: string) =>
    answers.push({
      output: [message(text)],
      ended: 'failed',
      error: 'The server had an error while processing your request.',
    });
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

  function traced(telemetry: RecordingTelemetry, timeout?: number): OpenAIModel {
    return new OpenAIModel(
      'gpt',
      undefined,
      { apiKey: 'test-key', model: 'gpt-test', baseUrl, retryCount: 0, ...(timeout === undefined ? {} : { timeout }) },
      new Events(),
      telemetry.handle('OpenAIModel', 'gpt'),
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
    await expect(traced(telemetry, undefined).generate(conversation)).rejects.toMatchObject({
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
