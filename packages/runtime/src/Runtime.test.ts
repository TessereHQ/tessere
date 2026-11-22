import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { decodeDataUrl } from '@tessere/dsl';
import { Runtime } from './Runtime';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const hello = join(root, 'examples/hello/index.tess');
const logging = join(root, 'examples/logging/index.tess');
const helloAgent = join(root, 'examples/hello-agent/index.tess');
const helloMcp = join(root, 'examples/hello-mcp/index.tess');
const helloMcpClient = join(root, 'examples/hello-mcp-client/index.tess');
const helloSchedule = join(root, 'examples/hello-schedule/index.tess');
const helloFiles = join(root, 'examples/hello-files/index.tess');
const teaShop = join(root, 'examples/tea-shop');
const teaShopScript = join(teaShop, 'src/index.tess');
// The Standard Distribution's service definition.
const services = join(root, 'packages/runtime/services.yaml');
// Keeps the system log out of the test output.
const env = { LOG_LEVEL: 'fatal' };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

// The lines written to a stream while `fn` runs, such as log records.
async function linesOn(stream: NodeJS.WriteStream, fn: () => Promise<void>): Promise<string[]> {
  const written: string[] = [];
  const spy = jest.spyOn(stream, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
    written.push(String(chunk));
    const done = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
    done?.();
    return true;
  });
  try {
    await fn();
  } finally {
    spy.mockRestore();
  }
  return written.flatMap((chunk) => chunk.split('\n')).filter((line) => line !== '');
}

// The example, on a port that is free, so the test can run anywhere. The
// example reads its port from PORT, which arrives as a string and reaches the
// listener as an integer (FW-003).
function helloOn(port: number): Promise<Runtime> {
  return Runtime.create(services, { env: { ...env, PORT: String(port) } });
}

// Runtimes whose service started, closed after each test.
const running: Runtime[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((runtime) => runtime.close()));
});

describe('examples/hello', () => {
  it('validates', async () => {
    const runtime = await Runtime.create(services, { env });
    const { diagnostics, model } = await runtime.validate(hello);
    await runtime.close();
    expect(diagnostics).toEqual([]);
    expect(model).not.toBeNull();
  });

  it('answers a request through its workflow and responder', async () => {
    const port = await freePort();
    const runtime = await helloOn(port);
    running.push(runtime);
    const { diagnostics, project } = await runtime.start(hello);
    expect(diagnostics).toEqual([]);
    expect(project).not.toBeNull();

    const post = (body: unknown) =>
      fetch(`http://127.0.0.1:${port}/hello`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    const ok = await post({ name: 'Ada' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ message: 'Hello, Ada!' });

    // The workflow rejects the missing parameter (LSN-009).
    expect((await post({})).status).toBe(400);
    expect((await post({ name: 42 })).status).toBe(400);
  });

  it('builds the project the script describes', async () => {
    const port = await freePort();
    const runtime = await helloOn(port);
    running.push(runtime);
    const { project } = await runtime.start(hello);
    if (project === null) {
      throw new Error('The service did not start');
    }
    expect(project.getTitle()).toBe('Hello');
    expect(project.getConfig()).toEqual({
      port: String(port),
      greeting: 'Hello',
    });
    expect(project.getListeners().map((listener) => listener.getId())).toEqual(['api']);
    expect(project.getWorkflow('greet').getId()).toBe('greet');
  });
});

// A stand-in for the OpenAI Responses API, which answers with the next of the
// responses it is given and keeps each request it receives.
async function openAIStandIn(
  replies: ((request: { input: Record<string, unknown>[] }) => Record<string, unknown>[])[],
): Promise<{ url: string; requests: Record<string, unknown>[]; close: () => Promise<void> }> {
  const requests: Record<string, unknown>[] = [];
  const server = createHttpServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      // The API rejects what it does not know, such as the parsed forms the
      // SDK adds to the output it gives back.
      if (/"parsed(_arguments)?"/.test(body)) {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: "Unknown parameter: 'input[1].parsed_arguments'." } }));
        return;
      }
      const parsed = JSON.parse(body) as { input: Record<string, unknown>[] };
      requests.push(parsed);
      const output = replies.shift()?.(parsed) ?? [];
      const reply = {
        id: 'resp',
        object: 'response',
        created_at: 0,
        model: 'gpt-test',
        status: 'completed',
        incomplete_details: null,
        output,
        usage: {
          input_tokens: 100,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 20,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 120,
        },
      };
      // Streamed as the Responses API streams it: the output items one by
      // one, a message's text in pieces of a few characters.
      let sequence = 0;
      const send = (type: string, data: Record<string, unknown>) =>
        response.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      send('response.created', { response: { ...reply, status: 'in_progress', output: [] } });
      output.forEach((item, index) => {
        if (item.type !== 'message') {
          send('response.output_item.added', { output_index: index, item });
          send('response.output_item.done', { output_index: index, item });
          return;
        }
        const [part] = item.content as { type: string; text: string }[];
        const at = { output_index: index, content_index: 0, item_id: item.id };
        send('response.output_item.added', {
          output_index: index,
          item: { ...item, status: 'in_progress', content: [] },
        });
        send('response.content_part.added', { ...at, part: { ...part, text: '' } });
        for (const piece of (part?.text ?? '').match(/.{1,6}/gsu) ?? []) {
          send('response.output_text.delta', { ...at, delta: piece, logprobs: [] });
        }
        send('response.output_text.done', { ...at, text: part?.text ?? '', logprobs: [] });
        send('response.content_part.done', { ...at, part });
        send('response.output_item.done', { output_index: index, item });
      });
      send('response.completed', { response: reply });
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise((resolve) =>
        server.close(() => {
          resolve();
        }),
      ),
  };
}

describe('examples/hello-agent', () => {
  it('validates', async () => {
    const runtime = await Runtime.create(services, { env });
    const { diagnostics } = await runtime.validate(helloAgent);
    await runtime.close();
    expect(diagnostics).toEqual([]);
  });

  it('answers a question through its agent, which calls its workflow as a tool', async () => {
    const openAI = await openAIStandIn([
      () => [
        {
          type: 'function_call',
          id: 'fc_1',
          call_id: 'call_1',
          name: 'shipping-cost',
          arguments: JSON.stringify({ weight: 2, country: 'DE' }),
        },
      ],
      ({ input }) => {
        // The tool's result, from the workflow, is in the conversation.
        const result = input.find((item) => item.type === 'function_call_output') as { output: string };
        const { cost } = JSON.parse(result.output) as { cost: number };
        return [
          {
            type: 'message',
            id: 'msg_1',
            role: 'assistant',
            status: 'completed',
            content: [
              {
                type: 'output_text',
                text: JSON.stringify({ answer: `It costs €${cost.toFixed(2)}.` }),
                annotations: [],
              },
            ],
          },
        ];
      },
    ]);
    try {
      // The example, pointed at the stand-in rather than OpenAI's API.
      const source = (await readFile(helloAgent, 'utf8')).replace(
        /(\n( *)model = "[^"]*")/,
        `$1\n$2baseUrl = "${openAI.url}"`,
      );
      const port = await freePort();
      const runtime = await Runtime.create(services, {
        env: { ...env, PORT: String(port), OPENAI_API_KEY: 'test-key' },
        read: (path) => (path === helloAgent ? Promise.resolve(source) : readFile(path, 'utf8')),
      });
      running.push(runtime);
      const { diagnostics } = await runtime.start(helloAgent);
      expect(diagnostics).toEqual([]);

      const response = await fetch(`http://127.0.0.1:${port}/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: 'What does it cost to send a 2 kg parcel to Germany?' }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ answer: 'It costs €9.50.' });

      const [first] = openAI.requests;
      expect(first).toMatchObject({
        input: [{ role: 'user', content: 'What does it cost to send a 2 kg parcel to Germany?' }],
        tools: [{ name: 'shipping-cost', description: 'Calculates the cost of shipping a parcel, in euros' }],
      });
      expect(openAI.requests).toHaveLength(2);
    } finally {
      await openAI.close();
    }
  });

  it('serves its chat page, and streams the answer, with the conversation so far, to a client that asks', async () => {
    const openAI = await openAIStandIn([
      () => [
        {
          type: 'function_call',
          id: 'fc_1',
          call_id: 'call_1',
          name: 'shipping-cost',
          arguments: JSON.stringify({ weight: 2, country: 'FR' }),
        },
      ],
      () => [
        {
          type: 'message',
          id: 'msg_1',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: '{"answer":"To France it costs €11.00."}', annotations: [] }],
        },
      ],
    ]);
    try {
      const source = (await readFile(helloAgent, 'utf8')).replace(
        /(\n( *)model = "[^"]*")/,
        `$1\n$2baseUrl = "${openAI.url}"`,
      );
      const port = await freePort();
      const runtime = await Runtime.create(services, {
        env: { ...env, PORT: String(port), OPENAI_API_KEY: 'test-key' },
        read: (path) => (path === helloAgent ? Promise.resolve(source) : readFile(path, 'utf8')),
      });
      running.push(runtime);
      expect((await runtime.start(helloAgent)).diagnostics).toEqual([]);

      const page = await fetch(`http://127.0.0.1:${port}/`);
      expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(await page.text()).toBe(await readFile(join(root, 'examples/hello-agent/chat.html'), 'utf8'));

      const history = [
        { role: 'user', text: 'What does it cost to send a 2 kg parcel to Germany?' },
        { role: 'assistant', text: 'It costs €9.50.' },
      ];
      const response = await fetch(`http://127.0.0.1:${port}/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify({ question: 'And to France?', history }),
      });
      expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
      const events = (await response.text())
        .split('\n\n')
        .filter((frame) => frame.startsWith('event: '))
        .map((frame) => {
          const [event, data] = frame.split('\n');
          return { event: event?.slice(7), data: JSON.parse(data?.slice(6) ?? 'null') as Record<string, unknown> };
        });
      expect(events.map(({ event }) => event)).toEqual(
        expect.arrayContaining(['start', 'tool.started', 'tool.completed', 'partial', 'result']),
      );
      expect(events[0]?.event).toBe('start');
      expect(events.find(({ event }) => event === 'tool.started')?.data).toMatchObject({
        type: 'Agent',
        component: 'shipping-assistant',
        data: { tool: 'shipping-cost', turn: 1 },
      });
      // The answer as it is written: more of it in each partial value.
      const partials = events.filter(({ event }) => event === 'partial').map(({ data }) => data.value);
      expect(partials.length).toBeGreaterThan(0);
      expect(partials.at(-1)).toEqual({ answer: 'To France it costs €11.00.' });
      expect(events.at(-1)).toEqual({
        event: 'result',
        data: { status: 200, body: { answer: 'To France it costs €11.00.' } },
      });

      // The conversation reaches the model before the question.
      expect(openAI.requests[0]).toMatchObject({
        input: [
          { role: 'user', content: history[0]?.text },
          { role: 'assistant' },
          { role: 'user', content: 'And to France?' },
        ],
        stream: true,
      });
    } finally {
      await openAI.close();
    }
  });
});

describe('examples/hello-mcp', () => {
  it('validates', async () => {
    const runtime = await Runtime.create(services, { env });
    const { diagnostics } = await runtime.validate(helloMcp);
    await runtime.close();
    expect(diagnostics).toEqual([]);
  });

  it('offers its workflows as tools to MCP clients', async () => {
    const port = await freePort();
    const runtime = await Runtime.create(services, { env: { ...env, PORT: String(port) } });
    running.push(runtime);
    const { diagnostics } = await runtime.start(helloMcp);
    expect(diagnostics).toEqual([]);

    // The requests of the RESTClient script beside the example.
    const rpc = async (id: number, method: string, params?: Record<string, unknown>) => {
      const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }),
      });
      const text = await response.text();
      const data = text.split('\n').find((line) => line.startsWith('data: '));
      return (JSON.parse(data === undefined ? text : data.slice(6)) as { result: Record<string, unknown> }).result;
    };

    expect(
      await rpc(1, 'initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1.0.0' },
      }),
    ).toMatchObject({ serverInfo: { name: 'shipping' }, capabilities: { tools: {} } });
    expect(await rpc(2, 'tools/list')).toMatchObject({
      tools: [
        {
          name: 'shipping-cost',
          description: 'Calculates the cost of shipping a parcel, in euros',
          inputSchema: { required: ['weight', 'country'] },
          outputSchema: { required: ['cost', 'currency'] },
        },
        { name: 'delivery-time', description: 'Tells how many working days a parcel takes to arrive' },
      ],
    });
    expect(await rpc(3, 'tools/call', { name: 'shipping-cost', arguments: { weight: 2, country: 'DE' } })).toEqual({
      content: [{ type: 'text', text: '{"cost":9.5,"currency":"EUR"}' }],
      structuredContent: { cost: 9.5, currency: 'EUR' },
    });
    expect(await rpc(4, 'tools/call', { name: 'delivery-time', arguments: { country: 'BE' } })).toMatchObject({
      isError: true,
    });
  });
});

describe('examples/hello-mcp-client', () => {
  // The MCP server of examples/hello-mcp, and the client example pointed at
  // it, each on a port that is free.
  async function startBoth(extra: Record<string, string> = {}, read?: (path: string) => Promise<string>) {
    const serverPort = await freePort();
    const server = await Runtime.create(services, { env: { ...env, PORT: String(serverPort) } });
    running.push(server);
    expect((await server.start(helloMcp)).diagnostics).toEqual([]);
    const port = await freePort();
    const client = await Runtime.create(services, {
      env: { ...env, PORT: String(port), SHIPPING_MCP_URL: `http://127.0.0.1:${serverPort}/mcp`, ...extra },
      ...(read === undefined ? {} : { read }),
    });
    running.push(client);
    expect((await client.start(helloMcpClient)).diagnostics).toEqual([]);
    const post = (path: string, body: unknown) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    return { post };
  }

  it('validates', async () => {
    const runtime = await Runtime.create(services, { env });
    const { diagnostics } = await runtime.validate(helloMcpClient);
    await runtime.close();
    expect(diagnostics).toEqual([]);
  });

  it("quotes through its workflow, which calls the other server's tool", async () => {
    const { post } = await startBoth();
    const ok = await post('/quote', { weight: 2, country: 'DE' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ cost: 9.5, currency: 'EUR' });
    expect((await post('/quote', { weight: 0, country: 'DE' })).status).toBe(400);
  });

  it("answers through its agent, which uses the other server's tools", async () => {
    const openAI = await openAIStandIn([
      () => [
        {
          type: 'function_call',
          id: 'fc_1',
          call_id: 'call_1',
          name: 'delivery-time',
          arguments: JSON.stringify({ country: 'FR' }),
        },
      ],
      ({ input }) => {
        // The remote tool's result, as structured content, is in the conversation.
        const result = input.find((item) => item.type === 'function_call_output') as { output: string };
        const { days } = JSON.parse(result.output) as { days: number };
        return [
          {
            type: 'message',
            id: 'msg_1',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: JSON.stringify({ answer: `${days} days.` }), annotations: [] }],
          },
        ];
      },
    ]);
    try {
      // The example, pointed at the stand-in rather than OpenAI's API.
      const source = (await readFile(helloMcpClient, 'utf8')).replace(
        /(\n( *)model = "[^"]*")/,
        `$1\n$2baseUrl = "${openAI.url}"`,
      );
      const { post } = await startBoth({ OPENAI_API_KEY: 'test-key' }, (path) =>
        path === helloMcpClient ? Promise.resolve(source) : readFile(path, 'utf8'),
      );
      const response = await post('/ask', { question: 'When does a parcel to France arrive?' });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ answer: '3 days.' });
      expect(openAI.requests[0]).toMatchObject({
        tools: [
          { name: 'shipping-cost', description: 'Calculates the cost of shipping a parcel, in euros' },
          { name: 'delivery-time', description: 'Tells how many working days a parcel takes to arrive' },
        ],
      });
    } finally {
      await openAI.close();
    }
  });
});

describe('examples/logging', () => {
  it('validates', async () => {
    const runtime = await Runtime.create(services, { env });
    const { diagnostics } = await runtime.validate(logging);
    await runtime.close();
    expect(diagnostics).toEqual([]);
  });

  it('writes its app log to stderr, with the records its README shows', async () => {
    const port = await freePort();
    // LOG_LEVEL keeps the system log quiet. The app log has a level of its own.
    const runtime = await Runtime.create(services, { env: { ...env, PORT: String(port) } });
    const order = (quantity: number) =>
      fetch(`http://127.0.0.1:${port}/orders`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ item: 'tea', quantity }),
      });
    const lines = await linesOn(process.stderr, async () => {
      try {
        const { diagnostics } = await runtime.start(logging);
        expect(diagnostics).toEqual([]);
        expect((await order(2)).status).toBe(201);
        expect((await order(12)).status).toBe(409);
      } finally {
        await runtime.close();
      }
    });
    // The level, the stream and the message of each line, in the pretty format.
    expect(lines.map((line) => /^\S+ (\S+) +(\S+) +(.+?) \(/.exec(line)?.slice(1).join(' '))).toEqual([
      'DEBUG app The step started',
      'DEBUG app The step completed',
      'INFO app An order was placed',
      'INFO app The request was answered',
      'DEBUG app The step started',
      'DEBUG app The step completed',
      'WARN app An order was refused: not enough stock',
      'INFO app The request was answered',
    ]);
    expect(lines[0]).toContain('workflow.id=place-order workflow.stepId=stock');
    expect(lines[6]).toContain('"data":{"item":"tea","wanted":12,"available":10}');
  });
});

// A record of the system log, as its console sink writes it, in JSON.
type LogLine = {
  stream: string;
  message: string;
  event?: { name?: string; data?: Record<string, unknown>; schedules?: unknown[] };
};

// A line of an app log that a console sink writes in the pretty format: its
// level, stream and message, the session it belongs to, and its event.
function prettyLine(line: string) {
  const [, level, stream, message, ids, event] = /^\S+ (\S+) +(\S+) +(.+?) \(([^)]*)\) (\{.*\})$/.exec(line) ?? [];
  return {
    level,
    stream,
    message,
    session: /session\.id=(\S+)/.exec(ids ?? '')?.[1],
    event: JSON.parse(event ?? 'null') as LogLine['event'],
  };
}

describe('examples/hello-schedule', () => {
  it('validates', async () => {
    const runtime = await Runtime.create(services, { env });
    const { diagnostics } = await runtime.validate(helloSchedule);
    await runtime.close();
    expect(diagnostics).toEqual([]);
  });

  it('writes its heartbeat to the terminal each time it is due, with the time it was due', async () => {
    // Every second rather than every minute, with the system log written
    // from info up.
    const runtime = await Runtime.create(services, { env: { LOG_LEVEL: 'info', HEARTBEAT: '* * * * * *' } });
    let app: string[] = [];
    const system = await linesOn(process.stdout, async () => {
      app = await linesOn(process.stderr, async () => {
        try {
          const { diagnostics } = await runtime.start(helloSchedule);
          expect(diagnostics).toEqual([]);
          await new Promise((resolve) => setTimeout(resolve, 1_500));
        } finally {
          await runtime.close();
        }
      });
    });

    // The system log stays on stdout, as JSON lines, and the app log, which
    // the script's Logger block configures, goes to stderr.
    const records = system.map((line) => JSON.parse(line) as LogLine);
    expect(records.map(({ stream }) => stream)).toEqual(records.map(() => 'system'));
    expect(records[0]).toMatchObject({
      message: 'The schedule listener started',
      event: {
        schedules: [
          { id: 'heartbeat', cron: '* * * * * *', timezone: 'UTC' },
          { id: 'good-morning', cron: '0 9 * * MON-FRI', timezone: 'Europe/Amsterdam' },
        ],
      },
    });
    expect(records.at(-2)?.message).toBe('The schedule listener stopped');

    const lines = app.map(prettyLine);
    const beat = lines.find(({ message }) => message === 'Still here');
    const completed = lines.find(({ message }) => message === 'A scheduled run completed');
    expect([beat?.level, beat?.stream, completed?.level, completed?.stream]).toEqual(['INFO', 'app', 'INFO', 'app']);
    expect(completed?.event?.data).toMatchObject({ schedule: 'heartbeat', workflow: 'heartbeat' });
    expect(completed?.event?.data?.time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z$/);
    expect(beat?.event?.data).toEqual({ time: completed?.event?.data?.time });
    expect(beat?.session).toMatch(/^[0-9a-f-]{36}$/);
    expect(beat?.session).toBe(completed?.session);
  });
});

describe('examples/hello-files', () => {
  const order = join(root, 'examples/hello-files/orders/order-1.json');

  // Waits until `predicate` holds, for up to five seconds.
  async function until(predicate: () => Promise<boolean>): Promise<void> {
    const deadline = Date.now() + 5000;
    while (!(await predicate())) {
      if (Date.now() > deadline) {
        throw new Error('Timed out waiting');
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  async function exists(path: string): Promise<boolean> {
    try {
      await readFile(path);
      return true;
    } catch {
      return false;
    }
  }

  it('validates', async () => {
    const runtime = await Runtime.create(services, { env });
    const { diagnostics } = await runtime.validate(helloFiles);
    await runtime.close();
    expect(diagnostics).toEqual([]);
  });

  it('turns an order dropped into its inbox into a receipt, and refuses a path that leaves its root', async () => {
    const port = await freePort();
    const files = await mkdtemp(join(tmpdir(), 'tessere-hello-files-'));
    const runtime = await Runtime.create(services, { env: { ...env, PORT: String(port), FILES_ROOT: files } });
    const url = `http://127.0.0.1:${port}`;
    try {
      const app = await linesOn(process.stderr, async () => {
        try {
          const { diagnostics } = await runtime.start(helloFiles);
          expect(diagnostics).toEqual([]);
          expect(await (await fetch(`${url}/receipts`)).json()).toEqual({ receipts: [] });

          await mkdir(join(files, 'inbox'));
          await copyFile(order, join(files, 'inbox', 'order-1.json'));
          await until(() => exists(join(files, 'done', 'order-1.json')));

          expect(await (await fetch(`${url}/receipts`)).json()).toEqual({ receipts: ['order-1.json'] });
          const receipt = await fetch(`${url}/receipt?name=order-1.json`);
          expect([receipt.status, await receipt.json()]).toEqual([
            200,
            { order: 'order-1', customer: 'Ada', total: 34 },
          ]);
          expect((await fetch(`${url}/receipt?name=order-404.json`)).status).toBe(404);

          // The name leaves the root, so the connector refuses it, and the
          // request fails without saying why.
          const escape = await fetch(`${url}/receipt?name=../../../etc/passwd`);
          expect([escape.status, await escape.json()]).toEqual([500, { message: 'Internal Server Error' }]);
        } finally {
          await runtime.close();
        }
      });

      expect(JSON.parse(await readFile(join(files, 'outbox', 'order-1.json'), 'utf8'))).toEqual({
        order: 'order-1',
        customer: 'Ada',
        total: 34,
      });
      expect(await readdir(join(files, 'inbox'))).toEqual([]);
      const lines = app.map(prettyLine);
      expect(lines.find(({ message }) => message === 'A run for a file completed')?.event?.data).toMatchObject({
        watcher: 'orders',
        event: 'created',
        path: 'inbox/order-1.json',
        workflow: 'process-order',
      });
      const refused = lines.find(({ message }) => message === 'The file operation was refused');
      expect([refused?.level, refused?.event?.data]).toEqual([
        'WARN',
        { operation: 'stat', path: 'outbox/../../../etc/passwd', reason: 'outside-root' },
      ]);
    } finally {
      await rm(files, { recursive: true, force: true });
    }
  });

  it('handles the orders already in its inbox when it starts', async () => {
    const files = await mkdtemp(join(tmpdir(), 'tessere-hello-files-'));
    await mkdir(join(files, 'inbox'));
    await copyFile(order, join(files, 'inbox', 'order-1.json'));
    const runtime = await Runtime.create(services, {
      env: { ...env, PORT: String(await freePort()), FILES_ROOT: files },
    });
    try {
      await linesOn(process.stderr, async () => {
        try {
          await runtime.start(helloFiles);
          await until(() => exists(join(files, 'done', 'order-1.json')));
        } finally {
          await runtime.close();
        }
      });
      expect(await exists(join(files, 'outbox', 'order-1.json'))).toBe(true);
    } finally {
      await rm(files, { recursive: true, force: true });
    }
  });
});

// A service model without what a bundle changes (DSL-125): the source
// locations, the paths of the files it reads, and the indentation of the
// lines of expressions.
function withoutPaths(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withoutPaths);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  const record = value as Record<string, unknown>;
  const file = record.$__value__ === 'placeholder' && ['file', 'json', 'yaml'].includes(String(record.source));
  const expression = record.$__value__ === 'expression';
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key, entry]) => {
        const location = key === 'location' || (key === 'source' && typeof entry === 'object');
        return !location && !(file && key === 'name');
      })
      .map(([key, entry]) => [
        key,
        expression && key === 'source' && typeof entry === 'string'
          ? entry.replace(/^[ \t]+/gm, '')
          : withoutPaths(entry),
      ]),
  );
}

describe('examples/tea-shop', () => {
  // Directories that bundles were written to, removed after each test.
  const targets: string[] = [];

  afterEach(async () => {
    await Promise.all(targets.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function targetDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'tessere-bundle-'));
    targets.push(dir);
    return dir;
  }

  it('validates', async () => {
    const runtime = await Runtime.create(services, { env });
    const { diagnostics } = await runtime.validate(teaShopScript);
    await runtime.close();
    expect(diagnostics).toEqual([]);
  });

  it('names the project root that its files may not leave, by default the directory of the script', async () => {
    const runtime = await Runtime.create(services, { env });
    const narrow = await runtime.validate(teaShopScript, { root: join(teaShop, 'src/workflow') });
    await runtime.close();
    expect(narrow.diagnostics.map(({ code }) => code)).toEqual(['DSL_IMPORT']);
  });

  it('bundles into one file, which stands alone and describes the same service', async () => {
    const runtime = await Runtime.create(services, { env });
    const dir = await targetDir();
    const target = join(dir, 'dist/index.tess');
    const bundled = await runtime.bundle(teaShopScript, { target });
    expect(bundled).toEqual({ diagnostics: [], file: target });
    expect(await readdir(dir, { recursive: true })).toEqual(['dist', join('dist', 'index.tess')]);

    const bundle = await readFile(target, 'utf8');
    expect(bundle).not.toMatch(/^\s*import "/m);
    const [, url = ''] = /%yaml\("([^"]+)"\)%/.exec(bundle) ?? [];
    expect(decodeDataUrl(url)).toBe(await readFile(join(teaShop, 'src/data/shop.yaml'), 'utf8'));

    const source = await runtime.validate(teaShopScript);
    const result = await runtime.validate(target);
    await runtime.close();
    expect(result.diagnostics).toEqual([]);
    expect(withoutPaths(result.model)).toEqual(withoutPaths(source.model));
  });

  it('refuses to write over one of its own files', async () => {
    const runtime = await Runtime.create(services, { env });
    const target = join(teaShop, 'src/workflow/web/checkout.tess');
    await expect(runtime.bundle(teaShopScript, { target })).rejects.toThrow(
      `The target ${target} is one of the script's own files`,
    );
    await expect(runtime.bundle(teaShopScript, { target: join(teaShop, 'src') })).rejects.toThrow(
      `The target ${teaShopScript} is one of the script's own files`,
    );
    await runtime.close();
  });

  it("writes into a target that is a directory, under the script's name", async () => {
    const runtime = await Runtime.create(services, { env });
    const dir = await targetDir();
    const existing = await runtime.bundle(teaShopScript, { target: dir });
    const created = await runtime.bundle(teaShopScript, { target: `${join(dir, 'dist')}/` });
    await runtime.close();
    expect(existing.file).toBe(join(dir, 'index.tess'));
    expect(created.file).toBe(join(dir, 'dist', 'index.tess'));
    expect((await readdir(dir, { recursive: true })).sort()).toEqual([
      'dist',
      join('dist', 'index.tess'),
      'index.tess',
    ]);
  });

  it('writes nothing for a script with errors', async () => {
    const runtime = await Runtime.create(services, { env, read: () => Promise.resolve('Project {\n}') });
    const target = join(await targetDir(), 'index.tess');
    const { diagnostics, file } = await runtime.bundle('broken.tess', { target });
    await runtime.close();
    expect(file).toBeNull();
    expect(diagnostics.map(({ code }) => code)).toContain('DSL_MISSING_REQUIRED');
    await expect(readFile(target, 'utf8')).rejects.toThrow('ENOENT');
  });
});

describe('Runtime.start', () => {
  it('does not start a script with errors', async () => {
    const runtime = await Runtime.create(services, {
      env,
      read: () => Promise.resolve('Project {\n}'),
    });
    const { diagnostics, project } = await runtime.start('broken.tess');
    await runtime.close();
    expect(project).toBeNull();
    expect(diagnostics.map(({ code }) => code)).toContain('DSL_MISSING_REQUIRED');
  });

  it('names an environment variable the config needs and that is not set, and where it is read', async () => {
    const runtime = await Runtime.create(services, {
      env,
      read: (path) =>
        path === hello
          ? readFile(hello, 'utf8').then((source) =>
              source.replace('greeting = "Hello"', 'greeting = %env(TESSERE_TEST_UNSET)%'),
            )
          : readFile(path, 'utf8'),
    });
    await expect(runtime.start(hello)).rejects.toThrow(
      /The environment variable 'TESSERE_TEST_UNSET', read at .*examples\/hello\/index\.tess:\d+:\d+, is not set/,
    );
    await runtime.close();
  });

  it("configures a listener from the project's config", async () => {
    const port = await freePort();
    const script = `Project {
  title = "Port"
  Config {
    port = %env(TESSERE_TEST_PORT)%
  }
  Listeners [
    HttpListener(api) {
      Config {
        port = {{ Number(config.port) }}
      }
      Routes [
        Route(ping) {
          method = "GET"
          path = "/ping"
          Handlers [
            Handler {
              Workflow(@ping)
              Responders [
                Responder(pong) {
                  body = "pong"
                }
              ]
            }
          ]
        }
      ]
    }
  ]
  Workflows [
    Workflow(ping) {
      Result {
        type = "boolean"
      }
      Steps [
        DataStep(pong) {
          resolver = {{ true }}
        }
      ]
    }
  ]
}`;
    const runtime = await Runtime.create(services, {
      env: { ...env, TESSERE_TEST_PORT: String(port) },
      read: () => Promise.resolve(script),
    });
    running.push(runtime);
    const { diagnostics, project } = await runtime.start('port.tess');
    expect(diagnostics).toEqual([]);
    expect(project).not.toBeNull();

    const response = await fetch(`http://127.0.0.1:${port}/ping`);
    expect(await response.text()).toBe('pong');
  });

  it('waits in a delay step, whose duration is in the state', async () => {
    const port = await freePort();
    const script = (duration: string): string => `Project {
  title = "Delay"
  Listeners [
    HttpListener(api) {
      Config {
        port = ${port}
      }
      Routes [
        Route(wait) {
          method = "GET"
          path = "/wait"
          Handlers [
            Handler {
              Workflow(@wait)
              Responders [
                Responder(waited) {
                  body = {{ workflow }}
                }
              ]
            }
          ]
        }
      ]
    }
  ]
  Workflows [
    Workflow(wait) {
      Steps [
        DelayStep(pause) {
          description = "A short pause"
          duration = ${duration}
        }
      ]
      Result {
        Properties [
          Property(waited) {
            type = "integer"
            required = true
          }
        ]
        resolver = {{ ({ waited: state.pause }) }}
      }
    }
  ]
}`;
    const invalid = await Runtime.create(services, { env, read: () => Promise.resolve(script('-1')) });
    const { diagnostics: rejected } = await invalid.validate('delay.tess');
    expect(rejected.map(({ code }) => code)).toEqual(['DSL_INVALID_VALUE']);
    await invalid.close();

    const runtime = await Runtime.create(services, { env, read: () => Promise.resolve(script('{{ 2 + 3 }}')) });
    running.push(runtime);
    const { diagnostics } = await runtime.start('delay.tess');
    expect(diagnostics).toEqual([]);

    const response = await fetch(`http://127.0.0.1:${port}/wait`);
    expect(await response.json()).toEqual({ waited: 5 });
  });

  it('runs another workflow from a step, and fails, rather than rejects, when it refuses its parameters', async () => {
    const port = await freePort();
    const script = `Project {
  title = "Sub-workflow"
  Listeners [
    HttpListener(api) {
      Config {
        port = ${port}
      }
      Routes [
        Route(quote) {
          method = "GET"
          path = "/quote"
          Handlers [
            Handler {
              Workflow(@quote) {
                params = {
                  country = {{ request.query.country }}
                  code = {{ request.query.code }}
                }
              }
              Responders [
                Responder(quoted) {
                  body = {{ workflow }}
                }
              ]
            }
          ]
        }
      ]
    }
  ]
  Workflows [
    Workflow(lookup) {
      Params {
        Properties [
          Property(code) {
            type = "string"
            required = true
            pattern = "^[A-Z]{2}$"
          }
        ]
      }
      Result {
        Properties [
          Property(code) {
            type = "string"
            required = true
          }
          Property(eu) {
            type = "boolean"
            required = true
          }
        ]
      }
      Steps [
        DataStep(country) {
          resolver = {{ ({ code: params.code, eu: params.code === "NL" }) }}
        }
      ]
    }
    Workflow(quote) {
      Params {
        Properties [
          Property(country) {
            type = "string"
            required = true
          }
          Property(code) {
            type = "string"
          }
        ]
      }
      Steps [
        WorkflowStep(address) {
          workflow = @lookup
          params = {
            code = {{ params.code ?? params.country.toUpperCase() }}
          }
        }
      ]
      Result {
        Properties [
          Property(country) {
            type = "string"
            required = true
          }
          Property(price) {
            type = "number"
            required = true
          }
        ]
        resolver = {{ ({ country: state.address.code, price: state.address.eu ? 10 : 25 }) }}
      }
    }
  ]
}`;
    const runtime = await Runtime.create(services, { env, read: () => Promise.resolve(script) });
    running.push(runtime);
    const { diagnostics } = await runtime.start('quote.tess');
    expect(diagnostics).toEqual([]);

    const quoted = await fetch(`http://127.0.0.1:${port}/quote?country=nl`);
    expect([quoted.status, await quoted.json()]).toEqual([200, { country: 'NL', price: 10 }]);

    // The client's parameters are wrong: the quote workflow rejects them.
    const rejected = await fetch(`http://127.0.0.1:${port}/quote`);
    expect(rejected.status).toBe(400);

    // The client's parameters are right, but quote passes lookup a code it
    // rejects: the script is at fault, so the request fails.
    const failed = await fetch(`http://127.0.0.1:${port}/quote?country=nl&code=nld`);
    expect(failed.status).toBe(500);
  });

  describe('bundle steps', () => {
    const script = (port: number, edit: (script: string) => string = (same) => same): string =>
      edit(`Project {
  title = "Bundles"
  Listeners [
    HttpListener(api) {
      Config {
        port = ${port}
      }
      Routes [
        Route(summary) {
          method = "GET"
          path = "/summary"
          Handlers [
            Handler {
              Workflow(@summary) {
                params = {
                  userId = {{ request.query.user }}
                }
              }
              Responders [
                Responder(summarized) {
                  body = {{ workflow }}
                }
              ]
            }
          ]
        }
      ]
    }
  ]
  Workflows [
    Workflow(summary) {
      Params {
        Properties [
          Property(userId) {
            type = "string"
            required = true
          }
        ]
      }
      Result {
        Properties [
          Property(text) {
            type = "string"
            required = true
          }
          Property(seen) {
            Items {
              type = "string"
            }
            required = true
          }
        ]
      }
      Steps [
        BundleStep(profile) {
          concurrent = true
          Steps [
            DataStep(user) {
              resolver = {{ ({ name: params.userId === "ada" ? "Ada" : "Someone" }) }}
            }
            DataStep(orders) {
              resolver = {{ [{ sku: "tea", amount: 4 }, { sku: "pot", amount: 20 }] }}
            }
          ]
          resolver = {{ ({ name: state.user.name, orders: state.orders }) }}
        }
        BundleStep(invoice) {
          Steps [
            DataStep(lines) {
              resolver = {{ state.profile.orders.map((o) => ({ sku: o.sku, amount: o.amount })) }}
            }
            DataStep(total) {
              resolver = {{ state.lines.reduce((sum, l) => sum + l.amount, 0) }}
            }
          ]
          resolver = {{ ({ lines: state.lines, total: state.total }) }}
        }
        DataStep(summary) {
          resolver = {{ ({ text: \`\${state.profile.name}: \${state.invoice.total}\`, seen: Object.keys(state) }) }}
        }
      ]
    }
  ]
}`);

    it('runs steps in bundles, and gives the steps after a bundle only its value', async () => {
      const port = await freePort();
      const runtime = await Runtime.create(services, { env, read: () => Promise.resolve(script(port)) });
      running.push(runtime);
      const { diagnostics } = await runtime.start('bundles.tess');
      expect(diagnostics).toEqual([]);

      const response = await fetch(`http://127.0.0.1:${port}/summary?user=ada`);
      expect(await response.json()).toEqual({ text: 'Ada: 24', seen: ['profile', 'invoice'] });
    });

    it.each([
      [
        'a bundle without a resolver',
        '          resolver = {{ ({ lines: state.lines, total: state.total }) }}\n',
        '',
        'DSL_MISSING_REQUIRED',
      ],
      ['a concurrent that is not a boolean', 'concurrent = true', 'concurrent = "yes"', 'DSL_INVALID_VALUE'],
      ['a step id used again inside a bundle', 'DataStep(total) {', 'DataStep(summary) {', 'DSL_DUPLICATE_ID'],
    ])('rejects %s', async (_what, from, to, code) => {
      const runtime = await Runtime.create(services, {
        env,
        read: () =>
          Promise.resolve(
            script(8080, (text) => {
              expect(text).toContain(from);
              return text.replace(from, to);
            }),
          ),
      });
      const { diagnostics } = await runtime.validate('bundles.tess');
      await runtime.close();
      expect(diagnostics.map(({ code }) => code)).toEqual([code]);
    });
  });

  describe('step conditions', () => {
    const script = (port: number, edit: (script: string) => string = (same) => same): string =>
      edit(`Project {
  title = "Conditions"
  Listeners [
    HttpListener(api) {
      Config {
        port = ${port}
      }
      Routes [
        Route(points) {
          method = "GET"
          path = "/points"
          Handlers [
            Handler {
              Workflow(@points) {
                params = {
                  customerId = {{ request.query.customer }}
                }
              }
              Responders [
                Responder(found) {
                  body = {{ workflow }}
                }
              ]
            }
          ]
        }
      ]
    }
  ]
  Workflows [
    Workflow(points) {
      Params {
        Properties [
          Property(customerId) {
            type = "string"
            required = true
          }
        ]
      }
      Result {
        Properties [
          Property(member) {
            type = "boolean"
            required = true
          }
          Property(points) {
            type = "integer"
            required = true
          }
          Property(seen) {
            type = "any"
            required = true
          }
        ]
      }
      Steps [
        DataStep(customer) {
          resolver = {{ ({ loyaltyId: params.customerId === "ada" ? "L1" : null }) }}
        }
        HaltStep(blocked) {
          condition = {{ params.customerId === "mallory" }}
          resolver = {{ ({ member: false, points: 0, seen: "blocked" }) }}
        }
        BundleStep(loyalty) {
          condition = {{ state.customer.loyaltyId !== null }}
          Steps [
            DataStep(account) {
              resolver = {{ ({ points: 120 }) }}
            }
          ]
          resolver = {{ state.account }}
        }
        LogStep(note) {
          condition = {{ state.loyalty === null }}
          level = "info"
          message = "Not a member"
        }
        DataStep(summary) {
          resolver = {{ ({ member: state.loyalty !== null, points: state.loyalty?.points ?? 0, seen: state }) }}
        }
      ]
    }
  ]
}`);

    it('skips the steps whose condition does not hold, with null as their value', async () => {
      const port = await freePort();
      const runtime = await Runtime.create(services, { env, read: () => Promise.resolve(script(port)) });
      running.push(runtime);
      const { diagnostics } = await runtime.start('conditions.tess');
      expect(diagnostics).toEqual([]);

      const member = await fetch(`http://127.0.0.1:${port}/points?customer=ada`);
      expect(await member.json()).toEqual({
        member: true,
        points: 120,
        seen: { customer: { loyaltyId: 'L1' }, blocked: null, loyalty: { points: 120 } },
      });
      // The bundle is skipped, so its value is null, and the log step, which
      // ran, stores nothing.
      const other = await fetch(`http://127.0.0.1:${port}/points?customer=grace`);
      expect(await other.json()).toEqual({
        member: false,
        points: 0,
        seen: { customer: { loyaltyId: null }, blocked: null, loyalty: null },
      });
      const blocked = await fetch(`http://127.0.0.1:${port}/points?customer=mallory`);
      expect(await blocked.json()).toEqual({ member: false, points: 0, seen: 'blocked' });
    });

    it('takes a halt step without a condition', async () => {
      const runtime = await Runtime.create(services, {
        env,
        read: () =>
          Promise.resolve(
            script(8080, (text) => text.replace('condition = {{ params.customerId === "mallory" }}', '')),
          ),
      });
      const { diagnostics } = await runtime.validate('conditions.tess');
      await runtime.close();
      expect(diagnostics).toEqual([]);
    });

    it('rejects a condition that is not a boolean', async () => {
      const runtime = await Runtime.create(services, {
        env,
        read: () =>
          Promise.resolve(
            script(8080, (text) => text.replace('condition = {{ state.loyalty === null }}', 'condition = "yes"')),
          ),
      });
      const { diagnostics } = await runtime.validate('conditions.tess');
      await runtime.close();
      expect(diagnostics.map(({ code }) => code)).toEqual(['DSL_INVALID_VALUE']);
    });
  });

  describe('step results', () => {
    const script = (port: number, edit: (script: string) => string = (same) => same): string =>
      edit(`Project {
  title = "Step results"
  Listeners [
    HttpListener(api) {
      Config {
        port = ${port}
      }
      Routes [
        Route(price) {
          method = "GET"
          path = "/price"
          Handlers [
            Handler {
              Workflow(@price) {
                params = {
                  amount = {{ request.query.amount }}
                }
              }
              Responders [
                Responder(priced) {
                  body = {{ workflow }}
                }
              ]
            }
          ]
        }
      ]
    }
  ]
  Workflows [
    Workflow(price) {
      Params {
        Properties [
          Property(amount) {
            type = "string"
            required = true
          }
        ]
      }
      Result {
        Properties [
          Property(amount) {
            type = "number"
            required = true
          }
          Property(currency) {
            type = "string"
            required = true
          }
        ]
      }
      Steps [
        HaltStep(free) {
          condition = {{ params.amount === "0" }}
          resolver = {{ ({ amount: 0, currency: "EUR" }) }}
        }
        DataStep(quote) {
          resolver = {{ ({ amount: params.amount === "nonsense" ? "nonsense" : Number(params.amount) }) }}
          Result {
            Properties [
              Property(amount) {
                type = "number"
                required = true
              }
              Property(currency) {
                type = "string"
                default = "EUR"
              }
            ]
          }
        }
      ]
    }
  ]
}`);

    it("checks a step's value against its Result, with its defaults applied", async () => {
      const port = await freePort();
      const runtime = await Runtime.create(services, { env, read: () => Promise.resolve(script(port)) });
      running.push(runtime);
      const { diagnostics } = await runtime.start('results.tess');
      expect(diagnostics).toEqual([]);

      // The default comes from the step's Result.
      const priced = await fetch(`http://127.0.0.1:${port}/price?amount=12`);
      expect([priced.status, await priced.json()]).toEqual([200, { amount: 12, currency: 'EUR' }]);
      // The step produces a value of the wrong shape: the script is at fault.
      const failed = await fetch(`http://127.0.0.1:${port}/price?amount=nonsense`);
      expect(failed.status).toBe(500);
    });

    it.each([
      ['a HaltStep', 'resolver = {{ ({ amount: 0, currency: "EUR" }) }}'],
      ['a LogStep', null],
    ])('rejects a Result on %s, which stores no value', async (_what, from) => {
      const result = '\n          Result {\n            type = "any"\n          }';
      const runtime = await Runtime.create(services, {
        env,
        read: () =>
          Promise.resolve(
            script(8080, (text) =>
              from === null
                ? text.replace(
                    '        DataStep(quote) {',
                    `        LogStep(note) {\n          level = "info"\n          message = "Pricing"${result}\n        }\n        DataStep(quote) {`,
                  )
                : text.replace(from, `${from}${result}`),
            ),
          ),
      });
      const { diagnostics } = await runtime.validate('results.tess');
      await runtime.close();
      expect(diagnostics.map(({ code }) => code)).toEqual(['DSL_UNKNOWN_ATTRIBUTE']);
    });
  });

  it('rejects workflows whose steps call each other in a cycle', async () => {
    const step = (id: string, target: string): string =>
      `Workflow(${id}) {\n      Result {\n        type = "any"\n      }\n      Steps [\n        WorkflowStep(call) {\n          workflow = @${target}\n        }\n      ]\n    }`;
    const script = `Project {
  title = "Cycle"
  Listeners [
    HttpListener(api) {
      Config {
        port = 8080
      }
      Routes [
        Route(a) {
          method = "GET"
          path = "/a"
          Handlers [
            Handler {
              Workflow(@a)
            }
          ]
        }
      ]
    }
  ]
  Workflows [
    ${step('a', 'b')}
    ${step('b', 'a')}
    ${step('c', 'c')}
  ]
}`;
    const runtime = await Runtime.create(services, { env, read: () => Promise.resolve(script) });
    const { diagnostics } = await runtime.validate('cycle.tess');
    await runtime.close();
    expect(diagnostics.map(({ code, message }) => `${code}: ${message}`)).toEqual([
      'DSL_REFERENCE_CYCLE: These definitions refer to each other in a cycle: @a → @b → @a',
      'DSL_REFERENCE_CYCLE: These definitions refer to each other in a cycle: @c → @c',
    ]);
  });

  it.each([
    ['without a Result', '', "DSL_MISSING_REQUIRED: Workflow is missing 'Result'"],
    [
      'whose Result only resolves',
      'Result {\n        resolver = {{ state.pong }}\n      }',
      'DSL_MISSING_REQUIRED: Result needs a type, as in type = "object", or the Properties of an object',
    ],
  ])('rejects a workflow %s, since every workflow says what it returns', async (_what, result, expected) => {
    const script = `Project {
  title = "Result"
  Listeners [
    HttpListener(api) {
      Config {
        port = 8080
      }
      Routes [
        Route(ping) {
          method = "GET"
          path = "/ping"
          Handlers [
            Handler {
              Workflow(@ping)
            }
          ]
        }
      ]
    }
  ]
  Workflows [
    Workflow(ping) {
      ${result}
      Steps [
        DataStep(pong) {
          resolver = {{ true }}
        }
      ]
    }
  ]
}`;
    const runtime = await Runtime.create(services, { env, read: () => Promise.resolve(script) });
    const { diagnostics } = await runtime.validate('result.tess');
    await runtime.close();
    expect(diagnostics.map(({ code, message }) => `${code}: ${message}`)).toEqual([expected]);
  });

  it('calls another system through a connector', async () => {
    const other = createHttpServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ path: request.url }));
    });
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const address = other.address();
    const otherPort = typeof address === 'object' && address !== null ? address.port : 0;
    const port = await freePort();
    const script = `Project {
  title = "Connector"
  Connectors [
    HttpConnector(other) {
      Config {
        baseUrl = "http://127.0.0.1:${otherPort}"
      }
    }
  ]
  Listeners [
    HttpListener(api) {
      Config {
        port = ${port}
      }
      Routes [
        Route(call) {
          method = "GET"
          path = "/call"
          Handlers [
            Handler {
              Workflow(@call)
              Responders [
                Responder(ok) {
                  body = {{ workflow.data }}
                }
              ]
            }
          ]
        }
      ]
    }
  ]
  Workflows [
    Workflow(call) {
      Result {
        type = "any"
      }
      Steps [
        ConnectorStep(other) {
          connector = @other
          options = {
            method = "GET"
            path = "/stock"
          }
        }
      ]
    }
  ]
}`;
    try {
      const runtime = await Runtime.create(services, { env, read: () => Promise.resolve(script) });
      running.push(runtime);
      const { diagnostics } = await runtime.start('connector.tess');
      expect(diagnostics).toEqual([]);
      const response = await fetch(`http://127.0.0.1:${port}/call`);
      expect(await response.json()).toEqual({ path: '/stock' });
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
  });

  it("tries a call that failed again, as its connector's Config says", async () => {
    // Drops the first connection, as a network failure would, and answers the next.
    let received = 0;
    const flaky = createHttpServer((request, response) => {
      received += 1;
      if (received === 1) {
        request.socket.destroy();
        return;
      }
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ received }));
    });
    await new Promise<void>((resolve) => flaky.listen(0, '127.0.0.1', resolve));
    const address = flaky.address();
    const flakyPort = typeof address === 'object' && address !== null ? address.port : 0;
    const port = await freePort();
    const script = `Project {
  title = "Retries"
  Config {
    retries = "1"
  }
  Connectors [
    HttpConnector(flaky) {
      Config {
        baseUrl = "http://127.0.0.1:${flakyPort}"
        retryCount = {{ Number(config.retries) }}
        retryDelay = 10
      }
    }
  ]
  Listeners [
    HttpListener(api) {
      Config {
        port = ${port}
      }
      Routes [
        Route(call) {
          method = "GET"
          path = "/call"
          Handlers [
            Handler {
              Workflow(@call)
              Responders [
                Responder(ok) {
                  body = {{ workflow.data }}
                }
              ]
            }
          ]
        }
      ]
    }
  ]
  Workflows [
    Workflow(call) {
      Result {
        type = "any"
      }
      Steps [
        ConnectorStep(flaky) {
          connector = @flaky
          options = {
            method = "GET"
            path = "/stock"
          }
        }
      ]
    }
  ]
}`;
    try {
      const runtime = await Runtime.create(services, {
        env: { LOG_LEVEL: 'info' },
        read: () => Promise.resolve(script),
      });
      const lines = await linesOn(process.stdout, async () => {
        try {
          const { diagnostics } = await runtime.start('retries.tess');
          expect(diagnostics).toEqual([]);
          const response = await fetch(`http://127.0.0.1:${port}/call`);
          expect(await response.json()).toEqual({ received: 2 });
        } finally {
          await runtime.close();
        }
      });
      const events = lines
        .map((line) => JSON.parse(line) as { event?: { name?: string } })
        .flatMap(({ event }) => (event?.name === undefined ? [] : [event.name]));
      expect(events).toEqual(['call.retried', 'request.completed']);
    } finally {
      await new Promise((resolve) => flaky.close(resolve));
    }
  });

  it('runs one service at a time', async () => {
    const runtime = await helloOn(await freePort());
    running.push(runtime);
    await runtime.start(hello);
    await expect(runtime.start(hello)).rejects.toThrow('The runtime is already running a service');
  });
});

describe('Runtime.close', () => {
  it('stops the service that started', async () => {
    const port = await freePort();
    const runtime = await helloOn(port);
    await runtime.start(hello);
    await runtime.close();
    await expect(fetch(`http://127.0.0.1:${port}/hello`, { method: 'POST' })).rejects.toThrow();
  });
});

describe('the app log', () => {
  type Line = {
    level: string;
    stream: string;
    message: string;
    event?: { name?: string };
    component?: string;
    session?: Record<string, unknown>;
    workflow?: { id: string; stepId?: string };
  };

  // The log records written to a stream while `fn` runs.
  async function recordsOn(stream: NodeJS.WriteStream, fn: () => Promise<void>): Promise<Line[]> {
    const lines = await linesOn(stream, fn);
    return lines.filter((line) => line.startsWith('{')).map((line) => JSON.parse(line) as Line);
  }

  // The hello example with `edit` applied, answering one request.
  async function greet(edit: (source: string) => string, logLevel: string): Promise<void> {
    const port = await freePort();
    const runtime = await Runtime.create(services, {
      env: { LOG_LEVEL: logLevel, PORT: String(port) },
      read: async (path) => edit(await readFile(path, 'utf8')),
    });
    try {
      const { diagnostics } = await runtime.start(hello);
      expect(diagnostics).toEqual([]);
      const response = await fetch(`http://127.0.0.1:${port}/hello`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Ada' }),
      });
      expect(response.status).toBe(200);
    } finally {
      await runtime.close();
    }
  }

  it('goes with the system log, at its level, until the script configures one', async () => {
    const records = await recordsOn(process.stdout, () => greet((source) => source, 'info'));
    const app = records.filter(({ stream }) => stream === 'app');
    expect(app.map(({ event }) => event?.name)).toEqual(['request.completed']);
    expect(app[0]).toMatchObject({
      level: 'INFO',
      message: 'The request was answered',
      event: { type: 'HttpListener', data: { route: 'hello', responder: 'greeting', statusCode: 200 } },
      component: 'api',
      session: { id: expect.any(String) },
    });
    // The listener reports the request after its workflow has ended.
    expect(app[0]).not.toHaveProperty('workflow');
    expect(records.some(({ stream }) => stream === 'system')).toBe(true);
  });

  it("goes to the script's sinks, from its level, with what log steps and logLevel add", async () => {
    const edit = (source: string): string =>
      source
        .replace(
          '  Listeners [',
          `  Logger {
    level = "warn"

    Sinks [
      ConsoleSink {
        output = "stderr"
      }
    ]
  }

  Listeners [`,
        )
        .replace(
          '      Steps [',
          `      Steps [
        LogStep(note) {
          level = "warn"
          message = "Greeting someone"
          data = {{ params.name }}
        }`,
        )
        .replace('        DataStep(message) {', '        DataStep(message) {\n          logLevel = "debug"');
    const records = await recordsOn(process.stderr, () => greet(edit, 'fatal'));
    expect(records.map(({ stream, event }) => `${stream} ${event?.name}`)).toEqual([
      'app outcome.logged',
      'app step.started',
      'app step.completed',
    ]);
    expect(records[0]).toMatchObject({
      level: 'WARN',
      message: 'Greeting someone',
      event: { type: 'LogStep', data: 'Ada' },
      component: 'note',
      session: { id: expect.any(String) },
      workflow: { id: 'greet', stepId: 'note' },
    });
    expect(records[2]).toMatchObject({
      level: 'DEBUG',
      event: { data: { output: { message: 'Hello, Ada!' } } },
      workflow: { stepId: 'message' },
    });
    expect(JSON.stringify(records)).not.toContain('logLevel');
  });

  it("ties every record of a request to its session, with what the listener's session mapping gives", async () => {
    const edit = (source: string): string =>
      source.replace(
        '    HttpListener(api) {',
        `    HttpListener(api) {
      Session {
        caller = {{ request.body.name }}
        absent = {{ request.headers["x-absent"] }}
      }`,
      );
    const records = await recordsOn(process.stdout, () => greet(edit, 'debug'));
    const app = records.filter(({ stream }) => stream === 'app');
    expect(app.map(({ event }) => event?.name)).toEqual([
      'request.received',
      'workflow.started',
      'step.started',
      'step.completed',
      'workflow.completed',
      'request.completed',
    ]);
    const [first] = app;
    expect(first?.session).toEqual({ id: expect.any(String), caller: 'Ada' });
    expect(app.every(({ session }) => JSON.stringify(session) === JSON.stringify(first?.session))).toBe(true);
  });
});
