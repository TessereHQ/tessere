import { describe, expect, it } from '@jest/globals';
import type { ExpressionContext, IExecutionContext, IResolver, IWorkflow, Schema, SourceLocation } from '@tessere/core';
import { RecordingDebugger, SENSITIVE_MASK } from '@tessere/core';
import type { ModelRequest } from '@tessere/agent';
import type { ManifestType } from '@tessere/manifest';
import {
  ConnectorCall,
  ConnectorMock,
  isMock,
  MockedError,
  MockError,
  Mocks,
  ModelMock,
  ModelMockReply,
  WorkflowMock,
  WorkflowMockCall,
} from './Mocks';

const source: SourceLocation = { file: '/project/index.test.tess', importChain: [], line: 4, column: 4 };

function resolver(fn: (context: ExpressionContext) => unknown): IResolver {
  return { resolve: (context) => Promise.resolve(fn(context)) };
}

// An execution context with a config, as the runtime's outside an execution.
function contextOf(config: Record<string, unknown> = {}): IExecutionContext {
  return { values: () => ({ config }) } as unknown as IExecutionContext;
}

const ok = resolver(() => ({ status: 200 }));

describe('ConnectorMock', () => {
  it('answers a call with the first of its calls that matches its request', async () => {
    const mock = new ConnectorMock(
      'api',
      [],
      [
        new ConnectorCall('fetch', undefined, { method: 'GET', path: '/test' }, undefined, ok, undefined),
        new ConnectorCall(
          'submit',
          1,
          { method: 'POST' },
          undefined,
          resolver(({ request }) => request),
          undefined,
        ),
      ],
      contextOf(),
      source,
    );
    expect(mock.getId()).toBe('api');
    expect(mock.getDescription()).toBe('A mock of @api');
    expect(mock.getType()).toBe('TestSuite/Mocks/Connector');
    expect(mock.getConfig()).toEqual({});
    expect(await mock.do({ method: 'GET', path: '/test', query: { a: '1' } })).toEqual({ status: 200 });
    expect(await mock.do({ method: 'POST', path: '/submit' })).toEqual({ method: 'POST', path: '/submit' });
    expect(mock.verify()).toEqual([]);
  });

  it('fails a call that none answers, says why each did not, and reports it', async () => {
    const mock = new ConnectorMock(
      'api',
      [],
      [
        new ConnectorCall(undefined, undefined, { path: '/other' }, undefined, ok, undefined),
        new ConnectorCall(
          'busy',
          undefined,
          undefined,
          resolver(({ config }) => (config as { busy: boolean }).busy),
          ok,
          undefined,
        ),
      ],
      contextOf({ busy: false }),
      source,
    );
    await expect(mock.do({ path: '/test' })).rejects.toThrow(MockError);
    const [failure] = mock.verify();
    expect(failure).toEqual({
      message:
        'No call of the mock of @api answers the request {"path":"/test"}:\n- its call 1: request.path: expected "/other", got "/test"\n- its call \'busy\': its condition gave false',
      source,
    });
  });

  it('refuses every call, without calls, as for a connector no mock names', async () => {
    const mock = new ConnectorMock('db');
    await expect(mock.do({ sql: 'SELECT 1' })).rejects.toThrow(
      'No mock answers the call of @db, with the request {"sql":"SELECT 1"}: mock it with Connector(@db)',
    );
    expect(mock.verify()).toHaveLength(1);
  });

  it('counts the calls that must be made a number of times, and lets the next answer once one is used up', async () => {
    const pending = new ConnectorCall(
      'pending',
      2,
      { path: '/status' },
      undefined,
      resolver(() => ({ status: 202 })),
      undefined,
    );
    const done = new ConnectorCall('done', undefined, { path: '/status' }, undefined, ok, undefined);
    const mock = new ConnectorMock('api', [], [pending, done], contextOf());
    expect(await mock.do({ path: '/status' })).toEqual({ status: 202 });
    expect(await mock.do({ path: '/status' })).toEqual({ status: 202 });
    expect(await mock.do({ path: '/status' })).toEqual({ status: 200 });
    expect(mock.verify()).toEqual([]);

    const unused = new ConnectorMock(
      'api',
      [],
      [new ConnectorCall('submit', 1, undefined, undefined, ok, undefined, source)],
    );
    expect(unused.verify()).toEqual([
      { message: "The call 'submit' of the mock of @api must be made 1 time, but was made 0 times", source },
    ]);
  });

  it('fails with the error a call gives', async () => {
    const call = new ConnectorCall(undefined, undefined, undefined, undefined, undefined, {
      message: 'Timed out',
      code: 'HTTP_TIMEOUT',
    });
    const mock = new ConnectorMock('api', [], [call]);
    const failure = await mock.do({}).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MockedError);
    expect(failure).toMatchObject({ message: 'Timed out', code: 'HTTP_TIMEOUT' });
    expect(new MockedError({}).message).toBe('A mocked error');
  });

  it("checks what it gives against its connector type's response, with its defaults", async () => {
    const type: ManifestType = {
      kind: 'connector',
      id: 'required',
      schema: {},
      response: {
        type: 'object',
        properties: { status: { type: 'integer' }, headers: { type: 'object', default: {} } },
        required: ['status'],
        additionalProperties: false,
      },
    };
    const good = new ConnectorMock(
      'api',
      [],
      [new ConnectorCall(undefined, undefined, undefined, undefined, ok, undefined)],
    );
    good.replaces(type);
    expect(await good.do({})).toEqual({ status: 200, headers: {} });

    const bad = new ConnectorMock(
      'api',
      [],
      [
        new ConnectorCall(
          undefined,
          undefined,
          undefined,
          undefined,
          resolver(() => ({ body: 'x' })),
          undefined,
        ),
      ],
    );
    bad.replaces(type);
    await expect(bad.do({})).rejects.toThrow(
      'The response of the call 1 of the mock of @api is not one its connector gives',
    );
    expect(bad.verify()).toHaveLength(1);

    const text = new ConnectorMock(
      'api',
      [],
      [
        new ConnectorCall(
          undefined,
          undefined,
          undefined,
          undefined,
          resolver(() => 'text'),
          undefined,
        ),
      ],
    );
    text.replaces(type);
    await expect(text.do({})).rejects.toThrow(MockError);

    const unchecked = new ConnectorMock(
      'api',
      [],
      [new ConnectorCall(undefined, undefined, undefined, undefined, ok, undefined)],
    );
    const { response: _response, ...without } = type;
    unchecked.replaces(without);
    expect(await unchecked.do({})).toEqual({ status: 200 });
  });

  it('offers the tools it is given, and answers their calls as calls of the connector', async () => {
    const mock = new ConnectorMock(
      'mcp',
      [{ name: 'rates', description: 'Shipping rates', input: { type: 'object' } }, { name: 'ping' }],
      [
        new ConnectorCall(
          undefined,
          undefined,
          { tool: 'rates' },
          undefined,
          resolver(() => ({ structuredContent: { NL: 4.5 } })),
          undefined,
        ),
        new ConnectorCall(
          undefined,
          undefined,
          { tool: 'ping' },
          undefined,
          resolver(() => ({ text: 'pong', isError: false })),
          undefined,
        ),
        new ConnectorCall(
          undefined,
          undefined,
          { tool: 'odd' },
          undefined,
          resolver(() => ({ isError: true })),
          undefined,
        ),
      ],
    );
    expect(await mock.listTools()).toEqual([
      { name: 'rates', description: 'Shipping rates', inputSchema: { type: 'object' } },
      { name: 'ping', inputSchema: { type: 'object' } },
    ]);
    expect(await mock.callTool('rates', {})).toEqual({ output: '{"NL":4.5}', isError: false, structured: { NL: 4.5 } });
    expect(await mock.callTool('ping', {})).toEqual({ output: 'pong', isError: false });
    expect(await mock.callTool('odd', {})).toEqual({ output: '{"isError":true}', isError: true });
  });
});

describe('WorkflowMock', () => {
  const params: Schema = {
    type: 'object',
    properties: [{ name: 'weight', required: true, schema: { type: 'number' } }],
  };
  const result: Schema = { type: 'object', properties: [{ name: 'cost', required: true, schema: { type: 'number' } }] };
  const target: IWorkflow = {
    getId: () => 'shipping-cost',
    getDescription: () => 'Shipping costs',
    getSignature: () => ({ id: 'shipping-cost', params, result }),
    run: () => Promise.reject(new Error('The real one ran')),
  };

  it('stands for the workflow it replaces, with its signature', () => {
    const mock = new WorkflowMock('shipping-cost', target);
    expect(mock.getId()).toBe('shipping-cost');
    expect(mock.getDescription()).toBe('Shipping costs');
    expect(mock.getSignature()).toEqual(target.getSignature());
    expect(isMock(mock)).toBe(true);
    expect(isMock({})).toBe(false);
  });

  it('gives the result of the first call that matches its params', async () => {
    const mock = new WorkflowMock(
      'shipping-cost',
      target,
      [
        new WorkflowMockCall(
          'heavy',
          undefined,
          { weight: 25 },
          undefined,
          resolver(() => ({ cost: 50 })),
          undefined,
        ),
        new WorkflowMockCall(
          'any',
          1,
          undefined,
          resolver(({ params: given }) => (given as { weight: number }).weight < 25),
          resolver(({ params: given }) => ({ cost: (given as { weight: number }).weight * 2 })),
          undefined,
        ),
      ],
      contextOf(),
    );
    expect(await mock.run({ weight: 25 }, {})).toEqual({ cost: 50 });
    expect(await mock.run({ weight: 2 }, {})).toEqual({ cost: 4 });
    expect(mock.verify()).toEqual([]);
  });

  it('rejects params its Params refuse, as the workflow would', async () => {
    const mock = new WorkflowMock('shipping-cost', target, [], contextOf());
    await expect(mock.run({ weight: 'two' }, {})).rejects.toMatchObject({ code: 'WORKFLOW_INVALID_PARAMS' });
  });

  it('fails a call nothing answers, a result its Result refuses, and with an error a call gives', async () => {
    const none = new WorkflowMock('shipping-cost', target, [], contextOf(), source);
    await expect(none.run({ weight: 2 }, {})).rejects.toThrow('The mock of @shipping-cost answers no call');
    const other = new WorkflowMock('shipping-cost', target, [
      new WorkflowMockCall(
        undefined,
        undefined,
        { weight: 9 },
        undefined,
        resolver(() => ({ cost: 1 })),
        undefined,
      ),
    ]);
    await expect(other.run({ weight: 2 }, {})).rejects.toThrow('params.weight: expected 9, got 2');
    const wrong = new WorkflowMock('shipping-cost', target, [
      new WorkflowMockCall(
        undefined,
        undefined,
        undefined,
        undefined,
        resolver(() => ({ price: 1 })),
        undefined,
      ),
    ]);
    await expect(wrong.run({ weight: 2 }, {})).rejects.toThrow("doesn't match its Result");
    expect(wrong.verify()).toHaveLength(1);
    const erring = new WorkflowMock('shipping-cost', target, [
      new WorkflowMockCall(undefined, undefined, undefined, undefined, undefined, { message: 'Down' }),
    ]);
    await expect(erring.run({ weight: 2 }, {})).rejects.toThrow('Down');
  });

  it('takes any params and gives any result for a workflow without schemas', async () => {
    const open: IWorkflow = { ...target, getSignature: () => ({ id: 'open' }) };
    const mock = new WorkflowMock('open', open, [
      new WorkflowMockCall(
        undefined,
        undefined,
        undefined,
        undefined,
        resolver(() => 'anything'),
        undefined,
      ),
    ]);
    expect(await mock.run('text', {})).toBe('anything');
    const used = new WorkflowMock('open', open, [
      new WorkflowMockCall(
        'once',
        1,
        undefined,
        undefined,
        resolver(() => 1),
        undefined,
      ),
    ]);
    await used.run(null, {});
    await expect(used.run(null, {})).rejects.toThrow("its call 'once': it is used up");
  });
});

describe('ModelMock', () => {
  const request: ModelRequest = {
    instructions: 'Answer',
    messages: [{ role: 'user', text: 'What does it cost?' }],
    tools: [],
  };

  it('replies with its replies in order: tool calls, then an answer as JSON', async () => {
    const texts: string[] = [];
    const mock = new ModelMock(
      'claude',
      [
        new ModelMockReply(
          undefined,
          undefined,
          undefined,
          undefined,
          [{ tool: 'shipping-cost', input: { weight: 2 } }, { tool: 'ping' }],
          undefined,
          undefined,
        ),
        new ModelMockReply(
          'answer',
          resolver(({ request: asked }) => (asked as ModelRequest).messages.length === 1),
          undefined,
          { answer: 'It costs 6.5' },
          [],
          undefined,
          { input: 10, output: 5 },
        ),
      ],
      contextOf(),
    );
    expect(mock.getId()).toBe('claude');
    expect(await mock.generate(request)).toEqual({
      message: {
        role: 'assistant',
        text: '',
        calls: [
          { id: 'claude-1-1', name: 'shipping-cost', input: { weight: 2 } },
          { id: 'claude-1-2', name: 'ping', input: {} },
        ],
      },
      stop: 'tool_calls',
      usage: { input: 0, output: 0, cached: 0 },
    });
    expect(await mock.generate({ ...request, onText: (text) => texts.push(text) })).toEqual({
      message: { role: 'assistant', text: '{"answer":"It costs 6.5"}', calls: [] },
      stop: 'end',
      usage: { input: 10, output: 5, cached: 0 },
    });
    expect(texts).toEqual(['{"answer":"It costs 6.5"}']);
    expect(mock.verify()).toEqual([]);
  });

  it('gives a text, and a stop of its own', async () => {
    const mock = new ModelMock('gpt', [
      new ModelMockReply(undefined, undefined, 'Sorry', undefined, undefined, 'refusal', undefined),
    ]);
    expect(await mock.generate(request)).toMatchObject({ message: { text: 'Sorry' }, stop: 'refusal' });
  });

  it('refuses a request past its last reply, and a reply whose condition gives false', async () => {
    const none = new ModelMock('claude', [], undefined, source);
    await expect(none.generate(request)).rejects.toThrow(
      'No mock replies for the model @claude: mock it with Model(@claude)',
    );
    expect(none.verify()).toEqual([
      { message: 'No mock replies for the model @claude: mock it with Model(@claude)', source },
    ]);

    const one = new ModelMock('claude', [
      new ModelMockReply(undefined, undefined, 'Hi', undefined, undefined, undefined, undefined),
    ]);
    await one.generate(request);
    await expect(one.generate(request)).rejects.toThrow(
      'The model @claude was asked 2 times, but its mock has 1 reply',
    );

    const picky = new ModelMock('claude', [
      new ModelMockReply(
        'check',
        resolver(() => false),
        'Hi',
        undefined,
        undefined,
        undefined,
        undefined,
        source,
      ),
      new ModelMockReply(
        undefined,
        resolver(() => false),
        'Hi',
        undefined,
        undefined,
        undefined,
        undefined,
      ),
    ]);
    await expect(picky.generate(request)).rejects.toThrow(
      "The condition of the reply 'check' of the mock of @claude gave false",
    );
    await expect(picky.generate(request)).rejects.toThrow(
      'The condition of the reply 2 of the mock of @claude gave false',
    );
    expect(picky.verify()).toHaveLength(2);
  });

  it('reports replies that went unused', async () => {
    const mock = new ModelMock('claude', [
      new ModelMockReply(undefined, undefined, 'Hi', undefined, undefined, undefined, undefined),
      new ModelMockReply(undefined, undefined, 'Bye', undefined, undefined, undefined, undefined),
      new ModelMockReply(undefined, undefined, 'Again', undefined, undefined, undefined, undefined),
    ]);
    expect(mock.verify()).toEqual([
      { message: 'The model @claude was asked 0 times, so 3 replies of its mock went unused', source: undefined },
    ]);
    await mock.generate(request);
    await mock.generate(request);
    expect(mock.verify()).toEqual([
      { message: 'The model @claude was asked 2 times, so 1 reply of its mock went unused', source: undefined },
    ]);
  });
});

describe('mocks in debug mode', () => {
  const at = (line: number): SourceLocation => ({ ...source, line });
  const request: ModelRequest = { instructions: 'Answer', messages: [{ role: 'user', text: 'Hi' }], tools: [] };

  it("report when a connector's mock is asked, at the mock, and when it answers, at the call that answers", async () => {
    const recording = new RecordingDebugger();
    const debug = recording.handle('TestSuite/Mocks/Connector', 'api');
    const mock = new ConnectorMock(
      'api',
      [],
      [
        new ConnectorCall('fetch', undefined, { method: 'GET' }, undefined, ok, undefined, at(5)),
        new ConnectorCall('broken', undefined, { method: 'PUT' }, undefined, undefined, { message: 'Down' }, at(8)),
      ],
      contextOf(),
      at(4),
      debug,
    );
    await mock.do({ method: 'GET' });
    await expect(mock.do({ method: 'PUT' })).rejects.toThrow(MockedError);
    await expect(mock.do({ method: 'DELETE' })).rejects.toThrow(MockError);
    expect(
      recording.points.map(({ name, source: place, values, error }) => [name, place?.line, values, error]),
    ).toEqual([
      ['mock', 4, { request: { method: 'GET' } }, undefined],
      ['answer', 5, { request: { method: 'GET' }, answer: { status: 200 } }, undefined],
      ['mock', 4, { request: { method: 'PUT' } }, undefined],
      // The error a call gives is its answer, where a breakpoint pauses.
      ['answer', 8, { request: { method: 'PUT' }, error: { message: 'Down', name: 'MockedError' } }, undefined],
      ['mock', 4, { request: { method: 'DELETE' } }, undefined],
      // A call nothing answers is a failure, at the mock.
      ['answer', 4, { request: { method: 'DELETE' } }, expect.any(MockError)],
    ]);
  });

  it("report a workflow's mock with what its schemas mark sensitive masked", async () => {
    const recording = new RecordingDebugger();
    const secretive: IWorkflow = {
      getId: () => 'pay',
      getDescription: () => undefined,
      getSignature: () => ({
        id: 'pay',
        params: { type: 'object', properties: [{ name: 'card', schema: { type: 'string', sensitive: true } }] },
        result: { type: 'object', properties: [{ name: 'token', schema: { type: 'string', sensitive: true } }] },
      }),
      run: () => Promise.reject(new Error('The real one ran')),
    };
    const mock = new WorkflowMock(
      'pay',
      secretive,
      [
        new WorkflowMockCall(
          undefined,
          undefined,
          undefined,
          undefined,
          resolver(() => ({ token: 't' })),
          undefined,
          at(6),
        ),
      ],
      contextOf(),
      at(5),
      recording.handle('TestSuite/Mocks/Workflow', 'pay'),
    );
    expect(await mock.run({ card: '4242' }, {})).toEqual({ token: 't' });
    expect(recording.points.map(({ name, source: place, values }) => [name, place?.line, values])).toEqual([
      ['mock', 5, { params: { card: SENSITIVE_MASK } }],
      ['answer', 6, { params: { card: SENSITIVE_MASK }, answer: { token: SENSITIVE_MASK } }],
    ]);
  });

  it("report a model's mock when it is asked and when it replies, at the reply", async () => {
    const recording = new RecordingDebugger();
    const mock = new ModelMock(
      'claude',
      [new ModelMockReply('hi', undefined, 'Hello', undefined, undefined, undefined, undefined, at(9))],
      undefined,
      at(8),
      recording.handle('TestSuite/Mocks/Model', 'claude'),
    );
    await mock.generate(request);
    await expect(mock.generate(request)).rejects.toThrow(MockError);
    const asked = { request: { instructions: 'Answer', messages: [{ role: 'user', text: 'Hi' }], tools: [] } };
    expect(
      recording.points.map(({ name, source: place, values, error }) => [name, place?.line, values, error]),
    ).toEqual([
      ['mock', 8, asked, undefined],
      [
        'answer',
        9,
        {
          ...asked,
          answer: {
            message: { role: 'assistant', text: 'Hello', calls: [] },
            stop: 'end',
            usage: { input: 0, output: 0, cached: 0 },
          },
        },
        undefined,
      ],
      ['mock', 8, asked, undefined],
      ['answer', 8, asked, expect.any(MockError)],
    ]);
  });
});

describe('Mocks', () => {
  it('holds the mocks of a test', () => {
    expect(new Mocks().getDefinitions()).toEqual([]);
    expect(new Mocks(['a']).getDefinitions()).toEqual(['a']);
  });
});
