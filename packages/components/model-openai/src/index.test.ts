import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { IEventEmitter, LogInput } from '@tessere/core';
import type { ModelEvent, ModelRequest } from '@tessere/agent';
import { OpenAIModel, PROVIDER } from '.';

type Answer = { status?: number; output?: unknown[]; incomplete?: string; usage?: boolean };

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
      const answer = answers.shift() ?? {};
      res.writeHead(answer.status ?? 200, { 'content-type': 'application/json' });
      if (answer.status !== undefined) {
        res.end(JSON.stringify({ error: { message: 'Bad request', type: 'invalid_request_error' } }));
        return;
      }
      res.end(
        JSON.stringify({
          id: 'resp_1',
          object: 'response',
          created_at: 0,
          model: 'gpt-test',
          status: answer.incomplete === undefined ? 'completed' : 'incomplete',
          incomplete_details: answer.incomplete === undefined ? null : { reason: answer.incomplete },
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
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(async () => {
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

  it('defaults its address to OpenAI', () => {
    expect(new OpenAIModel('g', undefined, { apiKey: 'k', model: 'm' }, new Events()).getDescription()).toBeUndefined();
  });
});
