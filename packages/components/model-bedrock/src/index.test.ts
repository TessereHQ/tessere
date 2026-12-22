import { createServer } from 'node:http2';
import type { Http2Server, Http2ServerRequest, Http2ServerResponse, ServerHttp2Session } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { crc32 } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { IEventEmitter, LogInput } from '@tessere/core';
import { RecordingTelemetry } from '@tessere/core';
import type { ModelEvent, ModelRequest } from '@tessere/agent';
import { BedrockModel, PROVIDER } from '.';

type Event = [type: string, data: Record<string, unknown>];
type Answer = { status?: number; delay?: number; events?: Event[]; exception?: string };

// One message of an AWS event stream: a prelude with the lengths and its
// checksum, string headers, a JSON payload, and the message's checksum.
function frame(headers: Record<string, string>, payload: unknown): Buffer {
  const encoded = Buffer.concat(
    Object.entries(headers).map(([name, value]) => {
      const key = Buffer.from(name);
      const text = Buffer.from(value);
      const header = Buffer.alloc(4 + key.length + text.length);
      header.writeUInt8(key.length, 0);
      key.copy(header, 1);
      header.writeUInt8(7, 1 + key.length);
      header.writeUInt16BE(text.length, 2 + key.length);
      text.copy(header, 4 + key.length);
      return header;
    }),
  );
  const body = Buffer.from(JSON.stringify(payload));
  const prelude = Buffer.alloc(12);
  prelude.writeUInt32BE(16 + encoded.length + body.length, 0);
  prelude.writeUInt32BE(encoded.length, 4);
  prelude.writeUInt32BE(crc32(prelude.subarray(0, 8)), 8);
  const message = Buffer.concat([prelude, encoded, body]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(message), 0);
  return Buffer.concat([message, checksum]);
}

const event = ([type, data]: Event) =>
  frame({ ':event-type': type, ':content-type': 'application/json', ':message-type': 'event' }, data);

// The events of a reply made of text blocks and tool calls.
function reply(
  blocks: ({ text: string } | { toolUse: { toolUseId: string; name: string; input: unknown } })[],
  stopReason = 'end_turn',
): Event[] {
  return [
    ['messageStart', { role: 'assistant' }],
    ...blocks.flatMap((block, contentBlockIndex): Event[] =>
      'text' in block
        ? [
            ['contentBlockDelta', { contentBlockIndex, delta: { text: block.text } }],
            ['contentBlockStop', { contentBlockIndex }],
          ]
        : [
            [
              'contentBlockStart',
              {
                contentBlockIndex,
                start: { toolUse: { toolUseId: block.toolUse.toolUseId, name: block.toolUse.name } },
              },
            ],
            [
              'contentBlockDelta',
              { contentBlockIndex, delta: { toolUse: { input: JSON.stringify(block.toolUse.input) } } },
            ],
            ['contentBlockStop', { contentBlockIndex }],
          ],
    ),
    ['messageStop', { stopReason }],
    [
      'metadata',
      {
        usage: { inputTokens: 10, outputTokens: 7, totalTokens: 22, cacheReadInputTokens: 4, cacheWriteInputTokens: 1 },
        metrics: { latencyMs: 5 },
      },
    ],
  ];
}

// A stand-in for the Converse API: it keeps each request it receives, and
// streams the next answer back as an AWS event stream. The SDK calls it over
// HTTP/2, as it does Bedrock.
const received: Record<string, unknown>[] = [];
const answers: Answer[] = [];
const sessions = new Set<ServerHttp2Session>();
let server: Http2Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((req: Http2ServerRequest, res: Http2ServerResponse) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      received.push({
        path: req.url,
        auth: req.headers.authorization,
        ...(JSON.parse(body) as Record<string, unknown>),
      });
      const answer = answers.shift() ?? { events: reply([{ text: 'x' }]) };
      setTimeout(() => {
        if (answer.status !== undefined) {
          res.writeHead(answer.status, {
            'content-type': 'application/json',
            'x-amzn-errortype': 'ValidationException',
          });
          res.end(JSON.stringify({ message: 'Bad request' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/vnd.amazon.eventstream' });
        for (const each of answer.events ?? []) {
          res.write(event(each));
        }
        if (answer.exception !== undefined) {
          res.write(
            frame(
              {
                ':exception-type': answer.exception,
                ':content-type': 'application/json',
                ':message-type': 'exception',
              },
              { message: 'Slow down' },
            ),
          );
        }
        res.end();
      }, answer.delay ?? 0);
    });
  });
  server.on('session', (session: ServerHttp2Session) => {
    sessions.add(session);
    session.on('close', () => sessions.delete(session));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const session of sessions) {
    session.destroy();
  }
  await new Promise((resolve) => server.close(resolve));
});

class Events implements IEventEmitter<ModelEvent> {
  readonly emitted: { name: string; data: unknown }[] = [];
  emit(name: ModelEvent, data?: LogInput): void {
    this.emitted.push({ name, data });
  }
}

function model(config: Partial<ConstructorParameters<typeof BedrockModel>[2]> = {}, events = new Events()) {
  return new BedrockModel(
    'bedrock',
    'Bedrock',
    {
      region: 'us-east-1',
      model: 'anthropic.claude-test',
      baseUrl,
      retryCount: 0,
      ...(config.accessKeyId === undefined ? { apiKey: 'test-key' } : {}),
      ...config,
    },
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

const hi = { instructions: '', messages: [{ role: 'user' as const, text: 'Hi' }], tools: [] };

describe('BedrockModel', () => {
  it('sends the conversation, the tools and the shape of the answer, and reads the tool calls', async () => {
    received.length = 0;
    answers.push({
      events: reply(
        [
          { text: 'Let me check.' },
          { toolUse: { toolUseId: 'tool_1', name: 'shipping-cost', input: { weight: 2, country: 'DE' } } },
        ],
        'tool_use',
      ),
    });
    const events = new Events();
    const bedrock = model({ effort: 'medium', maxTokens: 1000 }, events);
    const result = await bedrock.generate(request);

    expect(result).toEqual({
      message: {
        role: 'assistant',
        text: 'Let me check.',
        calls: [{ id: 'tool_1', name: 'shipping-cost', input: { weight: 2, country: 'DE' } }],
        native: { provider: PROVIDER, value: expect.any(Array) },
      },
      stop: 'tool_calls',
      usage: { input: 15, output: 7, cached: 4 },
    });
    expect(received[0]).toMatchObject({
      path: '/model/anthropic.claude-test/converse-stream',
      auth: 'Bearer test-key',
      inferenceConfig: { maxTokens: 1000 },
      system: [{ text: 'Be brief.' }, { cachePoint: { type: 'default' } }],
      messages: [
        {
          role: 'user',
          content: [{ text: 'What does a parcel to Germany cost?' }, { cachePoint: { type: 'default' } }],
        },
      ],
      outputConfig: {
        effort: 'medium',
        textFormat: { type: 'json_schema', structure: { jsonSchema: { name: 'answer' } } },
      },
    });
    const { outputConfig, toolConfig } = received[0] as {
      outputConfig: { textFormat: { structure: { jsonSchema: { schema: string } } } };
      toolConfig: Record<string, unknown> & { tools: { toolSpec: Record<string, unknown> }[] };
    };
    expect(JSON.parse(outputConfig.textFormat.structure.jsonSchema.schema)).toEqual({
      type: 'object',
      properties: { answer: { type: 'string' } },
      required: ['answer'],
      additionalProperties: false,
    });
    expect(toolConfig).not.toHaveProperty('toolChoice');
    const [strict, open] = toolConfig.tools;
    expect(strict?.toolSpec).toMatchObject({ name: 'shipping-cost', strict: true });
    expect(open?.toolSpec).toEqual({
      name: 'open',
      description: 'Open input',
      inputSchema: { json: request.tools[1]?.inputSchema },
    });
    expect(events.emitted).toMatchObject([
      { name: 'call.completed', data: { model: 'anthropic.claude-test', stop: 'tool_calls' } },
    ]);
    expect(bedrock.getModel()).toBe('anthropic.claude-test');
    expect(bedrock.getProvider()).toBe('aws.bedrock');
    expect(bedrock.getConfig().region).toBe('us-east-1');
  });

  it("replays its own replies unchanged, another model's from their parts, and a turn's tool results together", async () => {
    received.length = 0;
    const native = [{ reasoningContent: { reasoningText: { text: 'Hmm', signature: 'sig' } } }, { text: 'Mine' }];
    await model({ structuredOutput: false, promptCaching: false }).generate({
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
      { role: 'user', content: [{ text: 'Hi' }] },
      { role: 'assistant', content: native },
      {
        role: 'assistant',
        content: [{ text: 'Theirs' }, { toolUse: { toolUseId: 'c1', name: 't', input: { a: 1 } } }],
      },
      {
        role: 'user',
        content: [
          { toolResult: { toolUseId: 'c1', content: [{ text: '1' }] } },
          { toolResult: { toolUseId: 'c2', content: [{ text: 'no' }], status: 'error' } },
        ],
      },
      { role: 'assistant', content: [] },
    ]);
    // Without structured output, the shape goes in the instructions; without
    // caching, there are no cache points.
    const system = sent.system as { text: string }[];
    expect(system).toHaveLength(1);
    expect(system[0]?.text).toContain('matching this JSON Schema');
    expect(sent).not.toHaveProperty('outputConfig');
    expect(sent).not.toHaveProperty('toolConfig');
  });

  it('asks for an answer with a map in its instructions, since structured output takes only closed objects', async () => {
    received.length = 0;
    answers.push({ events: reply([{ text: '{"stock":{"tea":3}}' }]) });
    const output = {
      type: 'object',
      properties: { stock: { type: 'object', properties: { tea: { type: 'number' } }, additionalProperties: true } },
      required: ['stock'],
      additionalProperties: false,
    };
    await model({ promptCaching: false }).generate({ ...hi, instructions: 'Count the stock.', output });
    const [sent] = received;
    expect(sent).not.toHaveProperty('outputConfig');
    expect(sent?.system).toEqual([
      {
        text: `Count the stock.\n\nGive your final answer as JSON only, with no other text, matching this JSON Schema: ${JSON.stringify(output)}`,
      },
    ]);
  });

  it('keeps the reasoning of a reply, and passes only its text on as it arrives', async () => {
    answers.push({
      events: [
        ['contentBlockDelta', { contentBlockIndex: 0, delta: { reasoningContent: { text: 'Let me ' } } }],
        ['contentBlockDelta', { contentBlockIndex: 0, delta: { reasoningContent: { text: 'think.' } } }],
        ['contentBlockDelta', { contentBlockIndex: 0, delta: { reasoningContent: { signature: 'sig' } } }],
        ['contentBlockStop', { contentBlockIndex: 0 }],
        [
          'contentBlockDelta',
          {
            contentBlockIndex: 1,
            delta: { reasoningContent: { redactedContent: Buffer.from('secret').toString('base64') } },
          },
        ],
        ['contentBlockDelta', { contentBlockIndex: 2, delta: { reasoningContent: {} } }],
        ['contentBlockDelta', { contentBlockIndex: 3, delta: { text: '{"answer":' } }],
        ['contentBlockDelta', { contentBlockIndex: 3, delta: { text: '"€9.50"}' } }],
        ['contentBlockStart', { contentBlockIndex: 4, start: { toolUse: { toolUseId: 't', name: 'n' } } }],
        ['messageStop', { stopReason: 'end_turn' }],
      ],
    });
    const deltas: string[] = [];
    const result = await model().generate({ ...hi, onText: (delta) => deltas.push(delta) });
    expect(deltas).toEqual(['{"answer":', '"€9.50"}']);
    expect(result.message.text).toBe('{"answer":"€9.50"}');
    expect(result.message.calls).toEqual([{ id: 't', name: 'n', input: {} }]);
    expect(result.message.native?.value).toEqual([
      { reasoningContent: { reasoningText: { text: 'Let me think.', signature: 'sig' } } },
      { reasoningContent: { redactedContent: new Uint8Array(Buffer.from('secret')) } },
      { reasoningContent: { reasoningText: { text: '' } } },
      { text: '{"answer":"€9.50"}' },
      { toolUse: { toolUseId: 't', name: 'n', input: {} } },
    ]);
    // Without metadata, no tokens are known.
    expect(result.usage).toEqual({ input: 0, output: 0, cached: 0 });
  });

  it.each([
    ['content_filtered', 'refusal'],
    ['guardrail_intervened', 'refusal'],
    ['max_tokens', 'max_tokens'],
    ['model_context_window_exceeded', 'max_tokens'],
    ['end_turn', 'end'],
  ])('reads the stop reason %s as %s', async (reason, stop) => {
    answers.push({ events: reply([{ text: 'x' }], reason) });
    const result = await model().generate(hi);
    expect(result.stop).toBe(stop);
  });

  it('sends no system prompt for empty instructions, and reports a call the API rejects', async () => {
    received.length = 0;
    answers.push({ status: 400 });
    const events = new Events();
    await expect(model({}, events).generate(hi)).rejects.toMatchObject({ code: 'MODEL_CALL_FAILED' });
    expect(received[0]).not.toHaveProperty('system');
    expect(events.emitted).toMatchObject([{ name: 'call.failed', data: { model: 'anthropic.claude-test' } }]);
  });

  it('reports an error in the middle of the stream', async () => {
    answers.push({
      events: [['contentBlockDelta', { contentBlockIndex: 0, delta: { text: 'Hal' } }]],
      exception: 'throttlingException',
    });
    await expect(model().generate(hi)).rejects.toMatchObject({ code: 'MODEL_CALL_FAILED' });
  });

  it('signs calls with AWS credentials when it has no API key', async () => {
    received.length = 0;
    await model({ accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret', sessionToken: 'session' }).generate(hi);
    expect(received[0]?.auth).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/bedrock\/aws4_request/,
    );
    await model({ accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' }).generate(hi);
    expect(received[1]?.auth).toMatch(/^AWS4-HMAC-SHA256/);
  });

  it("signs with the script's key pair, not the environment's bearer token", async () => {
    received.length = 0;
    const before = process.env.AWS_BEARER_TOKEN_BEDROCK;
    process.env.AWS_BEARER_TOKEN_BEDROCK = 'environment-token';
    try {
      await model({ accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' }).generate(hi);
    } finally {
      if (before === undefined) {
        delete process.env.AWS_BEARER_TOKEN_BEDROCK;
      } else {
        process.env.AWS_BEARER_TOKEN_BEDROCK = before;
      }
    }
    expect(received[0]?.auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//);
  });

  it('refuses half a key pair when it is made', () => {
    expect(() => model({ accessKeyId: 'AKIDHALF' })).toThrow(
      "The model 'bedrock' needs both accessKeyId and secretAccessKey, or neither",
    );
    expect(() => model({ secretAccessKey: 'secret' })).toThrow(/accessKeyId and secretAccessKey/);
  });

  it('passes the signal that ends a call', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(model().generate({ ...hi, signal: controller.signal })).rejects.toMatchObject({
      code: 'MODEL_CALL_FAILED',
    });
  });

  it('fails a call that waits longer than its timeout', async () => {
    answers.push({ delay: 500, events: reply([{ text: 'late' }]) });
    const failure = model({ timeout: 50 }).generate(hi);
    await expect(failure).rejects.toMatchObject({ code: 'MODEL_CALL_FAILED' });
    await expect(failure).rejects.toThrow('timed out');
  });

  it('records each call in a client span named after it, as the script reaches it, with its provider', async () => {
    answers.push({ events: reply([{ text: 'Hi' }]) });
    const telemetry = new RecordingTelemetry();
    const named = new BedrockModel(
      'bedrock',
      undefined,
      { region: 'us-east-1', model: 'anthropic.claude-test', baseUrl, retryCount: 0, apiKey: 'test-key' },
      new Events(),
      telemetry.handle('BedrockModel', 'bedrock'),
      { file: 'index.tess', importChain: [], line: 6, column: 3 },
    );
    await named.generate({ instructions: '', messages: [{ role: 'user', text: 'Hi' }], tools: [] });
    // A model is reached through a reference, `model = @bedrock` (OBS-011).
    expect(telemetry.spans).toEqual([
      expect.objectContaining({
        name: 'BedrockModel(@bedrock)',
        kind: 'client',
        failure: undefined,
        attributes: expect.objectContaining({
          'tessere.block.type': 'BedrockModel',
          'tessere.block.id': 'bedrock',
          'code.file.path': 'index.tess',
          'code.line.number': 7,
          'gen_ai.operation.name': 'chat',
          'gen_ai.provider.name': 'aws.bedrock',
          'gen_ai.request.model': 'anthropic.claude-test',
        }),
      }),
    ]);
  });

  it("defaults to the region's address and the default AWS credentials", () => {
    const bedrock = new BedrockModel('b', undefined, { region: 'eu-west-1', model: 'm' }, new Events());
    expect(bedrock.getDescription()).toBeUndefined();
  });
});

describe('prompts (OBS-014)', () => {
  // What the provider answers next: a text, a call of a tool, or a text
  // whose stream fails before it ends.
  const answerText = (text: string) => answers.push({ events: reply([{ text }]) });
  const answerCall = (id: string, name: string, input: unknown) =>
    answers.push({ events: reply([{ toolUse: { toolUseId: id, name, input } }], 'tool_use') });
  const answerBroken = (text: string) =>
    answers.push({
      events: reply([{ text }])
        .slice(0, 1)
        .concat([['contentBlockDelta', { contentBlockIndex: 0, delta: { text } }]]),
      exception: 'throttlingException',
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

  function traced(telemetry: RecordingTelemetry, timeout?: number): BedrockModel {
    return new BedrockModel(
      'bedrock',
      undefined,
      {
        region: 'us-east-1',
        model: 'anthropic.claude-test',
        apiKey: 'test-key',
        baseUrl,
        retryCount: 0,
        ...(timeout === undefined ? {} : { timeout }),
      },
      new Events(),
      telemetry.handle('BedrockModel', 'bedrock'),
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
