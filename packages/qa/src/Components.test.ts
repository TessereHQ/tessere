import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// The components end to end, on the distribution of the end-to-end tests
// (NFR-019): an agent, MCP, the filesystem, and the system log the
// distribution configures, as the Standard Distribution does (RT-016). How
// the runtime engine runs a script is tested in @tessere/runtime, on a
// distribution of its tests' own.
//
// Every script these tests run, and every file it reads, is the test's own,
// written to a directory of its own, so that what the examples and the docs
// hold can't change what is tested (NFR-018).

// Indents every line of a script's text by `by` spaces, so that it can be
// put at a depth of a script, in the indented syntax (DSL-032).
function indent(text: string, by: number): string {
  return text
    .split('\n')
    .map((line) => (line === '' ? line : ' '.repeat(by) + line))
    .join('\n');
}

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

// Calls `start` with a port that is free, and again with another, up to
// three times in all, while what it starts can't listen on the port because
// it was taken: freePort() lets the port go before then, and another process
// can take it in between (EADDRINUSE). Gives the port, and what `start` gave.
async function onFreePort<T>(start: (port: number) => Promise<T>): Promise<[number, T]> {
  for (let attempt = 1; ; attempt += 1) {
    const port = await freePort();
    try {
      return [port, await start(port)];
    } catch (error) {
      if (attempt === 3 || !portTaken(error)) {
        throw error;
      }
    }
  }
}

// Whether an error, or one that caused it, says that a port was taken.
function portTaken(error: unknown): boolean {
  return error instanceof Error && (error.message.includes('EADDRINUSE') || portTaken(error.cause));
}

// The lines written to a stream while `fn` runs, such as log records.
async function linesOn(stream: NodeJS.WriteStream, fn: () => Promise<void>): Promise<string[]> {
  const written: string[] = [];
  const spy = jest.spyOn(stream, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
    // Without color, which a sink adds when the tests run in a terminal.
    written.push(stripVTControlCharacters(String(chunk)));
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

// Runtimes whose service started, closed after each test, and the
// directories the test wrote to, removed after it.
const running: Runtime[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((runtime) => runtime.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// A directory of the test's own, removed after it.
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-runtime-'));
  dirs.push(dir);
  return dir;
}

// Writes `files`, at their paths relative to it, to a directory of the
// test's own, and gives the directory.
async function writeProject(files: Record<string, string>): Promise<string> {
  const dir = await tempDir();
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

// Writes a script, as index.tess, with the files beside it that it reads,
// and gives its path.
async function writeScript(source: string, beside: Record<string, string> = {}): Promise<string> {
  return join(await writeProject({ ...beside, 'index.tess': source }), 'index.tess');
}

// The smallest service that does something: a route whose handler runs a
// workflow, and a responder that turns its result into the response.
const HELLO = `Project
  title = "Hello"

  Config
    port = %env(PORT, "8080")%
    greeting = "Hello"

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(hello)
        method = "POST"
        path = "/hello"

        Handlers
          Handler
            Workflow(@greet)
              params
                name = {{ request.body?.name }}

            Responders
              Responder(greeting)
                body
                  message = {{ workflow.message }}

  Workflow(greet)
    Params
      name: string

    Result
      message: string

    Steps
      DataStep(message)
        resolver = {{
            return {
              message: \`\${config.greeting}, \${params.name}!\`
            }
          }}
`;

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

// A stand-in for the OpenAI Responses API, which answers with the next of the
// responses it is given and keeps each request it receives. A response that
// is `'never'` is not given: the request waits, until its client gives up on
// it, which `abandoned` counts.
async function openAIStandIn(
  replies: (((request: { input: Record<string, unknown>[] }) => Record<string, unknown>[]) | 'never')[],
): Promise<{
  url: string;
  requests: Record<string, unknown>[];
  abandoned: () => number;
  close: () => Promise<void>;
}> {
  const requests: Record<string, unknown>[] = [];
  let abandoned = 0;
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
      const next = replies.shift();
      if (next === 'never') {
        response.on('close', () => {
          abandoned += 1;
        });
        return;
      }
      const output = next?.(parsed) ?? [];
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
    abandoned: () => abandoned,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        // A request that was never answered would keep the server open.
        server.closeAllConnections();
      }),
  };
}

// A workflow that agents and MCP clients use as a tool.
const SHIPPING_COST = `Workflow(shipping-cost)
  description = "Calculates the cost of shipping a parcel, in euros"

  Params
    weight: number
      exclusiveMinimum = 0
      description = "The parcel's weight in kilograms"
    country: "NL" | "DE" | "FR"
      description = "The destination, as an ISO country code"

  Result
    cost: number
    currency: "EUR"

    resolver = {{
      const rates = {
        NL: { base: 4.5, perKg: 1 },
        DE: { base: 5.5, perKg: 2 },
        FR: { base: 6, perKg: 2.5 }
      }
      const rate = rates[params.country]
      return { cost: rate.base + rate.perKg * params.weight, currency: "EUR" }
    }}`;

// An agent that a route hands a question to, which uses a workflow as a tool
// and answers in a fixed shape, and a page to chat with it. The model's API
// is at OPENAI_BASE_URL, which the tests point at a stand-in.
const AGENT = `Project
  title = "Shipping assistant"

  Config
    port = %env(PORT, "8080")%
    openai_api_key = %env(OPENAI_API_KEY)%
    openai_url = %env(OPENAI_BASE_URL)%

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(chat)
        method = "GET"
        path = "/"

        Handlers
          Handler
            Responders
              Responder(page)
                headers
                  "content-type" = "text/html; charset=utf-8"
                body = %file("chat.html")%

      Route(ask)
        method = "POST"
        path = "/ask"

        Handlers
          Handler
            Agent(@shipping-assistant)
              params
                question = {{ request.body?.question }}
                history = {{ request.body?.history ?? [] }}

              Stream
                events = ["tool.started", "tool.completed"]

            Responders
              Responder(answer)
                body
                  answer = {{ agent.answer }}

  OpenAIModel(agent-model)
    Config
      apiKey = {{ config.openai_api_key }}
      model = "gpt-test"
      baseUrl = {{ config.openai_url }}

  Agent(shipping-assistant)
    description = "Answers questions about shipping costs"
    model = @agent-model
    instructions = %file("INSTRUCTIONS.md")%
    messages = {{ params.history }}
    prompt = {{ params.question }}
    maxTurns = 4

    Params
      question: string
      history?:
        - role: "user" | "assistant"
          text: string

    Result
      answer: string

    Tools
      Workflow(@shipping-cost)

${indent(SHIPPING_COST, 2)}
`;

// The files beside the agent's script, which it reads when it starts.
const CHAT_PAGE = '<!doctype html>\n<title>Shipping assistant</title>\n<p>Ask about shipping a parcel.</p>\n';
const AGENT_FILES = {
  'chat.html': CHAT_PAGE,
  'INSTRUCTIONS.md': 'You answer questions about shipping parcels. Use shipping-cost for every price.\n',
};

describe('an agent', () => {
  it('validates without the environment variables it reads, which only starting needs', async () => {
    const runtime = await Runtime.create(distribution, { env });
    const { diagnostics } = await runtime.validate(await writeScript(AGENT, AGENT_FILES));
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
      const [port, { diagnostics }] = await onFreePort(async (port) => {
        const runtime = await Runtime.create(distribution, {
          env: { ...env, PORT: String(port), OPENAI_API_KEY: 'test-key', OPENAI_BASE_URL: openAI.url },
        });
        running.push(runtime);
        return runtime.start(await writeScript(AGENT, AGENT_FILES));
      });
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
      const [port, { diagnostics }] = await onFreePort(async (port) => {
        const runtime = await Runtime.create(distribution, {
          env: { ...env, PORT: String(port), OPENAI_API_KEY: 'test-key', OPENAI_BASE_URL: openAI.url },
        });
        running.push(runtime);
        return runtime.start(await writeScript(AGENT, AGENT_FILES));
      });
      expect(diagnostics).toEqual([]);

      const page = await fetch(`http://127.0.0.1:${port}/`);
      expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(await page.text()).toBe(CHAT_PAGE);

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

// An MCP server: two workflows, offered as tools to MCP clients.
const MCP_SERVER = `Project
  title = "Shipping tools"

  Config
    port = %env(PORT, "8080")%

  McpListener(shipping)
    description = "Shipping costs and delivery times"

    Config
      port = {{ config.port }}

    Tools
      Workflow(@shipping-cost)

      // A tool can describe itself to clients in words of its own.
      Workflow(@delivery-time)
        description = "Tells how many working days a parcel takes to arrive"

${indent(SHIPPING_COST, 2)}

  Workflow(delivery-time)
    description = "The delivery time to a country"

    Params
      country: "NL" | "DE" | "FR"
        description = "The destination, as an ISO country code"

    Result
      days: integer

      resolver = {{ ({ days: { NL: 1, DE: 2, FR: 3 }[params.country] }) }}
`;

describe('an MCP server', () => {
  it('offers its workflows as tools to MCP clients', async () => {
    const [port, { diagnostics }] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, { env: { ...env, PORT: String(port) } });
      running.push(runtime);
      return runtime.start(await writeScript(MCP_SERVER));
    });
    expect(diagnostics).toEqual([]);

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

  // An MCP server on a loopback address, for the hosts its environment
  // names, and the web pages its script does.
  const LOCAL_MCP_SERVER = `Project
  title = "Shipping tools"

  Config
    port = %env(PORT, "8080")%
    mcp_hosts = %env(MCP_HOSTS, "localhost")%

  McpListener(shipping)
    Config
      port = {{ config.port }}
      host = "127.0.0.1"
      allowedHosts = {{ config.mcp_hosts }}
      allowedOrigins = ["app.example.com", "moz-extension://*"]

    Tools
      Workflow(@delivery-time)

  Workflow(delivery-time)
    description = "The delivery time to a country"

    Params
      country: "NL" | "DE" | "FR"

    Result
      days: integer

      resolver = {{ ({ days: { NL: 1, DE: 2, FR: 3 }[params.country] }) }}
`;

  it('refuses a web page or a host that its Config does not allow (LMCP-009)', async () => {
    const script = await writeScript(LOCAL_MCP_SERVER);
    const [port, { diagnostics }] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: { ...env, PORT: String(port), MCP_HOSTS: 'localhost, mcp.example.com' },
      });
      running.push(runtime);
      return runtime.start(script);
    });
    expect(diagnostics).toEqual([]);

    // The status of a tools/list with the headers given, the Host header
    // too, which fetch sends as the address it connects to.
    const status = (headers: Record<string, string>) =>
      new Promise<number | undefined>((resolve, reject) => {
        const request = httpRequest(
          {
            host: '127.0.0.1',
            port,
            path: '/mcp',
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
              'mcp-protocol-version': '2025-06-18',
              ...headers,
            },
          },
          (response) => {
            response.resume();
            response.on('end', () => {
              resolve(response.statusCode);
            });
          },
        );
        request.on('error', reject);
        request.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
      });

    expect(await status({ host: 'mcp.example.com' })).toBe(200);
    expect(await status({ host: `localhost:${port}`, origin: 'https://app.example.com' })).toBe(200);
    expect(await status({ host: `127.0.0.1:${port}` })).toBe(403);
    expect(await status({ host: `localhost:${port}`, origin: 'https://evil.example' })).toBe(403);
  });

  it("doesn't start with an entry of allowedHosts that is not a host name (LMCP-010)", async () => {
    const runtime = await Runtime.create(distribution, {
      env: { ...env, PORT: '0', MCP_HOSTS: 'localhost, https://mcp.example.com' },
    });
    running.push(runtime);
    await expect(runtime.start(await writeScript(LOCAL_MCP_SERVER))).rejects.toThrow(
      "The MCP listener 'shipping': each of allowedHosts must be a host name or an IP address, such as " +
        "mcp.example.com, without a scheme or a port, not 'https://mcp.example.com'",
    );
  });
});

// An MCP client: a workflow and an agent that use the tools of the MCP
// server at SHIPPING_MCP_URL.
const MCP_CLIENT = `Project
  title = "Shipping desk"

  Config
    port = %env(PORT, "8081")%
    shipping_url = %env(SHIPPING_MCP_URL)%
    // Only the agent calls the model, so the tests that don't ask it set
    // neither.
    openai_api_key = %env(OPENAI_API_KEY, "not-set")%
    openai_url = %env(OPENAI_BASE_URL, "http://127.0.0.1:9/v1")%

  McpConnector(shipping)
    description = "The shipping tools of another service"

    Config
      url = {{ config.shipping_url }}
      timeout = 10000

  OpenAIModel(openai)
    Config
      apiKey = {{ config.openai_api_key }}
      model = "gpt-test"
      baseUrl = {{ config.openai_url }}

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(quote)
        method = "POST"
        path = "/quote"

        Handlers
          Handler
            Workflow(@quote)
              params
                weight = {{ request.body?.weight }}
                country = {{ request.body?.country }}

            Responders
              Responder(quote)
                body = {{ workflow }}

      Route(ask)
        method = "POST"
        path = "/ask"

        Handlers
          Handler
            Agent(@shipping-assistant)
              params
                question = {{ request.body?.question }}

            Responders
              Responder(answer)
                body
                  answer = {{ agent.answer }}

  Agent(shipping-assistant)
    description = "Answers questions about shipping costs and delivery times"
    model = @openai
    instructions = "You answer questions about shipping parcels. Use the tools for costs and delivery times."
    prompt = {{ params.question }}
    maxTurns = 4

    Params
      question: string

    Result
      answer: string

    Tools
      Connector(@shipping)
        include = ["shipping-cost", "delivery-time"]

  Workflow(quote)
    description = "Quotes the cost of shipping a parcel, from the shipping server"

    Params
      weight: number
        exclusiveMinimum = 0
      country: "NL" | "DE" | "FR"

    Result
      cost: number
      currency: string

      resolver = {{ state.cost.structuredContent }}

    Steps
      ConnectorStep(cost)
        connector = @shipping
        options
          tool = "shipping-cost"
          arguments
            weight = {{ params.weight }}
            country = {{ params.country }}
`;

describe('an MCP client', () => {
  // The MCP server, and the client pointed at it, each on a port that is free.
  async function startBoth(extra: Record<string, string> = {}) {
    const [serverPort, served] = await onFreePort(async (port) => {
      const server = await Runtime.create(distribution, { env: { ...env, PORT: String(port) } });
      running.push(server);
      return server.start(await writeScript(MCP_SERVER));
    });
    expect(served.diagnostics).toEqual([]);
    const [port, { diagnostics }] = await onFreePort(async (port) => {
      const client = await Runtime.create(distribution, {
        env: { ...env, PORT: String(port), SHIPPING_MCP_URL: `http://127.0.0.1:${serverPort}/mcp`, ...extra },
      });
      running.push(client);
      return client.start(await writeScript(MCP_CLIENT));
    });
    expect(diagnostics).toEqual([]);
    const post = (path: string, body: unknown) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    return { post };
  }

  it("quotes through its workflow, which calls the other server's tool", async () => {
    const { post } = await startBoth();
    const ok = await post('/quote', { weight: 2, country: 'DE' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ cost: 9.5, currency: 'EUR' });
    // The script maps the body without checking it, so a weight the
    // workflow's Params refuse is the script's mistake (LSN-009).
    expect((await post('/quote', { weight: 0, country: 'DE' })).status).toBe(500);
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
      const { post } = await startBoth({ OPENAI_API_KEY: 'test-key', OPENAI_BASE_URL: openAI.url });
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

// A service that handles files under FILES_ROOT: an order dropped into the
// inbox gets its receipt written to the outbox, and is moved to done. A route
// reads the receipts back, and lets a name try to leave the root.
const FILES = `Project
  title = "Hello, files"

  Config
    files_root = %env(FILES_ROOT)%
    port = %env(PORT, "8080")%

  Logger
    level = "info"

    Sinks
      ConsoleSink
        output = "stderr"
        format = "pretty"

  FilesystemConnector(files)
    Config
      root = {{ config.files_root }}
      createRoot = true

  FilesystemListener(inbox)
    Config
      root = {{ config.files_root }}
      createRoot = true
      settle = 500
      poll = 100

    Watchers
      Watcher(orders)
        paths = ["inbox/*.json"]
        on = ["created"]
        existing = true

        Workflow(@process-order)
          params
            path = {{ file.path }}
            name = {{ file.name }}

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(receipts)
        method = "GET"
        path = "/receipts"

        Handlers
          Handler
            Workflow(@list-receipts)

            Responders
              Responder(list)
                body = {{ workflow }}

      Route(receipt)
        method = "GET"
        path = "/receipt"

        Handlers
          Handler
            // The name is deliberately not checked, so that the connector
            // has to refuse one that leaves the root.
            Workflow(@get-receipt)
              params
                name = {{ request.query.name }}

            Responders
              Responder(found)
                condition = {{ workflow.found }}
                body = {{ workflow.receipt }}
              Responder(missing)
                statusCode = 404
                body
                  message = "No such receipt"

  Workflow(process-order)
    Params
      path: string
      name: string

    Result
      receipt: string

      resolver = {{ ({ receipt: state.receipt.path }) }}

    Steps
      ConnectorStep(order)
        connector = @files
        options
          operation = "read"
          path = {{ params.path }}
          format = "json"

      DataStep(total)
        resolver = {{ state.order.content.items.reduce((sum, item) => sum + item.quantity * item.price, 0) }}

      ConnectorStep(receipt)
        connector = @files
        options
          operation = "write"
          path = {{ \`outbox/\${params.name}\` }}
          content = {{ ({ order: state.order.content.id, customer: state.order.content.customer, total: state.total }) }}

      ConnectorStep(archive)
        connector = @files
        options
          operation = "move"
          from = {{ params.path }}
          to = {{ \`done/\${params.name}\` }}
          overwrite = true

  Workflow(list-receipts)
    Result
      receipts: [string]

      resolver = {{ ({ receipts: (state.listing?.entries ?? []).map((entry) => entry.name) }) }}

    Steps
      ConnectorStep(outbox)
        connector = @files
        options
          operation = "stat"
          path = "outbox"

      ConnectorStep(listing)
        condition = {{ state.outbox.exists }}
        connector = @files
        options
          operation = "list"
          path = "outbox"
          pattern = "*.json"
          type = "file"

  Workflow(get-receipt)
    Params
      name: string

    Result
      found: boolean
      receipt?: any

      resolver = {{ state.receipt === null ? { found: false } : { found: true, receipt: state.receipt.content } }}

    Steps
      ConnectorStep(receipt_file)
        connector = @files
        options
          operation = "stat"
          path = {{ \`outbox/\${params.name}\` }}

      ConnectorStep(receipt)
        condition = {{ state.receipt_file.exists && state.receipt_file.type === 'file' }}
        connector = @files
        options
          operation = "read"
          path = {{ \`outbox/\${params.name}\` }}
          format = "json"
`;

// An order to drop into the inbox: 2 × 4.5 + 1 × 25 makes a total of 34.
const ORDER = JSON.stringify({
  id: 'order-1',
  customer: 'Ada',
  items: [
    { product: 'Earl Grey', quantity: 2, price: 4.5 },
    { product: 'Teapot', quantity: 1, price: 25 },
  ],
});

// The listener polls, because these tests are about what the runtime does with
// the files it reports, not about the system's notifications: on macOS, those
// can miss a file written just after its directory is created.
// FileWatcher.test.ts in listener-filesystem tests the notifications.
describe('a filesystem listener and connector', () => {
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

  it('turns an order dropped into its inbox into a receipt, and refuses a path that leaves its root', async () => {
    const files = await tempDir();
    const file = await writeScript(FILES);
    const [, app] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, { env: { ...env, PORT: String(port), FILES_ROOT: files } });
      const url = `http://127.0.0.1:${port}`;
      return linesOn(process.stderr, async () => {
        try {
          const { diagnostics } = await runtime.start(file);
          expect(diagnostics).toEqual([]);
          expect(await (await fetch(`${url}/receipts`)).json()).toEqual({ receipts: [] });

          await mkdir(join(files, 'inbox'));
          await writeFile(join(files, 'inbox', 'order-1.json'), ORDER);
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
  });

  it('handles the orders already in its inbox when it starts', async () => {
    const files = await tempDir();
    await mkdir(join(files, 'inbox'));
    await writeFile(join(files, 'inbox', 'order-1.json'), ORDER);
    const file = await writeScript(FILES);
    await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, { env: { ...env, PORT: String(port), FILES_ROOT: files } });
      await linesOn(process.stderr, async () => {
        try {
          await runtime.start(file);
          await until(() => exists(join(files, 'done', 'order-1.json')));
        } finally {
          await runtime.close();
        }
      });
    });
    expect(await exists(join(files, 'outbox', 'order-1.json'))).toBe(true);
  });
});

// Workflows whose steps call a workflow and an agent, halt, and say what they
// store. The session workflow marks its token sensitive, and so does login,
// whose halt gives one too. Login's steps describe values that share the
// names of their properties, and of each other. Its last step reads a
// property the session doesn't have. And ask gives its agent a question that
// is no string, which the agent rejects before it asks its model anything.
const STEPS = `Project
  title = "Steps"

  Config
    port = %env(PORT, "8080")%

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(login)
        method = "GET"
        path = "/login"

        Handlers
          Handler
            Workflow(@login)
              params
                user = {{ request.query.user }}

            Responders
              Responder(session)
                body = {{ workflow }}

      Route(ask)
        method = "GET"
        path = "/ask"

        Handlers
          Handler
            Workflow(@ask)

            Responders
              Responder(answer)
                body = {{ workflow }}

  OpenAIModel(model)
    Config
      apiKey = "unused"
      model = "gpt-test"
      baseUrl = "http://127.0.0.1:9"

  Agent(assistant)
    description = "Answers a question"
    model = @model
    instructions = "Answer the question."
    prompt = {{ params.question }}

    Params
      question: string

    Result
      answer: string

  Workflow(ask)
    Result: any

    Steps
      AgentStep(reply)
        agent = @assistant
        params
          question = {{ 42 }}

  Workflow(session)
    Params
      user: string

    Result
      id: string
      token: string
        sensitive = true

      resolver = {{ ({ id: \`s-\${params.user}\`, token: "s3cret-call" }) }}

  Workflow(login)
    Params
      user: string

    Result
      blocked?: boolean
      id?: string
      token?: string
        sensitive = true
      note?: any

      resolver = {{ ({ id: state.id.id, token: state.session.token, note: state.note }) }}

    Steps
      HaltStep(blocked)
        condition = {{ params.user === "mallory" }}
        resolver = {{ ({ blocked: true, token: "s3cret-halt" }) }}

      WorkflowStep(session)
        workflow = @session
        params
          user = {{ params.user }}

        Result
          id: string
          token: string

      DataStep(id)
        resolver = {{ ({ id: state.session.id, session: { id: state.session.id } }) }}

        Result
          id: string
          session:
            id: string

      DataStep(note)
        resolver = {{ state.session.note }}
`;

describe('the steps of a workflow', () => {
  it("say what they store with properties named as a step, and as another step's", async () => {
    const runtime = await Runtime.create(distribution, { env });
    const { diagnostics } = await runtime.validate(await writeScript(STEPS));
    await runtime.close();
    // A step's id is still its own, at any depth: only steps count (WF-022).
    expect(diagnostics).toEqual([]);
  });

  it('keep what a Result marks sensitive out of the log, store null for undefined, and fail for parameters their agent rejects', async () => {
    const file = await writeScript(STEPS);
    const answers: Record<string, [number, unknown]> = {};
    const [, lines] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: { LOG_LEVEL: 'debug', LOG_FORMAT: 'json', PORT: String(port) },
      });
      return linesOn(process.stdout, async () => {
        try {
          const { diagnostics } = await runtime.start(file);
          expect(diagnostics).toEqual([]);
          for (const path of ['/login?user=ada', '/login?user=mallory', '/ask']) {
            const response = await fetch(`http://127.0.0.1:${port}${path}`);
            answers[path] = [response.status, await response.json()];
          }
        } finally {
          await runtime.close();
        }
      });
    });
    expect(answers).toEqual({
      // The callers get the results whole. The step that read a property the
      // session doesn't have stored null, not an empty object.
      '/login?user=ada': [200, { id: 's-ada', token: 's3cret-call', note: null }],
      '/login?user=mallory': [200, { blocked: true, token: 's3cret-halt' }],
      // The script gave the agent its question, so the request is not at
      // fault: parameters the script gives are its own mistake (LSN-009).
      '/ask': [500, { message: 'Internal Server Error' }],
    });

    const records = lines.map((line) => JSON.parse(line) as LogLine & { workflow?: { stepId?: string } });
    const outputs = records
      .filter(({ event }) => event?.name === 'step.completed')
      .map(({ workflow, event }) => [workflow?.stepId, event?.data?.output]);
    // The log has neither token: not from the step that called the session
    // workflow, whose Result marks it, nor from the halt, whose result is
    // login's, nor from anything else.
    expect(Object.fromEntries(outputs)).toEqual({
      session: { id: 's-ada' },
      id: { id: 's-ada', session: { id: 's-ada' } },
      note: null,
      blocked: { blocked: true },
    });
    expect(lines.join('\n')).not.toContain('s3cret');
    expect(records.find(({ event }) => event?.name === 'workflow.failed')?.event?.data).toMatchObject({
      step: 'reply',
      error: { code: 'WORKFLOW_STEP_INVALID_PARAMS' },
    });
  });
});

// A switch that chooses a price by a customer's tier: a case of several
// values, with a bundle as its step; one of one value, without an id; one
// that halts and one that fails; and its Default. A second switch has no
// Default, so that a value no case matches gives null.
const PRICES = `Project
  title = "Prices"

  Config
    port = %env(PORT, "8080")%

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(price)
        method = "GET"
        path = "/price"

        Handlers
          Handler
            Workflow(@pricing)
              params
                tier = {{ request.query.tier }}

            Responders
              Responder(price)
                body = {{ workflow }}

  Workflow(pricing)
    Params
      tier?: string

    Result: any
      resolver = {{ ({ price: state.price, note: state.note, seen: Object.keys(state) }) }}

    Steps
      SwitchStep(price)
        value = {{ params.tier }}
        Result: number

        Cases
          Case(premium)
            oneOf = ["gold", "platinum"]
            BundleStep
              Steps
                DataStep(base)
                  resolver = 100

                DataStep(discount)
                  resolver = {{ state.base * 0.3 }}

              resolver = {{ state.base - state.discount }}

          Case
            equals = "silver"
            DataStep
              resolver = 80

          Case(closed)
            equals = "closed"
            HaltStep
              resolver = {{ ({ closed: true }) }}

          Case(broken)
            equals = "broken"
            DataStep
              resolver = {{ params.tier.missing.deeper }}

        Default
          DataStep
            resolver = 90

      SwitchStep(note)
        value = {{ state.price }}

        Cases
          Case
            equals = 80
            DataStep
              resolver = "The silver price"
`;

describe('a switch step', () => {
  it('validates, and reports what it can tell never decides anything', async () => {
    const runtime = await Runtime.create(distribution, { env });
    try {
      expect((await runtime.validate(await writeScript(PRICES))).diagnostics).toEqual([]);
      const wrong = PRICES.replace(
        '          Case\n            equals = "silver"\n            DataStep\n',
        ['          Case\n            equals = "silver"\n            DataStep(silver)\n'].join(''),
      )
        .replace('Case(closed)', 'Case(default)')
        .replace('            equals = "broken"\n', '            equals = "broken"\n            oneOf = ["gold"]\n')
        .replace(
          '        Default\n',
          '          Case(again)\n            oneOf = ["silver", "silver"]\n            DataStep\n              resolver = 1\n\n        Default\n',
        );
      const { diagnostics } = await runtime.validate(await writeScript(wrong));
      expect(diagnostics.map(({ code, severity, message }) => [code, severity, message])).toEqual(
        expect.arrayContaining([
          ['DSL_ID_REQUIRED', 'error', "DataStep takes no id in Case: its value isn't stored under an id of its own"],
          ['DSL_INVALID_VALUE', 'error', "Case cannot have the id 'default', which is reserved: default"],
          ['DSL_EXCLUSIVE', 'error', expect.stringContaining('equals') as unknown],
          ['DSL_NO_EFFECT', 'warning', 'Case(again) gives "silver" twice'],
          [
            'DSL_NO_EFFECT',
            'warning',
            'Case(again) is never reached: a Case above it takes every value that Case(again) matches',
          ],
        ]),
      );
    } finally {
      await runtime.close();
    }
  });

  it("stores the value of the case's step under its own id, and says which case ran", async () => {
    const file = await writeScript(PRICES);
    const answers: Record<string, [number, unknown]> = {};
    const [, lines] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: { LOG_LEVEL: 'debug', LOG_FORMAT: 'json', PORT: String(port) },
      });
      return linesOn(process.stdout, async () => {
        try {
          const { diagnostics } = await runtime.start(file);
          expect(diagnostics).toEqual([]);
          for (const tier of ['gold', 'silver', 'bronze', 'closed', 'broken', '']) {
            const response = await fetch(`http://127.0.0.1:${port}/price${tier === '' ? '' : `?tier=${tier}`}`);
            answers[tier] = [response.status, await response.json()];
          }
        } finally {
          await runtime.close();
        }
      });
    });
    const seen = ['price', 'note'];
    expect(answers).toEqual({
      // The bundle's steps are its own, and the case's step stores nothing
      // under an id of its own: the state holds the two switches alone.
      gold: [200, { price: 70, note: null, seen }],
      silver: [200, { price: 80, note: 'The silver price', seen }],
      bronze: [200, { price: 90, note: null, seen }],
      closed: [200, { closed: true }],
      broken: [500, { message: 'Internal Server Error' }],
      // No tier is undefined, which no case matches: the Default runs.
      '': [200, { price: 90, note: null, seen }],
    });

    const records = lines.map(
      (line) => JSON.parse(line) as LogLine & { workflow?: { stepId?: string }; trace?: unknown },
    );
    const started = records
      .filter(({ event }) => event?.name === 'step.started')
      .map(({ workflow, event }) => [workflow?.stepId, event?.data]);
    // The switch says which case it runs: the case's id, else its position,
    // or default; one that matches nothing says none. The step of a case has
    // no events of its own, while the steps of a bundle in a case have theirs.
    expect(started).toEqual([
      ['price', { type: 'SwitchStep', case: 'premium' }],
      ['base', { type: 'DataStep' }],
      ['discount', { type: 'DataStep' }],
      ['note', { type: 'SwitchStep' }],
      ['price', { type: 'SwitchStep', case: '1' }],
      ['note', { type: 'SwitchStep', case: '0' }],
      ['price', { type: 'SwitchStep', case: 'default' }],
      ['note', { type: 'SwitchStep' }],
      ['price', { type: 'SwitchStep', case: 'closed' }],
      ['price', { type: 'SwitchStep', case: 'broken' }],
      ['price', { type: 'SwitchStep', case: 'default' }],
      ['note', { type: 'SwitchStep' }],
    ]);
    // A failure in a case is the switch's.
    expect(records.find(({ event }) => event?.name === 'workflow.failed')?.event?.data).toMatchObject({
      step: 'price',
    });
  });
});

// A collection step that fetches users from a system of the test's own, at
// most two at once, with a bundle for each user that halts for user 0 and
// fails for a user the system doesn't know, and a second collection that
// logs each name and so stores nothing.
const USERS = `Project
  title = "Users"

  Config
    port = %env(PORT, "8080")%
    users = %env(USERS, "http://127.0.0.1:9")%

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(names)
        method = "GET"
        path = "/names"

        Handlers
          Handler
            Workflow(@names)
              params
                ids = {{ request.query.ids.split(",").map(Number) }}

            Responders
              Responder(names)
                body = {{ workflow }}

  HttpConnector(users)
    Config
      baseUrl = {{ config.users }}

  Workflow(names)
    Params
      ids: [integer]

    Result: any
      resolver = {{ ({ names: state.users, seen: Object.keys(state) }) }}

    Steps
      CollectionStep(users)
        collection = {{ params.ids }}
        concurrency = 2
        Item: integer
        Result: [string]

        BundleStep
          Steps
            HaltStep(stop)
              condition = {{ item === 0 }}
              resolver = {{ ({ stopped: index }) }}

            ConnectorStep(user)
              connector = @users
              options
                method = "GET"
                path = {{ \`/users/\${item}\` }}

            AssertStep(known)
              condition = {{ state.user.status === 200 }}
              message = "The users system knows every user"

            LogStep(fetched)
              level = "info"
              message = {{ \`Fetched user \${item}\` }}

          resolver = {{ state.user.data.name }}

      CollectionStep(logged)
        collection = {{ state.users }}
        LogStep
          level = "info"
          message = {{ \`Name \${index}: \${item}\` }}
`;

describe('a collection step', () => {
  it('validates, and reports item and index where they are not in scope, and an id on its step', async () => {
    const runtime = await Runtime.create(distribution, { env });
    try {
      expect((await runtime.validate(await writeScript(USERS))).diagnostics).toEqual([]);
      const wrong = USERS.replace('resolver = {{ ({ names: state.users', 'resolver = {{ ({ names: item')
        .replace('        concurrency = 2\n', '        concurrency = 0\n        condition = {{ index > 0 }}\n')
        .replace('        LogStep\n', '        LogStep(each)\n')
        .replace('        Item: integer\n', '        Item\n          id: integer\n')
        .replace('condition = {{ item === 0 }}', 'condition = {{ item.ids === 0 }}');
      const { diagnostics } = await runtime.validate(await writeScript(wrong));
      expect(diagnostics.map(({ code, message }) => [code, message])).toEqual(
        expect.arrayContaining([
          ['DSL_INVALID_VALUE', "'concurrency' must be at least 1"],
          ['DSL_UNKNOWN_NAME', "The name 'index' is not available here. Available: config, params, state"],
          ['DSL_UNKNOWN_NAME', "The name 'item' is not available here. Available: config, params, state"],
          ['DSL_ID_REQUIRED', "LogStep takes no id in CollectionStep: its value isn't stored under an id of its own"],
          ['DSL_UNKNOWN_PROPERTY', "'item.ids' reads 'ids', which item doesn't have. Available: id"],
        ]),
      );
    } finally {
      await runtime.close();
    }
  });

  it('runs its step for each item, at most concurrency at once, and stores their values in the order of the list', async () => {
    // A users system whose later users answer sooner, so that runs end out
    // of order, and which doesn't know user 404, who it answers last, so
    // that no run is in flight when the workflow fails. It counts the
    // requests it has at once.
    const asked: string[] = [];
    let inFlight = 0;
    let most = 0;
    const system = createHttpServer((request, response) => {
      const id = Number((request.url ?? '').split('/').at(-1));
      asked.push(request.url ?? '');
      inFlight += 1;
      most = Math.max(most, inFlight);
      setTimeout(
        () => {
          inFlight -= 1;
          response.writeHead(id === 404 ? 404 : 200, { 'content-type': 'application/json' });
          response.end(JSON.stringify(id === 404 ? { error: 'unknown' } : { name: `User ${String(id)}` }));
        },
        id === 404 ? 30 : Math.max(1, 50 - id * 10),
      );
    });
    await new Promise<void>((resolve) => system.listen(0, '127.0.0.1', resolve));
    const address = system.address();
    const users = `http://127.0.0.1:${String(typeof address === 'object' && address !== null ? address.port : 0)}`;
    const file = await writeScript(USERS);
    const answers: Record<string, [number, unknown]> = {};
    const requests: Record<string, string[]> = {};
    try {
      const [, lines] = await onFreePort(async (port) => {
        const runtime = await Runtime.create(distribution, {
          env: { LOG_LEVEL: 'debug', LOG_FORMAT: 'json', PORT: String(port), USERS: users },
        });
        return linesOn(process.stdout, async () => {
          try {
            const { diagnostics } = await runtime.start(file);
            expect(diagnostics).toEqual([]);
            for (const ids of ['1,2,3,4,5', '3,0,4', '5,404']) {
              asked.length = 0;
              const response = await fetch(`http://127.0.0.1:${port}/names?ids=${ids}`);
              answers[ids] = [response.status, await response.json()];
              requests[ids] = [...asked];
            }
          } finally {
            await runtime.close();
          }
        });
      });
      expect(answers).toEqual({
        // In the order of the list, though later users answered first; the
        // logging collection stores nothing, and the bundles' steps are
        // their own.
        '1,2,3,4,5': [200, { names: ['User 1', 'User 2', 'User 3', 'User 4', 'User 5'], seen: ['users'] }],
        // User 0 halts the workflow once user 3 has been fetched, and user 4
        // never starts.
        '3,0,4': [200, { stopped: 1 }],
        '5,404': [500, { message: 'Internal Server Error' }],
      });
      expect(most).toBe(2);
      expect(requests['3,0,4']).toEqual(['/users/3']);

      type Record = LogLine & { workflow?: { stepId?: string; index?: number } };
      const records = lines.map((line) => JSON.parse(line) as Record);
      // What each run does says which item it is for, by its index.
      const fetched = records
        .filter(({ message }) => message.startsWith('Fetched user'))
        .map(({ message, workflow }) => [message, workflow?.stepId, workflow?.index]);
      expect(fetched).toEqual(
        expect.arrayContaining([
          ['Fetched user 1', 'fetched', 0],
          ['Fetched user 5', 'fetched', 4],
          ['Fetched user 3', 'fetched', 0],
          ['Fetched user 5', 'fetched', 0],
        ]),
      );
      expect(
        records
          .filter(({ message }) => message.startsWith('Name'))
          .map(({ message, workflow }) => [message, workflow?.stepId, workflow?.index]),
      ).toEqual([
        ['Name 0: User 1', 'logged', 0],
        ['Name 1: User 2', 'logged', 1],
        ['Name 2: User 3', 'logged', 2],
        ['Name 3: User 4', 'logged', 3],
        ['Name 4: User 5', 'logged', 4],
      ]);
      // The collection's failure says which item's run failed, and is the
      // assertion's.
      const failed = records.filter(({ event }) => event?.name === 'step.failed');
      expect(failed.map(({ workflow, event }) => [workflow?.stepId, workflow?.index, event?.data?.index])).toEqual([
        ['known', 1, undefined],
        ['users', undefined, 1],
      ]);
      expect(records.find(({ event }) => event?.name === 'workflow.failed')?.event?.data).toMatchObject({
        step: 'known',
        error: { code: 'WORKFLOW_ASSERTION_FAILED' },
      });
    } finally {
      await new Promise((resolve) => system.close(resolve));
    }
  });
});

// Log steps whose messages say which product a record is about, evaluated
// each time they run (LOG-015): one expression, a template, and one that
// gives no text, which fails its step.
const PRODUCTS = `Project
  title = "Products"

  Config
    port = %env(PORT, "8080")%

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(product)
        method = "GET"
        path = "/product"

        Handlers
          Handler
            Workflow(@products)
              params
                sku = {{ request.query.sku }}

            Responders
              Responder(product)
                body = {{ workflow }}

  Workflow(products)
    Params
      sku: string

    Result
      sku: string

    Steps
      DataStep(product)
        resolver = {{ ({ sku: params.sku }) }}

      LogStep(show-product)
        level = "info"
        message = {{ \`Product show completed for SKU \${params.sku}\` }}

      LogStep(shown)
        level = "warn"
        message = "Shown {{ params.sku }}"
        data
          sku = {{ params.sku }}

      LogStep(counted)
        condition = {{ params.sku === "none" }}
        level = "info"
        message = {{ params.sku.length }}
`;

describe('a log step', () => {
  it('writes a message that its record is about, evaluated each time it runs, and fails for one that gives no text', async () => {
    const file = await writeScript(PRODUCTS);
    const statuses: Record<string, number> = {};
    const [, lines] = await onFreePort(async (port) => {
      const runtime = await Runtime.create(distribution, {
        env: { LOG_LEVEL: 'info', LOG_FORMAT: 'json', PORT: String(port) },
      });
      return linesOn(process.stdout, async () => {
        try {
          const { diagnostics } = await runtime.start(file);
          expect(diagnostics).toEqual([]);
          for (const sku of ['A-1', 'B-2', 'none']) {
            const response = await fetch(`http://127.0.0.1:${port}/product?sku=${sku}`);
            statuses[sku] = response.status;
          }
        } finally {
          await runtime.close();
        }
      });
    });
    expect(statuses).toEqual({ 'A-1': 200, 'B-2': 200, none: 500 });

    const records = lines.map((line) => JSON.parse(line) as LogLine & { level: string; component?: string });
    const logged = records
      .filter(({ event }) => event?.name === 'outcome.logged')
      .map(({ level, component, message, event }) => [level, component, message, event?.data]);
    expect(logged).toEqual([
      ['INFO', 'show-product', 'Product show completed for SKU A-1', undefined],
      ['WARN', 'shown', 'Shown A-1', { sku: 'A-1' }],
      ['INFO', 'show-product', 'Product show completed for SKU B-2', undefined],
      ['WARN', 'shown', 'Shown B-2', { sku: 'B-2' }],
      ['INFO', 'show-product', 'Product show completed for SKU none', undefined],
      ['WARN', 'shown', 'Shown none', { sku: 'none' }],
    ]);
    expect(records.find(({ event }) => event?.name === 'workflow.failed')?.event?.data).toMatchObject({
      step: 'counted',
      error: {
        code: 'WORKFLOW_INVALID_LOG_MESSAGE',
        message: "The message of step 'counted' must give text that isn't empty, not 4",
      },
    });
  });
});

// Agents whose runs the script bounds: a tool with a parameter the script
// binds, which an MCP listener offers too; a budget, with a tool whose
// workflow asks a model itself; and a short timeout, with another agent as a
// tool.
const BOUNDS = `Project
  title = "Order desk"

  Config
    port = %env(PORT, "8080")%
    mcp_port = %env(MCP_PORT, "8090")%
    openai_url = %env(OPENAI_BASE_URL)%

  HttpListener(api)
    Config
      port = {{ config.port }}

    Routes
      Route(orders)
        method = "POST"
        path = "/orders"

        Handlers
          Handler
            Agent(@order-desk)
              params
                question = {{ request.body?.question }}
                // The customer the request is for, which not every request names.
                customerId = {{ request.headers["x-customer-id"] }}

            Responders
              Responder(answer)
                body = {{ agent }}

      Route(ticket)
        method = "POST"
        path = "/ticket"

        Handlers
          Handler
            Agent(@ticket-desk)
              params
                question = {{ request.body?.question }}

            Responders
              Responder(answer)
                body = {{ agent }}

      Route(packing)
        method = "POST"
        path = "/packing"

        Handlers
          Handler
            Agent(@packing-desk)
              params
                question = {{ request.body?.question }}

            Responders
              Responder(answer)
                body = {{ agent }}

  McpListener(tools)
    Config
      port = {{ config.mcp_port }}

    Session
      customerId = {{ request.headers["x-customer-id"] }}

    Tools
      Workflow(@find-orders)
        params
          customerId = {{ session.customerId }}

  OpenAIModel(model)
    Config
      apiKey = "test-key"
      model = "gpt-test"
      baseUrl = {{ config.openai_url }}

  Agent(order-desk)
    description = "Answers a customer's questions about their orders"
    model = @model
    instructions = "Answer the customer's question."
    prompt = {{ params.question }}

    Params
      question: string
      customerId?: string

    Result
      answer: string

    Tools
      // The model can look up orders, but only those of the customer the
      // request is for.
      Workflow(@find-orders)
        params
          customerId = {{ params.customerId }}

  // Each call of the tests' model counts for 120 tokens.
  Agent(ticket-desk)
    description = "Answers a support ticket"
    model = @model
    instructions = "Answer the ticket."
    prompt = {{ params.question }}
    tokenBudget = 200

    Params
      question: string

    Result
      answer: string

    Tools
      Workflow(@triage)

  Agent(packing-desk)
    description = "Answers questions about packing"
    model = @model
    instructions = "Answer the question."
    prompt = {{ params.question }}
    timeout = 1000

    Params
      question: string

    Result
      answer: string

    Tools
      Agent(@packaging-advisor)

  // Its own timeout is the default, of two minutes.
  Agent(packaging-advisor)
    description = "Advises how to pack an item"
    model = @model
    instructions = "Advise on packing."
    prompt = {{ params.item }}

    Params
      item: string

  Workflow(find-orders)
    description = "Counts a customer's orders"

    Params
      customerId: string
      status?: string

    Result
      customer: string
      orders: integer

      resolver = {{ ({ customer: params.customerId, orders: 2 }) }}

  Workflow(triage)
    description = "Says which team handles a ticket"

    Params
      text: string

    Result: any

    Steps
      PromptStep(team)
        model = @model
        prompt = "Which team handles this ticket? {{ params.text }}"
`;

// What the tests' model says: a call of a tool, or a text.
const toolCall = (name: string, args: Record<string, unknown>) => ({
  type: 'function_call',
  id: 'fc_1',
  call_id: 'call_1',
  name,
  arguments: JSON.stringify(args),
});
const said = (text: string) => ({
  type: 'message',
  id: 'msg_1',
  role: 'assistant',
  status: 'completed',
  content: [{ type: 'output_text', text, annotations: [] }],
});

describe("the bounds of an agent's run", () => {
  it('keeps a parameter the script binds from the model, and from an MCP client, also when it has no value', async () => {
    // The model asks for another customer's orders, each time.
    const asksForAnother = () => [toolCall('find-orders', { customerId: 'c2' })];
    const answers = () => [said(JSON.stringify({ answer: 'Done' }))];
    const openAI = await openAIStandIn([asksForAnother, answers, asksForAnother, answers]);
    try {
      const [port, { mcpPort, diagnostics }] = await onFreePort(async (port) => {
        const mcpPort = await freePort();
        const runtime = await Runtime.create(distribution, {
          env: { ...env, PORT: String(port), MCP_PORT: String(mcpPort), OPENAI_BASE_URL: openAI.url },
        });
        running.push(runtime);
        const { diagnostics } = await runtime.start(await writeScript(BOUNDS));
        return { mcpPort, diagnostics };
      });
      expect(diagnostics).toEqual([]);

      const ask = (headers: Record<string, string>) =>
        fetch(`http://127.0.0.1:${port}/orders`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify({ question: 'How many orders do I have?' }),
        });
      // What the model was given as the result of its one tool call.
      const toolOutput = (request: Record<string, unknown> | undefined) => {
        const items = (request?.input ?? []) as { type?: string; output?: string }[];
        return JSON.parse(items.find(({ type }) => type === 'function_call_output')?.output ?? 'null') as unknown;
      };

      // A request for a customer: the model's choice of customer is not used.
      expect((await ask({ 'x-customer-id': 'c1' })).status).toBe(200);
      expect(toolOutput(openAI.requests[1])).toEqual({ customer: 'c1', orders: 2 });

      // A request that names no customer: the model still does not see the
      // parameter, and the tool does not run with the customer it chose.
      expect((await ask({})).status).toBe(200);
      const offered = openAI.requests.map(
        (request) => (request.tools as { parameters: { properties: Record<string, unknown> } }[])[0]?.parameters,
      );
      expect(offered.map((parameters) => Object.keys(parameters?.properties ?? {}))).toEqual([
        ['status'],
        ['status'],
        ['status'],
        ['status'],
      ]);
      expect(toolOutput(openAI.requests[3])).toEqual({ error: 'The tool failed' });

      // The same tool, for agents elsewhere.
      const rpc = async (method: string, params: Record<string, unknown>, headers: Record<string, string> = {}) => {
        const response = await fetch(`http://127.0.0.1:${mcpPort}/mcp`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-protocol-version': '2025-06-18',
            ...headers,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
        const text = await response.text();
        const data = text.split('\n').find((line) => line.startsWith('data: '));
        return (JSON.parse(data === undefined ? text : data.slice(6)) as { result: Record<string, unknown> }).result;
      };
      const another = { name: 'find-orders', arguments: { customerId: 'c2' } };
      expect(await rpc('tools/list', {})).toMatchObject({
        tools: [{ name: 'find-orders', inputSchema: { properties: { status: { type: 'string' } } } }],
      });
      expect(JSON.stringify(await rpc('tools/list', {}))).not.toContain('customerId');
      expect(await rpc('tools/call', another, { 'x-customer-id': 'c1' })).toMatchObject({
        structuredContent: { customer: 'c1', orders: 2 },
      });
      expect(await rpc('tools/call', another)).toEqual({
        content: [{ type: 'text', text: '{"error":"The arguments could not be mapped"}' }],
        isError: true,
      });
    } finally {
      await openAI.close();
    }
  });

  it("counts a prompt step of a tool's workflow against the budget, and stops an agent it called when it is out of time", async () => {
    const openAI = await openAIStandIn([
      // The ticket desk: its first turn, then the prompt step of its tool,
      // which together use up its budget, so that it is not asked again.
      () => [toolCall('triage', { text: 'My parcel is late' })],
      () => [said('orders')],
      // The packing desk: its first turn, then the advisor it calls, whose
      // model never answers.
      () => [toolCall('packaging-advisor', { item: 'a glass vase' })],
      'never',
    ]);
    const file = await writeScript(BOUNDS);
    const statuses: number[] = [];
    // How often the model had been asked after each request.
    const asked: number[] = [];
    let abandoned = 0;
    let lines: string[];
    try {
      [, lines] = await onFreePort(async (port) => {
        const runtime = await Runtime.create(distribution, {
          env: {
            LOG_LEVEL: 'debug',
            LOG_FORMAT: 'json',
            PORT: String(port),
            MCP_PORT: String(await freePort()),
            OPENAI_BASE_URL: openAI.url,
          },
        });
        return linesOn(process.stdout, async () => {
          try {
            const { diagnostics } = await runtime.start(file);
            expect(diagnostics).toEqual([]);
            for (const path of ['/ticket', '/packing']) {
              const response = await fetch(`http://127.0.0.1:${port}${path}`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ question: 'Can you help?' }),
              });
              statuses.push(response.status);
              asked.push(openAI.requests.length);
            }
            // The advisor's call ends with the packing desk's run, long before
            // its own two minutes are over.
            for (let waited = 0; openAI.abandoned() === 0 && waited < 2000; waited += 20) {
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
            abandoned = openAI.abandoned();
          } finally {
            await runtime.close();
          }
        });
      });
    } finally {
      await openAI.close();
    }
    expect(statuses).toEqual([500, 500]);
    // Two calls each: the ticket desk's second turn was never asked for,
    // since its tool's prompt step had spent what its first turn left.
    expect(asked).toEqual([2, 4]);
    expect(abandoned).toBe(1);

    const records = lines.map((line) => JSON.parse(line) as LogLine & { workflow?: { id?: string } });
    const ended = records
      .filter(({ event }) => event?.name === 'agent.failed' || event?.name === 'agent.cancelled')
      .map(({ workflow, event }) => [
        workflow?.id,
        event?.name,
        (event?.data?.error as { code?: string } | undefined)?.code,
      ]);
    expect(ended).toEqual(
      expect.arrayContaining([
        ['ticket-desk', 'agent.failed', 'AGENT_BUDGET'],
        ['packing-desk', 'agent.failed', 'AGENT_TIMEOUT'],
        ['packaging-advisor', 'agent.cancelled', undefined],
      ]),
    );
  });
});

describe('the system log', () => {
  // The lines the system log writes to stdout while the hello service starts
  // and stops, with stdout a terminal or not, and the environment `env` adds.
  async function systemLines(isTTY: boolean, env: Record<string, string> = {}): Promise<string[]> {
    const descriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { value: isTTY, configurable: true, writable: true });
    try {
      const file = await writeScript(HELLO);
      const [, lines] = await onFreePort(async (port) => {
        const runtime = await Runtime.create(distribution, { env: { LOG_LEVEL: 'info', PORT: String(port), ...env } });
        return linesOn(process.stdout, async () => {
          try {
            const { diagnostics } = await runtime.start(file);
            expect(diagnostics).toEqual([]);
          } finally {
            await runtime.close();
          }
        });
      });
      return lines;
    } finally {
      if (descriptor === undefined) {
        Reflect.deleteProperty(process.stdout, 'isTTY');
      } else {
        Object.defineProperty(process.stdout, 'isTTY', descriptor);
      }
    }
  }

  const messages = (lines: readonly string[]): string[] =>
    lines.map((line) => (JSON.parse(line) as { message: string }).message);

  it('is written for reading on a terminal, and as JSON lines elsewhere (RT-016)', async () => {
    expect(await systemLines(true)).toContainEqual(expect.stringMatching(/^\S+ INFO {2}system The service started /));
    expect(messages(await systemLines(false))).toContain('The service started');
  });

  it('is written in the format LOG_FORMAT names, wherever it goes', async () => {
    expect(messages(await systemLines(true, { LOG_FORMAT: 'json' }))).toContain('The service started');
    expect(await systemLines(false, { LOG_FORMAT: 'pretty' })).toContainEqual(
      expect.stringMatching(/^\S+ INFO {2}system The service started /),
    );
  });
});
