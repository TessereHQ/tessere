import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { decodeDataUrl } from '@tessere/dsl';
import { Runtime } from './Runtime';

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

const root = fileURLToPath(new URL('../../..', import.meta.url));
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

// A runtime for the hello script, on a port that is free, so the test can
// run anywhere. The script reads its port from PORT, which arrives as a
// string and reaches the listener as an integer (FW-003).
function helloOn(port: number): Promise<Runtime> {
  return Runtime.create(services, { env: { ...env, PORT: String(port) } });
}

describe('a route that runs a workflow', () => {
  it('answers a request through its workflow and responder', async () => {
    const port = await freePort();
    const runtime = await helloOn(port);
    running.push(runtime);
    const { diagnostics, project } = await runtime.start(await writeScript(HELLO));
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
    const { project } = await runtime.start(await writeScript(HELLO));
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
    const runtime = await Runtime.create(services, { env });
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
      const port = await freePort();
      const runtime = await Runtime.create(services, {
        env: { ...env, PORT: String(port), OPENAI_API_KEY: 'test-key', OPENAI_BASE_URL: openAI.url },
      });
      running.push(runtime);
      const { diagnostics } = await runtime.start(await writeScript(AGENT, AGENT_FILES));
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
      const port = await freePort();
      const runtime = await Runtime.create(services, {
        env: { ...env, PORT: String(port), OPENAI_API_KEY: 'test-key', OPENAI_BASE_URL: openAI.url },
      });
      running.push(runtime);
      expect((await runtime.start(await writeScript(AGENT, AGENT_FILES))).diagnostics).toEqual([]);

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
    const port = await freePort();
    const runtime = await Runtime.create(services, { env: { ...env, PORT: String(port) } });
    running.push(runtime);
    const { diagnostics } = await runtime.start(await writeScript(MCP_SERVER));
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
    const serverPort = await freePort();
    const server = await Runtime.create(services, { env: { ...env, PORT: String(serverPort) } });
    running.push(server);
    expect((await server.start(await writeScript(MCP_SERVER))).diagnostics).toEqual([]);
    const port = await freePort();
    const client = await Runtime.create(services, {
      env: { ...env, PORT: String(port), SHIPPING_MCP_URL: `http://127.0.0.1:${serverPort}/mcp`, ...extra },
    });
    running.push(client);
    expect((await client.start(await writeScript(MCP_CLIENT))).diagnostics).toEqual([]);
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

// An app log of its own, apart from the system log: to stderr, in the
// pretty format, from its own level, with more detail for one step and
// records of the author's own.
const LOGGING = `Project
  title = "Logging"

  Config
    port = %env(PORT, "8080")%
    app_log_level = %env(APP_LOG_LEVEL, "info")%

  Logger
    level = {{ config.app_log_level }}

    Sinks
      ConsoleSink
        output = "stderr"
        format = "pretty"

  HttpListener(api)
    Config
      port = {{ Number(config.port) }}

    Routes
      Route(orders)
        method = "POST"
        path = "/orders"

        Handlers
          Handler
            Workflow(@place-order)
              params
                item = {{ request.body?.item }}
                quantity = {{ request.body?.quantity }}

            Responders
              Responder(refused)
                condition = {{ !workflow.accepted }}
                statusCode = 409
                body = {{ workflow }}
              Responder(accepted)
                statusCode = 201
                body = {{ workflow }}

  Workflow(place-order)
    Params
      item: string
      quantity: integer

    Result
      accepted: boolean
      message: string

    Steps
      // Written from debug up while it runs, whatever the Logger's level.
      DataStep(stock)
        logLevel = "debug"
        resolver = {{ ({ tea: 10, coffee: 0 })[params.item] ?? 0 }}

      LogStep(short)
        condition = {{ params.quantity > state.stock }}
        level = "warn"
        message = "An order was refused: not enough stock"
        data
          item = {{ params.item }}
          wanted = {{ params.quantity }}
          available = {{ state.stock }}

      HaltStep(refuse)
        condition = {{ params.quantity > state.stock }}
        resolver = {{ ({ accepted: false, message: \`Only \${state.stock} left\` }) }}

      LogStep(placed)
        level = "info"
        message = "An order was placed"
        data
          item = {{ params.item }}
          quantity = {{ params.quantity }}

      DataStep(order)
        resolver = {{ ({ accepted: true, message: \`\${params.quantity} \${params.item} ordered\` }) }}
`;

describe('a Logger block', () => {
  it("writes the app log to its sink, from its level, with a step's own level and the records of log steps", async () => {
    const port = await freePort();
    // LOG_LEVEL keeps the system log quiet. The app log has a level of its own.
    const runtime = await Runtime.create(services, { env: { ...env, PORT: String(port) } });
    const file = await writeScript(LOGGING);
    const order = (quantity: number) =>
      fetch(`http://127.0.0.1:${port}/orders`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ item: 'tea', quantity }),
      });
    const lines = await linesOn(process.stderr, async () => {
      try {
        const { diagnostics } = await runtime.start(file);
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

// Two workflows that run on a timetable: a heartbeat as often as HEARTBEAT
// says, in UTC, and a greeting on weekdays, in the listener's time zone.
const SCHEDULE = `Project
  title = "Hello, schedule"

  Config
    heartbeat = %env(HEARTBEAT, "* * * * *")%

  Logger
    level = "info"

    Sinks
      ConsoleSink
        output = "stderr"
        format = "pretty"

  ScheduleListener(jobs)
    description = "Jobs that run on a timetable"

    Config
      timezone = "Europe/Amsterdam"

    Schedules
      Schedule(heartbeat)
        cron = {{ config.heartbeat }}
        timezone = "UTC"

        Workflow(@heartbeat)
          params
            time = {{ schedule.time }}

      Schedule(good-morning)
        cron = "0 9 * * MON-FRI"

        Workflow(@greet)
          params
            day = {{ schedule.date }}

  Workflow(heartbeat)
    Params
      time: date-time

    Result: date-time
      resolver = {{ params.time }}

    Steps
      LogStep(beat)
        level = "info"
        message = "Still here"
        data
          time = {{ params.time }}

  Workflow(greet)
    Params
      day: date

    Result: string
      resolver = {{ \`Good morning! It is \${params.day}.\` }}
`;

describe('a schedule listener', () => {
  it('writes its heartbeat to the terminal each time it is due, with the time it was due', async () => {
    // Every second rather than every minute, with the system log written
    // from info up.
    const runtime = await Runtime.create(services, {
      env: { LOG_LEVEL: 'info', LOG_FORMAT: 'json', HEARTBEAT: '* * * * * *' },
    });
    const file = await writeScript(SCHEDULE);
    let app: string[] = [];
    const system = await linesOn(process.stdout, async () => {
      app = await linesOn(process.stderr, async () => {
        try {
          const { diagnostics } = await runtime.start(file);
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
    const port = await freePort();
    const files = await tempDir();
    const runtime = await Runtime.create(services, { env: { ...env, PORT: String(port), FILES_ROOT: files } });
    const file = await writeScript(FILES);
    const url = `http://127.0.0.1:${port}`;
    const app = await linesOn(process.stderr, async () => {
      try {
        const { diagnostics } = await runtime.start(file);
        expect(diagnostics).toEqual([]);
        expect(await (await fetch(`${url}/receipts`)).json()).toEqual({ receipts: [] });

        await mkdir(join(files, 'inbox'));
        await writeFile(join(files, 'inbox', 'order-1.json'), ORDER);
        await until(() => exists(join(files, 'done', 'order-1.json')));

        expect(await (await fetch(`${url}/receipts`)).json()).toEqual({ receipts: ['order-1.json'] });
        const receipt = await fetch(`${url}/receipt?name=order-1.json`);
        expect([receipt.status, await receipt.json()]).toEqual([200, { order: 'order-1', customer: 'Ada', total: 34 }]);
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
  });

  it('handles the orders already in its inbox when it starts', async () => {
    const files = await tempDir();
    await mkdir(join(files, 'inbox'));
    await writeFile(join(files, 'inbox', 'order-1.json'), ORDER);
    const runtime = await Runtime.create(services, {
      env: { ...env, PORT: String(await freePort()), FILES_ROOT: files },
    });
    const file = await writeScript(FILES);
    await linesOn(process.stderr, async () => {
      try {
        await runtime.start(file);
        await until(() => exists(join(files, 'done', 'order-1.json')));
      } finally {
        await runtime.close();
      }
    });
    expect(await exists(join(files, 'outbox', 'order-1.json'))).toBe(true);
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

// The data of the shop, which its script reads as YAML.
const SHOP_DATA = `# Prices in euros.
catalog:
  tea: { name: Earl Grey, price: 4.5 }
  pot: { name: Teapot, price: 20 }
`;

// A project of several files: a script in src/ that imports the others, from
// directories below its own, and reads its data from a YAML file.
const SHOP = {
  'src/index.tess': `Project
  title = "Shop"

  Config
    port = %env(PORT, "8080")%
    shop = %yaml("data/shop.yaml")%

  import "listener/shop-listener.tess"
  import "workflow/web/price.tess"
`,
  'src/data/shop.yaml': SHOP_DATA,
  'src/listener/shop-listener.tess': `HttpListener(shop)
  Config
    port = {{ Number(config.port) }}

  Routes
    Route(price)
      method = "GET"
      path = "/prices/{sku}"

      Handlers
        Handler
          Workflow(@price)
            params
              sku = {{ request.params.sku }}

          Responders
            Responder(price)
              body = {{ workflow }}
`,
  'src/workflow/web/price.tess': `Workflow(price)
  description = "The price of an item in the catalog"

  Params
    sku: string

  Result
    name: string
    price: number

  Steps
    DataStep(item)
      resolver = {{
        const item = config.shop.catalog[params.sku]
        return { name: item.name, price: item.price }
      }}
`,
};

describe('a project of several files', () => {
  it('validates', async () => {
    const runtime = await Runtime.create(services, { env });
    const { diagnostics } = await runtime.validate(join(await writeProject(SHOP), 'src/index.tess'));
    await runtime.close();
    expect(diagnostics).toEqual([]);
  });

  it('names the project root that its files may not leave, by default the directory of the script', async () => {
    const dir = await writeProject(SHOP);
    const runtime = await Runtime.create(services, { env });
    const narrow = await runtime.validate(join(dir, 'src/index.tess'), { root: join(dir, 'src/workflow') });
    await runtime.close();
    expect(narrow.diagnostics.map(({ code }) => code)).toEqual(['DSL_IMPORT']);
  });

  it('bundles into one file, which stands alone and describes the same service', async () => {
    const script = join(await writeProject(SHOP), 'src/index.tess');
    const runtime = await Runtime.create(services, { env });
    const dir = await tempDir();
    const target = join(dir, 'dist/index.tess');
    const bundled = await runtime.bundle(script, { target });
    expect(bundled).toEqual({ diagnostics: [], file: target });
    expect(await readdir(dir, { recursive: true })).toEqual(['dist', join('dist', 'index.tess')]);

    const bundle = await readFile(target, 'utf8');
    expect(bundle).not.toMatch(/^\s*import "/m);
    const [, url = ''] = /%yaml\("([^"]+)"\)%/.exec(bundle) ?? [];
    expect(decodeDataUrl(url)).toBe(SHOP_DATA);

    const source = await runtime.validate(script);
    const result = await runtime.validate(target);
    await runtime.close();
    expect(result.diagnostics).toEqual([]);
    expect(withoutPaths(result.model)).toEqual(withoutPaths(source.model));
  });

  it('refuses to write over one of its own files', async () => {
    const dir = await writeProject(SHOP);
    const script = join(dir, 'src/index.tess');
    const runtime = await Runtime.create(services, { env });
    const target = join(dir, 'src/workflow/web/price.tess');
    await expect(runtime.bundle(script, { target })).rejects.toThrow(
      `The target ${target} is one of the script's own files`,
    );
    await expect(runtime.bundle(script, { target: join(dir, 'src') })).rejects.toThrow(
      `The target ${script} is one of the script's own files`,
    );
    await runtime.close();
  });

  it("writes into a target that is a directory, under the script's name", async () => {
    const script = join(await writeProject(SHOP), 'src/index.tess');
    const runtime = await Runtime.create(services, { env });
    const dir = await tempDir();
    const existing = await runtime.bundle(script, { target: dir });
    const created = await runtime.bundle(script, { target: `${join(dir, 'dist')}/` });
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
    const runtime = await Runtime.create(services, { env, read: () => Promise.resolve('Project') });
    const target = join(await tempDir(), 'index.tess');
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
      read: () => Promise.resolve('Project'),
    });
    const { diagnostics, project } = await runtime.start('broken.tess');
    await runtime.close();
    expect(project).toBeNull();
    expect(diagnostics.map(({ code }) => code)).toContain('DSL_MISSING_REQUIRED');
  });

  it('names an environment variable the config needs and that is not set, and where it is read', async () => {
    expect(HELLO).toContain('greeting = "Hello"');
    const file = await writeScript(HELLO.replace('greeting = "Hello"', 'greeting = %env(TESSERE_TEST_UNSET)%'));
    const runtime = await Runtime.create(services, { env });
    // The config's greeting is on the script's sixth line.
    const at = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await expect(runtime.start(file)).rejects.toThrow(
      new RegExp(`The environment variable 'TESSERE_TEST_UNSET', read at ${at}:6:\\d+, is not set`),
    );
    await runtime.close();
  });

  it("configures a listener from the project's config", async () => {
    const port = await freePort();
    const script = `Project
  title = "Port"
  Config
    port = %env(TESSERE_TEST_PORT)%
  HttpListener(api)
    Config
      port = {{ Number(config.port) }}
    Routes
      Route(ping)
        method = "GET"
        path = "/ping"
        Handlers
          Handler
            Workflow(@ping)
            Responders
              Responder(pong)
                body = "pong"
  Workflow(ping)
    Result: boolean
    Steps
      DataStep(pong)
        resolver = {{ true }}`;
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
    const script = (duration: string): string => `Project
  title = "Delay"
  HttpListener(api)
    Config
      port = ${port}
    Routes
      Route(wait)
        method = "GET"
        path = "/wait"
        Handlers
          Handler
            Workflow(@wait)
            Responders
              Responder(waited)
                body = {{ workflow }}
  Workflow(wait)
    Steps
      DelayStep(pause)
        description = "A short pause"
        duration = ${duration}
    Result
      waited: integer
      resolver = {{ ({ waited: state.pause }) }}`;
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
    const script = `Project
  title = "Sub-workflow"
  HttpListener(api)
    Config
      port = ${port}
    Routes
      Route(quote)
        method = "GET"
        path = "/quote"
        Handlers
          Handler
            Workflow(@quote)
              params
                country = {{ request.query.country }}
                code = {{ request.query.code }}
            Responders
              Responder(quoted)
                body = {{ workflow }}
  Workflow(lookup)
    Params
      code: string
        pattern = "^[A-Z]{2}$"
    Result
      code: string
      eu: boolean
    Steps
      DataStep(country)
        resolver = {{ ({ code: params.code, eu: params.code === "NL" }) }}
  Workflow(quote)
    Params
      country: string
      code?: string
    Steps
      WorkflowStep(address)
        workflow = @lookup
        params
          code = {{ params.code ?? params.country.toUpperCase() }}
    Result
      country: string
      price: number
      resolver = {{ ({ country: state.address.code, price: state.address.eu ? 10 : 25 }) }}`;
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
      edit(`Project
  title = "Bundles"
  HttpListener(api)
    Config
      port = ${port}
    Routes
      Route(summary)
        method = "GET"
        path = "/summary"
        Handlers
          Handler
            Workflow(@summary)
              params
                userId = {{ request.query.user }}
            Responders
              Responder(summarized)
                body = {{ workflow }}
  Workflow(summary)
    Params
      userId: string
    Result
      text: string
      seen: [string]
    Steps
      BundleStep(profile)
        concurrent = true
        Steps
          DataStep(user)
            resolver = {{ ({ name: params.userId === "ada" ? "Ada" : "Someone" }) }}
          DataStep(orders)
            resolver = {{ [{ sku: "tea", amount: 4 }, { sku: "pot", amount: 20 }] }}
        resolver = {{ ({ name: state.user.name, orders: state.orders }) }}
      BundleStep(invoice)
        Steps
          DataStep(lines)
            resolver = {{ state.profile.orders.map((o) => ({ sku: o.sku, amount: o.amount })) }}
          DataStep(total)
            resolver = {{ state.lines.reduce((sum, l) => sum + l.amount, 0) }}
        resolver = {{ ({ lines: state.lines, total: state.total }) }}
      DataStep(summary)
        resolver = {{ ({ text: \`\${state.profile.name}: \${state.invoice.total}\`, seen: Object.keys(state) }) }}`);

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
        '\n        resolver = {{ ({ lines: state.lines, total: state.total }) }}',
        '',
        'DSL_MISSING_REQUIRED',
      ],
      ['a concurrent that is not a boolean', 'concurrent = true', 'concurrent = "yes"', 'DSL_INVALID_VALUE'],
      ['a step id used again inside a bundle', 'DataStep(total)', 'DataStep(summary)', 'DSL_DUPLICATE_ID'],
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
      edit(`Project
  title = "Conditions"
  HttpListener(api)
    Config
      port = ${port}
    Routes
      Route(points)
        method = "GET"
        path = "/points"
        Handlers
          Handler
            Workflow(@points)
              params
                customerId = {{ request.query.customer }}
            Responders
              Responder(found)
                body = {{ workflow }}
  Workflow(points)
    Params
      customerId: string
    Result
      member: boolean
      points: integer
      seen: any
    Steps
      DataStep(customer)
        resolver = {{ ({ loyaltyId: params.customerId === "ada" ? "L1" : null }) }}
      HaltStep(blocked)
        condition = {{ params.customerId === "mallory" }}
        resolver = {{ ({ member: false, points: 0, seen: "blocked" }) }}
      BundleStep(loyalty)
        condition = {{ state.customer.loyaltyId !== null }}
        Steps
          DataStep(account)
            resolver = {{ ({ points: 120 }) }}
        resolver = {{ state.account }}
      LogStep(note)
        condition = {{ state.loyalty === null }}
        level = "info"
        message = "Not a member"
      DataStep(summary)
        resolver = {{ ({ member: state.loyalty !== null, points: state.loyalty?.points ?? 0, seen: state }) }}`);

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
      edit(`Project
  title = "Step results"
  HttpListener(api)
    Config
      port = ${port}
    Routes
      Route(price)
        method = "GET"
        path = "/price"
        Handlers
          Handler
            Workflow(@price)
              params
                amount = {{ request.query.amount }}
            Responders
              Responder(priced)
                body = {{ workflow }}
  Workflow(price)
    Params
      amount: string
    Result
      amount: number
      currency: string
    Steps
      HaltStep(free)
        condition = {{ params.amount === "0" }}
        resolver = {{ ({ amount: 0, currency: "EUR" }) }}
      DataStep(quote)
        resolver = {{ ({ amount: params.amount === "nonsense" ? "nonsense" : Number(params.amount) }) }}
        Result
          amount: number
          currency: string = "EUR"`);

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
      const result = '\n        Result: any';
      const runtime = await Runtime.create(services, {
        env,
        read: () =>
          Promise.resolve(
            script(8080, (text) =>
              from === null
                ? text.replace(
                    '      DataStep(quote)\n',
                    `      LogStep(note)\n        level = "info"\n        message = "Pricing"${result}\n      DataStep(quote)\n`,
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
      `Workflow(${id})\n  Result: any\n  Steps\n    WorkflowStep(call)\n      workflow = @${target}`;
    const script = `Project
  title = "Cycle"
  HttpListener(api)
    Config
      port = 8080
    Routes
      Route(a)
        method = "GET"
        path = "/a"
        Handlers
          Handler
            Workflow(@a)
${indent(step('a', 'b'), 2)}
${indent(step('b', 'a'), 2)}
${indent(step('c', 'c'), 2)}`;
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
      'Result\n  resolver = {{ state.pong }}',
      'DSL_MISSING_REQUIRED: Result needs a type: properties below it, as in name: string, or a type after it, as in Result: string',
    ],
  ])('rejects a workflow %s, since every workflow says what it returns', async (_what, result, expected) => {
    const script = `Project
  title = "Result"
  HttpListener(api)
    Config
      port = 8080
    Routes
      Route(ping)
        method = "GET"
        path = "/ping"
        Handlers
          Handler
            Workflow(@ping)
  Workflow(ping)
${indent(result, 4)}
    Steps
      DataStep(pong)
        resolver = {{ true }}`;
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
    const script = `Project
  title = "Connector"
  HttpConnector(other)
    Config
      baseUrl = "http://127.0.0.1:${otherPort}"
  HttpListener(api)
    Config
      port = ${port}
    Routes
      Route(call)
        method = "GET"
        path = "/call"
        Handlers
          Handler
            Workflow(@call)
            Responders
              Responder(ok)
                body = {{ workflow.data }}
  Workflow(call)
    Result: any
    Steps
      ConnectorStep(other)
        connector = @other
        options
          method = "GET"
          path = "/stock"`;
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
    const script = `Project
  title = "Retries"
  Config
    retries = "1"
  HttpConnector(flaky)
    Config
      baseUrl = "http://127.0.0.1:${flakyPort}"
      retryCount = {{ Number(config.retries) }}
      retryDelay = 10
  HttpListener(api)
    Config
      port = ${port}
    Routes
      Route(call)
        method = "GET"
        path = "/call"
        Handlers
          Handler
            Workflow(@call)
            Responders
              Responder(ok)
                body = {{ workflow.data }}
  Workflow(call)
    Result: any
    Steps
      ConnectorStep(flaky)
        connector = @flaky
        options
          method = "GET"
          path = "/stock"`;
    try {
      const runtime = await Runtime.create(services, {
        env: { LOG_LEVEL: 'info', LOG_FORMAT: 'json' },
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
    const file = await writeScript(HELLO);
    await runtime.start(file);
    await expect(runtime.start(file)).rejects.toThrow('The runtime is already running a service');
  });
});

describe('Runtime.close', () => {
  it('stops the service that started', async () => {
    const port = await freePort();
    const runtime = await helloOn(port);
    await runtime.start(await writeScript(HELLO));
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

  // The source with `from` replaced, which must be in it.
  function replaced(source: string, from: string, to: string): string {
    expect(source).toContain(from);
    return source.replace(from, to);
  }

  // The log records written to a stream while `fn` runs.
  async function recordsOn(stream: NodeJS.WriteStream, fn: () => Promise<void>): Promise<Line[]> {
    const lines = await linesOn(stream, fn);
    return lines.filter((line) => line.startsWith('{')).map((line) => JSON.parse(line) as Line);
  }

  // The hello script with `edit` applied, answering one request.
  async function greet(edit: (source: string) => string, logLevel: string, status = 200): Promise<void> {
    const port = await freePort();
    const file = await writeScript(edit(HELLO));
    const runtime = await Runtime.create(services, {
      env: { LOG_LEVEL: logLevel, LOG_FORMAT: 'json', PORT: String(port) },
    });
    try {
      const { diagnostics } = await runtime.start(file);
      expect(diagnostics).toEqual([]);
      const response = await fetch(`http://127.0.0.1:${port}/hello`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Ada' }),
      });
      expect(response.status).toBe(status);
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
      replaced(
        replaced(
          replaced(
            source,
            '  HttpListener(api)\n',
            `  Logger
    level = "warn"

    Sinks
      ConsoleSink
        output = "stderr"
        format = "json"

  HttpListener(api)\n`,
          ),
          '    Steps\n',
          `    Steps
      LogStep(note)
        level = "warn"
        message = "Greeting someone"
        data = {{ params.name }}
`,
        ),
        '      DataStep(message)\n',
        '      DataStep(message)\n        logLevel = "debug"\n',
      );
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

  it('says where and why an assertion failed, and answers it with a 500', async () => {
    const edit = (source: string): string =>
      replaced(
        source,
        '    Steps\n',
        `    Steps
      AssertStep(known)
        condition = {{ params.name !== "Ada" }}
        message = "Ada is not expected here"
        data
          name = {{ params.name }}
`,
      );
    const records = await recordsOn(process.stdout, () => greet(edit, 'warn', 500));
    const app = records.filter(({ stream }) => stream === 'app');
    expect(app.map(({ level, event }) => `${level} ${event?.name}`)).toEqual([
      'ERROR assertion.failed',
      'WARN step.failed',
      'ERROR workflow.failed',
      expect.stringMatching(/ request\.failed$/),
    ]);
    expect(app[0]).toMatchObject({
      message: 'An assertion failed',
      event: {
        type: 'AssertStep',
        data: {
          message: 'Ada is not expected here',
          condition: {
            expression: 'params.name !== "Ada"',
            location: expect.stringMatching(/\.tess:\d+:\d+$/),
            value: 'false',
          },
          data: { name: 'Ada' },
        },
      },
      component: 'known',
      workflow: { id: 'greet', stepId: 'known' },
    });
    expect(app[2]).toMatchObject({
      event: {
        data: {
          step: 'known',
          error: {
            code: 'WORKFLOW_ASSERTION_FAILED',
            message: expect.stringMatching(
              /^The assertion of step 'known' failed: Ada is not expected here \(its condition `params\.name !== "Ada"` at \S+\.tess:\d+:\d+ gave false\)$/,
            ),
          },
        },
      },
    });
  });

  it("ties every record of a request to its session, with what the listener's session mapping gives", async () => {
    const edit = (source: string): string =>
      replaced(
        source,
        '  HttpListener(api)\n',
        `  HttpListener(api)
    Session
      caller = {{ request.body.name }}
      absent = {{ request.headers["x-absent"] }}
`,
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

describe('the system log', () => {
  // The lines the system log writes to stdout while the hello service starts
  // and stops, with stdout a terminal or not, and the environment `env` adds.
  async function systemLines(isTTY: boolean, env: Record<string, string> = {}): Promise<string[]> {
    const descriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { value: isTTY, configurable: true, writable: true });
    try {
      const port = await freePort();
      const runtime = await Runtime.create(services, { env: { LOG_LEVEL: 'info', PORT: String(port), ...env } });
      const file = await writeScript(HELLO);
      return await linesOn(process.stdout, async () => {
        try {
          const { diagnostics } = await runtime.start(file);
          expect(diagnostics).toEqual([]);
        } finally {
          await runtime.close();
        }
      });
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

  it('refuses a LOG_FORMAT it does not know', async () => {
    await expect(Runtime.create(services, { env: { ...env, LOG_FORMAT: 'xml' } })).rejects.toThrow(
      "'xml' is not a format of the console sink: auto, json or pretty",
    );
  });
});
