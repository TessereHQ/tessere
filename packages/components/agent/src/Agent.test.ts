import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it } from '@jest/globals';
import type {
  IToolProvider,
  ProvidedTool,
  ProvidedToolResult,
  ExecutionScope,
  ExecutionValues,
  IEventEmitter,
  IExecutionContext,
  IProgress,
  ITelemetry,
  IWorkflow,
  ProgressRun,
  IResolver,
  Schema,
  LogInput,
  ScopeKey,
  Session,
  SourceLocation,
  TelemetryAttributes,
} from '@tessere/core';
import {
  APP_LOG_LEVEL,
  PROGRESS,
  RecordingDebugger,
  RecordingTelemetry,
  SENSITIVE_MASK,
  TOOL_CALL,
  WorkflowParamsError,
} from '@tessere/core';
import { Workflow, WorkflowResultError } from '@tessere/workflow';
import { AbstractModel } from './AbstractModel';
import { Agent } from './Agent';
import type { AgentParams, AgentResult, AgentTool } from './Agent';
import { ConnectorTools } from './ConnectorTools';
import { AgentError } from './Errors';
import type { IModel, ModelMessage, ModelReply, ModelRequest, ToolCallPart } from './Model';
import { PromptStep } from './PromptStep';
import { TOKEN_BUDGET, TokenBudget } from './Run';
import { ToolCall } from './ToolCall';

type Frame = { session?: Session; scope: ExecutionScope; values: ReadonlyMap<ScopeKey<unknown>, unknown> };

// An execution context as the runtime's, on AsyncLocalStorage.
class Sessions implements IExecutionContext {
  private readonly storage = new AsyncLocalStorage<Frame>();

  session(): Session | undefined {
    return this.frame().session;
  }

  values(): ExecutionValues {
    return { config: {} };
  }

  scope(): ExecutionScope {
    return this.frame().scope;
  }

  get<T>(key: ScopeKey<T>): T | undefined {
    return this.frame().values.get(key) as T | undefined;
  }

  trace(): undefined {
    return undefined;
  }

  within<T>(scope: ExecutionScope, fn: () => T): T {
    const frame = this.frame();
    return this.storage.run({ ...frame, scope: { ...frame.scope, ...scope } }, fn);
  }

  withValue<V, T>(key: ScopeKey<V>, value: V, fn: () => T): T {
    const frame = this.frame();
    return this.storage.run({ ...frame, values: new Map(frame.values).set(key, value) }, fn);
  }

  private frame(): Frame {
    return this.storage.getStore() ?? { scope: {}, values: new Map() };
  }
}

const store = new Sessions();

type Emitted = { name: string; data: unknown; scope: ExecutionScope };

// Records what is emitted, with its data built and the scope of the moment.
class Events implements IEventEmitter {
  readonly emitted: Emitted[] = [];

  emit(name: string, data?: LogInput): void {
    const built: unknown = typeof data === 'function' ? (data as () => unknown)() : data;
    this.emitted.push({ name, data: built, scope: store.scope() });
  }

  named(name: string): Emitted[] {
    return this.emitted.filter((each) => each.name === name);
  }
}

// What the scripted model does on a turn: answer with text, call tools, or
// stop for another reason. `pieces` is the text as it arrives, for a run that
// is followed; without it, the text arrives at once.
type Turn = { text?: string; pieces?: string[]; calls?: ToolCallPart[]; stop?: ModelReply['stop']; usage?: number };

// A model that plays these turns in order, keeping each request it is given,
// the scope it was called in, and what it was given under TOOL_CALL.
function scripted(...turns: (Turn | ((request: ModelRequest) => Turn))[]): IModel & {
  requests: ModelRequest[];
  scopes: ExecutionScope[];
  toolCalls: (TelemetryAttributes | undefined)[];
} {
  const requests: ModelRequest[] = [];
  const scopes: ExecutionScope[] = [];
  const toolCalls: (TelemetryAttributes | undefined)[] = [];
  return {
    requests,
    scopes,
    toolCalls,
    getId: () => 'model',
    generate(request) {
      requests.push({ ...request, messages: [...request.messages] });
      scopes.push(store.scope());
      toolCalls.push(store.get(TOOL_CALL));
      const next = turns.shift();
      if (next === undefined) {
        return Promise.reject(new Error('The script has no more turns'));
      }
      const turn = typeof next === 'function' ? next(request) : next;
      for (const piece of turn.pieces ?? (turn.text === undefined ? [] : [turn.text])) {
        request.onText?.(piece);
      }
      const calls = turn.calls ?? [];
      return Promise.resolve({
        message: { role: 'assistant', text: turn.text ?? turn.pieces?.join('') ?? '', calls },
        stop: turn.stop ?? (calls.length > 0 ? 'tool_calls' : 'end'),
        usage: { input: turn.usage ?? 10, output: 0, cached: 0 },
      });
    },
  };
}

function resolver(read: (context: Record<string, unknown>) => unknown): IResolver {
  return { resolve: (context) => Promise.resolve(read(context)) };
}

// A schema of an object whose properties all have a schema, and are
// required unless `optional` names them.
function object(properties: Record<string, Schema>, optional: string[] = []): Schema {
  return {
    type: 'object',
    properties: Object.entries(properties).map(([name, schema]) => ({
      name,
      schema,
      ...(optional.includes(name) ? {} : { required: true }),
    })),
  };
}

const shippingParams = object({
  weight: { type: 'number', exclusiveMinimum: 0 },
  country: { type: 'string', enum: ['NL', 'DE', 'FR'] },
});

// The same, as the model is given it, in JSON Schema.
const shippingInput = {
  type: 'object',
  properties: {
    weight: { type: 'number', exclusiveMinimum: 0 },
    country: { type: 'string', enum: ['NL', 'DE', 'FR'] },
  },
  required: ['weight', 'country'],
  additionalProperties: false,
};

// The shipping-cost workflow of the proposal's example.
function shippingCost(seen: unknown[] = []): Workflow {
  const rates: Record<string, { base: number; perKg: number }> = {
    NL: { base: 4.5, perKg: 1 },
    DE: { base: 5.5, perKg: 2 },
    FR: { base: 6, perKg: 2.5 },
  };
  return new Workflow('shipping-cost', store, new Events(), {
    description: 'Calculates the cost of shipping a parcel, in euros',
    params: { schema: shippingParams },
    result: {
      resolver: resolver(({ params }) => {
        const { weight, country } = params as { weight: number; country: string };
        seen.push({ params, scope: store.scope() });
        const rate = rates[country] ?? { base: 0, perKg: 0 };
        return { cost: rate.base + rate.perKg * weight, currency: 'EUR' };
      }),
    },
  });
}

const question: AgentParams = { schema: object({ question: { type: 'string' } }) };
const answer: AgentResult = { schema: object({ answer: { type: 'string' } }) };

type Options = {
  id?: string;
  tools?: AgentTool[];
  params?: AgentParams | undefined;
  result?: AgentResult | undefined;
  prompt?: IResolver | undefined;
  messages?: IResolver;
  maxTurns?: number;
  timeout?: number;
  tokenBudget?: number;
  parallelTools?: boolean;
  events?: Events;
  logLevel?: 'debug';
  telemetry?: RecordingTelemetry;
  debug?: RecordingDebugger;
  source?: { file: string; importChain: string[]; line: number; column: number };
  traced?: Record<string, IResolver>;
};

function agent(model: IModel, options: Options = {}): Agent {
  return new Agent(
    options.id ?? 'shipping-assistant',
    'Answers questions about shipping costs',
    model,
    'You answer questions about shipping costs.',
    'prompt' in options ? options.prompt : resolver(({ params }) => (params as { question: string }).question),
    options.messages,
    'params' in options ? options.params : question,
    'result' in options ? options.result : answer,
    options.tools,
    options.maxTurns,
    options.timeout,
    options.tokenBudget,
    options.parallelTools,
    store,
    options.events ?? new Events(),
    options.logLevel,
    undefined,
    options.telemetry?.handle('Agent', options.id ?? 'shipping-assistant'),
    options.source,
    options.debug?.handle('Agent', options.id ?? 'shipping-assistant'),
    options.traced,
  );
}

const ask = (text: string) => ({ question: text });
const call = (name: string, input: unknown, id = `call-${name}`): ToolCallPart => ({ id, name, input });

describe('Agent', () => {
  it('calls the tools the model asks for, and answers as its Result says', async () => {
    const seen: unknown[] = [];
    const model = scripted(
      { calls: [call('shipping-cost', { weight: 2, country: 'DE' })] },
      { text: '{"answer":"Shipping a 2 kg parcel to Germany costs €9.50."}' },
    );
    const events = new Events();
    const tool = new ToolCall('shipping-cost', shippingCost(seen), undefined, undefined);
    const assistant = agent(model, { tools: [tool], events });

    expect(await assistant.run(ask('What does a 2 kg parcel to Germany cost?'), {})).toEqual({
      answer: 'Shipping a 2 kg parcel to Germany costs €9.50.',
    });

    // The model saw the tool as the workflow describes itself.
    const [first, second] = model.requests;
    expect(first).toMatchObject({
      instructions: 'You answer questions about shipping costs.',
      messages: [{ role: 'user', text: 'What does a 2 kg parcel to Germany cost?' }],
      tools: [
        {
          name: 'shipping-cost',
          description: 'Calculates the cost of shipping a parcel, in euros',
          inputSchema: shippingInput,
        },
      ],
      output: {
        type: 'object',
        properties: { answer: { type: 'string' } },
        required: ['answer'],
        additionalProperties: false,
      },
      parallelTools: true,
    });
    expect(second?.messages.at(-1)).toEqual({
      role: 'tool',
      results: [{ id: 'call-shipping-cost', output: '{"cost":9.5,"currency":"EUR"}', isError: false }],
    });

    // The agent and its tool each ran in a scope of their own.
    expect(model.scopes[0]).toEqual({ workflowId: 'shipping-assistant', stepId: undefined });
    expect(seen).toEqual([
      { params: { weight: 2, country: 'DE' }, scope: { workflowId: 'shipping-cost', stepId: undefined } },
    ]);
    expect(events.emitted.map(({ name }) => name)).toEqual([
      'agent.started',
      'turn.completed',
      'message.generated',
      'tool.started',
      'tool.completed',
      'turn.completed',
      'message.generated',
      'agent.completed',
    ]);
    expect(events.named('turn.completed')[0]?.data).toMatchObject({
      turn: 1,
      stop: 'tool_calls',
      tools: ['shipping-cost'],
    });
    expect(events.named('agent.completed')[0]?.data).toMatchObject({ turns: 2 });
  });

  it('describes itself as a workflow', () => {
    const assistant = agent(scripted(), { tools: [] });
    expect(assistant.getId()).toBe('shipping-assistant');
    expect(assistant.getDescription()).toBe('Answers questions about shipping costs');
    expect(assistant.getSignature()).toEqual({
      id: 'shipping-assistant',
      description: 'Answers questions about shipping costs',
      params: question.schema,
      result: answer.schema,
      holdsSensitive: false,
    });
    expect(assistant.getTools()).toEqual([]);
  });

  it('tells the model what is wrong with arguments a tool rejects, so that it corrects them', async () => {
    const events = new Events();
    const model = scripted(
      { calls: [call('shipping-cost', { weight: 2, country: 'Germany' })] },
      { calls: [call('shipping-cost', { weight: 2, country: 'DE' })] },
      { text: '{"answer":"€9.50"}' },
    );
    const tool = new ToolCall('shipping-cost', shippingCost(), undefined, undefined);
    expect(await agent(model, { tools: [tool], events }).run(ask('?'), {})).toEqual({ answer: '€9.50' });
    const rejected = model.requests[1]?.messages.at(-1) as Extract<ModelMessage, { role: 'tool' }>;
    expect(rejected.results[0]?.isError).toBe(true);
    expect(JSON.parse(rejected.results[0]?.output ?? '')).toEqual({
      error: 'The arguments are not valid',
      problems: [{ path: 'country', code: 'enum', message: 'country must be one of NL, DE, FR' }],
    });
    expect(events.named('tool.failed')[0]?.data).toMatchObject({ tool: 'shipping-cost', turn: 1 });
  });

  it("tells the model a tool failed, without its details, and about a tool it doesn't have", async () => {
    const broken = new Workflow('broken', store, new Events(), {
      description: 'Fails',
      result: { resolver: resolver(() => Promise.reject(new Error('database password is wrong'))) },
    });
    const model = scripted({ calls: [call('broken', {}), call('nope', {})] }, { text: '{"answer":"Sorry"}' });
    await agent(model, { tools: [new ToolCall('broken', broken, undefined, undefined)] }).run(ask('?'), {});
    const results = (model.requests[1]?.messages.at(-1) as Extract<ModelMessage, { role: 'tool' }>).results;
    expect(results).toEqual([
      { id: 'call-broken', output: '{"error":"The tool failed"}', isError: true },
      { id: 'call-nope', output: '{"error":"There is no tool \'nope\'"}', isError: true },
    ]);
  });

  it('binds the parameters a script fixes, which the model neither sees nor overrides', async () => {
    const seen: unknown[] = [];
    const model = scripted(
      { calls: [call('shipping-cost', { weight: 1, country: 'FR' })] },
      { text: '{"answer":"ok"}' },
    );
    const tool = new ToolCall(
      'shipping-cost',
      shippingCost(seen),
      'Call it for every price',
      resolver(({ params }) => ({ country: (params as { home: string }).home })),
    );
    const params = { schema: object({ question: { type: 'any' }, home: { type: 'any' } }, ['question', 'home']) };
    await agent(model, { tools: [tool], params }).run({ question: '?', home: 'NL' }, {});
    expect(model.requests[0]?.tools[0]).toEqual({
      name: 'shipping-cost',
      description: 'Call it for every price',
      inputSchema: {
        type: 'object',
        properties: { weight: { type: 'number', exclusiveMinimum: 0 } },
        required: ['weight'],
        additionalProperties: false,
      },
    });
    expect(seen).toMatchObject([{ params: { weight: 1, country: 'NL' } }]);
  });

  it('does not let the model give a parameter the script binds without a value', async () => {
    const seen: unknown[] = [];
    const events = new Events();
    const model = scripted(
      { calls: [call('shipping-cost', { weight: 1, country: 'FR' })] },
      { text: '{"answer":"Sorry"}' },
    );
    const tool = new ToolCall(
      'shipping-cost',
      shippingCost(seen),
      undefined,
      resolver(({ params }) => ({ country: (params as { home?: string }).home })),
    );
    const params = { schema: object({ question: { type: 'any' }, home: { type: 'any' } }, ['question', 'home']) };
    // The agent is not given the home that the script binds the country to.
    await agent(model, { tools: [tool], params, events }).run({ question: '?' }, {});
    // The model still does not see the country, so it cannot choose one.
    expect(model.requests[0]?.tools[0]?.inputSchema).toEqual({
      type: 'object',
      properties: { weight: { type: 'number', exclusiveMinimum: 0 } },
      required: ['weight'],
      additionalProperties: false,
    });
    // And the one it gave all the same is not used: the tool does not run.
    const results = (model.requests[1]?.messages.at(-1) as Extract<ModelMessage, { role: 'tool' }>).results;
    expect(results).toEqual([{ id: 'call-shipping-cost', output: '{"error":"The tool failed"}', isError: true }]);
    expect(seen).toEqual([]);
    expect(events.named('tool.failed')[0]?.data).toMatchObject({
      tool: 'shipping-cost',
      error: "The params of the tool 'shipping-cost' give no value for 'country'",
    });
  });

  it('runs tool calls one after another when parallel tools are off', async () => {
    const model = scripted(
      {
        calls: [
          call('shipping-cost', { weight: 1, country: 'NL' }, 'a'),
          call('shipping-cost', { weight: 2, country: 'NL' }, 'b'),
        ],
      },
      { text: '{"answer":"ok"}' },
    );
    const tool = new ToolCall('shipping-cost', shippingCost(), undefined, undefined);
    await agent(model, { tools: [tool], parallelTools: false }).run(ask('?'), {});
    expect(model.requests[0]?.parallelTools).toBe(false);
    const results = (model.requests[1]?.messages.at(-1) as Extract<ModelMessage, { role: 'tool' }>).results;
    expect(results.map(({ id }) => id)).toEqual(['a', 'b']);
  });

  it('asks once more for an answer without the shape of its Result, then fails', async () => {
    const repaired = scripted({ text: 'It costs €9.50' }, { text: '{"answer":"€9.50"}' });
    expect(await agent(repaired).run(ask('?'), {})).toEqual({ answer: '€9.50' });
    expect(repaired.requests[1]?.messages.at(-1)).toMatchObject({ role: 'user' });

    const wrong = scripted({ text: 'nope' }, { text: '{"other":1}' });
    await expect(agent(wrong).run(ask('?'), {})).rejects.toBeInstanceOf(WorkflowResultError);
  });

  it('answers in text without a Result, and prompts with its parameters as JSON without a prompt', async () => {
    const model = scripted({ text: 'Hello' });
    const assistant = new Agent(
      'greeter',
      undefined,
      model,
      '',
      undefined,
      resolver(() => [
        { role: 'user', text: 'Hi' },
        { role: 'assistant', text: 'Hello!' },
      ]),
      question,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      store,
      new Events(),
      'debug',
    );
    expect(await assistant.run(ask('Again?'), {})).toBe('Hello');
    expect(model.requests[0]?.messages).toEqual([
      { role: 'user', text: 'Hi' },
      { role: 'assistant', text: 'Hello!', calls: [] },
      { role: 'user', text: '{"question":"Again?"}' },
    ]);
    expect(model.requests[0]?.output).toBeUndefined();
  });

  it('runs with the log level it sets', async () => {
    let level: unknown;
    const model = scripted(() => {
      level = store.get(APP_LOG_LEVEL);
      return { text: '{"answer":"ok"}' };
    });
    await agent(model, { logLevel: 'debug' }).run(ask('?'), {});
    expect(level).toBeDefined();
  });

  it('refuses parameters that are not valid, and earlier turns that are not messages', async () => {
    await expect(agent(scripted()).run({ other: 1 }, {})).rejects.toBeInstanceOf(WorkflowParamsError);
    await expect(agent(scripted(), { params: undefined }).run({ a: 1 }, {})).rejects.toThrow(
      'The agent takes no parameters',
    );
    expect(await agent(scripted({ text: '{"answer":"ok"}' }), { params: undefined }).run(undefined, {})).toEqual({
      answer: 'ok',
    });
    const messages = (value: unknown) => agent(scripted(), { messages: resolver(() => value) }).run(ask('?'), {});
    await expect(messages('not a list')).rejects.toThrow("The messages of agent 'shipping-assistant' must give a list");
    await expect(messages([{ role: 'system', text: 'x' }])).rejects.toThrow('Message 1 of agent');
  });

  it('stops after its turns, its time or its budget, and reports why', async () => {
    const looping = () => ({ calls: [call('shipping-cost', { weight: 1, country: 'NL' })] });
    const tool = new ToolCall('shipping-cost', shippingCost(), undefined, undefined);
    const events = new Events();
    await expect(
      agent(scripted(looping, looping, looping), { tools: [tool], maxTurns: 2, events }).run(ask('?'), {}),
    ).rejects.toMatchObject({ code: 'AGENT_TURN_LIMIT' });
    expect(events.named('agent.failed')[0]?.data).toMatchObject({ error: { code: 'AGENT_TURN_LIMIT' } });

    const slow: IModel = { getId: () => 'slow', generate: () => new Promise(() => undefined) };
    await expect(agent(slow, { timeout: 20 }).run(ask('?'), {})).rejects.toMatchObject({ code: 'AGENT_TIMEOUT' });

    const failing: IModel = {
      getId: () => 'failing',
      generate: () =>
        new Promise((resolve, reject) =>
          setTimeout(() => {
            reject(new Error('aborted'));
          }, 30),
        ),
    };
    await expect(agent(failing, { timeout: 10 }).run(ask('?'), {})).rejects.toMatchObject({ code: 'AGENT_TIMEOUT' });

    await expect(
      agent(scripted(looping, looping), { tools: [tool], tokenBudget: 15 }).run(ask('?'), {}),
    ).rejects.toMatchObject({ code: 'AGENT_BUDGET' });
  });

  it('fails when the model declines', async () => {
    await expect(agent(scripted({ stop: 'refusal' })).run(ask('?'), {})).rejects.toEqual(
      new AgentError('MODEL_REFUSED', "The model declined to answer agent 'shipping-assistant'"),
    );
  });

  it('calls other agents as tools, which draw on its budget', async () => {
    const advisorModel = scripted({ text: '{"advice":"Wrap it in bubble wrap"}', usage: 30 });
    const advisor = new Agent(
      'packaging-advisor',
      'Advises how to pack an item',
      advisorModel,
      'You advise on packing.',
      resolver(({ params }) => `How should I pack this: ${(params as { item: string }).item}`),
      undefined,
      { schema: object({ item: { type: 'string' } }) },
      { schema: object({ advice: { type: 'string' } }) },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      store,
      new Events(),
    );
    let budget: TokenBudget | undefined;
    const advisorWithBudget: IModel = {
      getId: () => 'advisor',
      generate: (request) => {
        budget = store.get(TOKEN_BUDGET);
        return advisorModel.generate(request);
      },
    };
    Object.assign(advisor, { model: advisorWithBudget });

    const model = scripted(
      {
        calls: [
          call('shipping-cost', { weight: 2, country: 'DE' }, 'a'),
          call('packaging-advisor', { item: 'glass vase' }, 'b'),
        ],
        usage: 20,
      },
      { text: '{"answer":"€9.50, and wrap it in bubble wrap"}', usage: 10 },
    );
    const tools = [
      new ToolCall('shipping-cost', shippingCost(), undefined, undefined),
      new ToolCall('packaging-advisor', advisor, undefined, undefined),
    ];
    expect(await agent(model, { tools, tokenBudget: 100 }).run(ask('?'), {})).toEqual({
      answer: '€9.50, and wrap it in bubble wrap',
    });
    expect(model.requests[0]?.tools.map(({ name }) => name)).toEqual(['shipping-cost', 'packaging-advisor']);
    const results = (model.requests[1]?.messages.at(-1) as Extract<ModelMessage, { role: 'tool' }>).results;
    expect(results.map(({ output }) => JSON.parse(output) as unknown)).toEqual([
      { cost: 9.5, currency: 'EUR' },
      { advice: 'Wrap it in bubble wrap' },
    ]);
    // The advisor drew on the shipping assistant's budget: 100 - 20 - 30.
    expect(budget?.remaining()).toBe(40);
  });

  it('stops the agents it called when its run ends, which report that they were cancelled', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    // A model that only stops when its call is aborted.
    const waiting: IModel = {
      getId: () => 'waiting',
      generate: (request) =>
        new Promise((_, reject) => {
          signals.push(request.signal);
          request.signal?.addEventListener(
            'abort',
            () => {
              reject(new Error('The request was aborted'));
            },
            { once: true },
          );
        }),
    };
    const advisorEvents = new Events();
    // The advisor's own timeout, of two minutes, is far off.
    const advisor = agent(waiting, { id: 'packaging-advisor', events: advisorEvents });
    const model = scripted({ calls: [call('packaging-advisor', { question: 'Box or bag?' })] });
    const assistant = agent(model, {
      tools: [new ToolCall('packaging-advisor', advisor, undefined, undefined)],
      timeout: 30,
    });
    await expect(assistant.run(ask('How do I pack it?'), {})).rejects.toMatchObject({ code: 'AGENT_TIMEOUT' });
    // The advisor's run ends in its own time, just after its caller's.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(signals.map((signal) => signal?.aborted)).toEqual([true]);
    expect(advisorEvents.emitted.map(({ name }) => name)).toEqual(['agent.started', 'agent.cancelled']);
  });

  it("counts the prompt steps of its tools' workflows against its budget, and stops them with its run", async () => {
    const text = resolver(() => 'Which team handles this ticket?');
    const triage = (stepModel: IModel) =>
      new ToolCall(
        'triage',
        new Workflow('triage', store, new Events(), {
          description: 'Says which team handles a ticket',
          steps: [
            new PromptStep(
              'team',
              undefined,
              stepModel,
              undefined,
              text,
              undefined,
              undefined,
              undefined,
              undefined,
              store,
            ),
          ],
        }),
        undefined,
        undefined,
      );

    let budget: TokenBudget | undefined;
    const stepModel = scripted(() => {
      budget = store.get(TOKEN_BUDGET);
      return { text: 'orders', usage: 30 };
    });
    const model = scripted({ calls: [call('triage', {})], usage: 20 }, { text: '{"answer":"Orders"}', usage: 10 });
    await agent(model, { tools: [triage(stepModel)], tokenBudget: 100 }).run(ask('?'), {});
    // The step drew on the agent's budget: 100 - 20 - 30 - 10.
    expect(budget?.remaining()).toBe(40);

    // With nothing left, the step does not ask its model, and the run ends.
    const unasked = scripted({ text: 'orders' });
    const spent = scripted({ calls: [call('triage', {})], usage: 20 });
    await expect(agent(spent, { tools: [triage(unasked)], tokenBudget: 15 }).run(ask('?'), {})).rejects.toMatchObject({
      code: 'AGENT_BUDGET',
    });
    expect(unasked.requests).toEqual([]);

    // A step that is still asking its model stops when the run is out of time.
    let signal: AbortSignal | undefined;
    const waiting: IModel = {
      getId: () => 'waiting',
      generate: (request) =>
        new Promise((_, reject) => {
          signal = request.signal;
          request.signal?.addEventListener(
            'abort',
            () => {
              reject(new Error('The request was aborted'));
            },
            { once: true },
          );
        }),
    };
    const late = scripted({ calls: [call('triage', {})] });
    await expect(agent(late, { tools: [triage(waiting)], timeout: 30 }).run(ask('?'), {})).rejects.toMatchObject({
      code: 'AGENT_TIMEOUT',
    });
    expect(signal?.aborted).toBe(true);
  });
});

describe('TokenBudget', () => {
  it('gives the least of its own and the budgets around it, and spends from all of them', () => {
    const outer = new TokenBudget(100, undefined);
    const inner = new TokenBudget(50, outer);
    const unlimited = new TokenBudget(undefined, inner);
    unlimited.spend(30);
    expect([unlimited.remaining(), inner.remaining(), outer.remaining()]).toEqual([20, 20, 70]);
    expect(new TokenBudget(undefined, undefined).remaining()).toBe(Number.POSITIVE_INFINITY);
  });
});

// A progress channel that records what a run reports to it.
class Channel implements IProgress {
  readonly controller = new AbortController();
  readonly reported: unknown[][] = [];
  private runs = 0;

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  started(id: string): ProgressRun {
    this.runs += 1;
    const run = { id, run: this.runs };
    this.reported.push(['started', id, run.run]);
    return run;
  }

  text(run: ProgressRun, delta: string): void {
    this.reported.push(['text', run.id, run.run, delta]);
  }

  partial(run: ProgressRun, value: unknown): void {
    this.reported.push(['partial', run.id, run.run, value]);
  }

  retry(run: ProgressRun): void {
    this.reported.push(['retry', run.id, run.run]);
  }

  accepts(): boolean {
    return false;
  }

  event(): void {
    // Events reach a channel through the runtime's emitter, not tested here.
  }
}

describe('Agent, followed through a progress channel', () => {
  it('reports its start, and its answer as it is written, parsed as far as it goes', async () => {
    const channel = new Channel();
    const model = scripted({ pieces: ['{"answer":"It', ' costs', ' €9.50."}'] });
    const result = await store.withValue(PROGRESS, channel, () => agent(model).run(ask('How much?'), {}));
    expect(result).toEqual({ answer: 'It costs €9.50.' });
    // The first piece at once; the others within 50 ms of it, so only the
    // last of them, when the reply is complete.
    expect(channel.reported).toEqual([
      ['started', 'shipping-assistant', 1],
      ['partial', 'shipping-assistant', 1, { answer: 'It' }],
      ['partial', 'shipping-assistant', 1, { answer: 'It costs €9.50.' }],
    ]);
    expect(model.requests[0]?.onText).toBeInstanceOf(Function);
  });

  it('reports text as it arrives for an answer in text, and a retry before a repair turn', async () => {
    const channel = new Channel();
    const text = scripted({ pieces: ['It costs ', '€9.50.'] });
    await store.withValue(PROGRESS, channel, () => agent(text, { result: undefined }).run(ask('How much?'), {}));
    expect(channel.reported).toEqual([
      ['started', 'shipping-assistant', 1],
      ['text', 'shipping-assistant', 1, 'It costs '],
      ['text', 'shipping-assistant', 1, '€9.50.'],
    ]);

    const repaired = new Channel();
    const model = scripted({ text: 'Sentence first' }, { text: '{"answer":"€9.50"}' });
    await store.withValue(PROGRESS, repaired, () => agent(model).run(ask('How much?'), {}));
    expect(repaired.reported).toEqual([
      ['started', 'shipping-assistant', 1],
      ['retry', 'shipping-assistant', 1],
      ['partial', 'shipping-assistant', 1, { answer: '€9.50' }],
    ]);
  });

  it('gives the agents it calls the same channel, each run with its own number', async () => {
    const channel = new Channel();
    const advisor = agent(scripted({ pieces: ['Use a box.'] }), {
      id: 'packaging-advisor',
      result: undefined,
    });
    const model = scripted(
      { calls: [call('packaging-advisor', { question: 'Box or bag?' })] },
      { text: '{"answer":"A box."}' },
    );
    const assistant = agent(model, { tools: [new ToolCall('packaging-advisor', advisor, undefined, undefined)] });
    await store.withValue(PROGRESS, channel, () => assistant.run(ask('How do I pack it?'), {}));
    expect(channel.reported).toEqual([
      ['started', 'shipping-assistant', 1],
      ['started', 'packaging-advisor', 2],
      ['text', 'packaging-advisor', 2, 'Use a box.'],
      ['partial', 'shipping-assistant', 1, { answer: 'A box.' }],
    ]);
  });

  it('stops when nobody follows its run any more, and reports it as cancelled', async () => {
    const channel = new Channel();
    const events = new Events();
    const waiting: IModel = {
      getId: () => 'model',
      generate: (request) =>
        new Promise((_, reject) => {
          request.signal?.addEventListener('abort', () => {
            reject(new Error('The request was aborted'));
          });
          channel.controller.abort();
        }),
    };
    const run = store.withValue(PROGRESS, channel, () => agent(waiting, { events }).run(ask('How much?'), {}));
    await expect(run).rejects.toMatchObject({ code: 'AGENT_CANCELLED' });
    expect(events.emitted.map(({ name }) => name)).toEqual(['agent.started', 'agent.cancelled']);
  });

  it('runs as before without a channel', async () => {
    const model = scripted({ text: '{"answer":"€9.50"}' });
    await agent(model).run(ask('How much?'), {});
    expect(model.requests[0]?.onText).toBeUndefined();
  });
});

// A connector's tools, as a tool provider gives them: a parcel tracker, which
// keeps the calls it is given, and the signal of each.
class Tracker implements IToolProvider {
  readonly calls: { name: string; args: unknown; signal: AbortSignal | undefined }[] = [];
  // What each call was given under TOOL_CALL.
  readonly given: (TelemetryAttributes | undefined)[] = [];
  listings = 0;

  constructor(
    private readonly listed: ProvidedTool[] = [
      {
        name: 'track',
        description: 'Tells where a parcel is',
        inputSchema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
      },
      { name: 'cancel', inputSchema: { type: 'object' } },
    ],
    private readonly answer: (name: string, signal: AbortSignal | undefined) => Promise<ProvidedToolResult> = () =>
      Promise.resolve({ output: '{"at":"Utrecht"}', isError: false, structured: { at: 'Utrecht' } }),
  ) {}

  listTools(): Promise<readonly ProvidedTool[]> {
    this.listings += 1;
    return Promise.resolve(this.listed);
  }

  callTool(name: string, args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<ProvidedToolResult> {
    this.calls.push({ name, args, signal });
    this.given.push(store.get(TOOL_CALL));
    return this.answer(name, signal);
  }
}

describe('Agent, with the tools of a connector', () => {
  it('offers the tools the connector lists, with its prefix, and calls them by their own names', async () => {
    const tracker = new Tracker();
    const events = new Events();
    const model = scripted({ calls: [call('parcels_track', { code: 'NL123' })] }, { text: '{"answer":"In Utrecht."}' });
    const assistant = agent(model, {
      tools: [new ConnectorTools('parcels', tracker, undefined, 'parcels_')],
      events,
    });

    expect(await assistant.run(ask('Where is NL123?'), {})).toEqual({ answer: 'In Utrecht.' });
    expect(model.requests[0]?.tools).toEqual([
      {
        name: 'parcels_track',
        description: 'Tells where a parcel is',
        inputSchema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
      },
      { name: 'parcels_cancel', description: '', inputSchema: { type: 'object' } },
    ]);
    expect(tracker.calls).toMatchObject([{ name: 'track', args: { code: 'NL123' } }]);
    expect(tracker.calls[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(model.requests[1]?.messages.at(-1)).toEqual({
      role: 'tool',
      results: [{ id: 'call-parcels_track', output: '{"at":"Utrecht"}', isError: false }],
    });
    expect(events.named('tool.completed')[0]?.data).toMatchObject({ tool: 'parcels_track', turn: 1 });
  });

  it('offers only the tools in include, beside its workflows, and lists them for each run', async () => {
    const tracker = new Tracker();
    const model = scripted({ text: '{"answer":"a"}' }, { text: '{"answer":"b"}' });
    const assistant = agent(model, {
      tools: [
        new ToolCall('shipping-cost', shippingCost(), undefined, undefined),
        new ConnectorTools('parcels', tracker, ['track'], undefined),
      ],
    });
    await assistant.run(ask('One'), {});
    await assistant.run(ask('Two'), {});
    expect(model.requests[0]?.tools.map(({ name }) => name)).toEqual(['shipping-cost', 'track']);
    expect(tracker.listings).toBe(2);
    expect(assistant.getTools()).toHaveLength(2);
  });

  it('gives the model what a tool says of the failure it reports', async () => {
    const tracker = new Tracker(undefined, () => Promise.resolve({ output: 'No parcel NL999', isError: true }));
    const events = new Events();
    const model = scripted({ calls: [call('track', { code: 'NL999' })] }, { text: '{"answer":"Unknown parcel."}' });
    await agent(model, { tools: [new ConnectorTools('parcels', tracker, undefined, undefined)], events }).run(
      ask('Where is NL999?'),
      {},
    );
    expect(model.requests[1]?.messages.at(-1)).toEqual({
      role: 'tool',
      results: [{ id: 'call-track', output: 'No parcel NL999', isError: true }],
    });
    expect(events.named('tool.failed')[0]?.data).toMatchObject({ tool: 'track', error: 'The tool reported a failure' });
  });

  it('gives the model no details of a call that fails', async () => {
    const tracker = new Tracker(undefined, () => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.1:443')));
    const events = new Events();
    const model = scripted({ calls: [call('track', { code: 'NL1' })] }, { text: '{"answer":"Sorry."}' });
    await agent(model, { tools: [new ConnectorTools('parcels', tracker, undefined, undefined)], events }).run(
      ask('Where?'),
      {},
    );
    expect(model.requests[1]?.messages.at(-1)).toEqual({
      role: 'tool',
      results: [{ id: 'call-track', output: '{"error":"The tool failed"}', isError: true }],
    });
    expect(events.named('tool.failed')[0]?.data).toMatchObject({ error: 'connect ECONNREFUSED 10.0.0.1:443' });
  });

  it('stops a call of a connector when the run is out of time', async () => {
    const tracker = new Tracker(
      undefined,
      (_, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              reject(new Error('aborted'));
            },
            { once: true },
          );
        }),
    );
    const model = scripted({ calls: [call('track', { code: 'NL1' })] });
    const error = await agent(model, {
      tools: [new ConnectorTools('parcels', tracker, undefined, undefined)],
      timeout: 50,
    })
      .run(ask('Where?'), {})
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'AGENT_TIMEOUT' });
    expect(tracker.calls[0]?.signal?.aborted).toBe(true);
  });

  it('ends the run when the tools of a connector are not available', async () => {
    const tracker = new Tracker();
    tracker.listTools = () => Promise.reject(new Error('Failed to list the MCP tools'));
    const model = scripted({ text: '{"answer":"never"}' });
    const error = await agent(model, { tools: [new ConnectorTools('parcels', tracker, undefined, undefined)] })
      .run(ask('Where?'), {})
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AgentError);
    expect(error).toMatchObject({
      code: 'AGENT_TOOLS_UNAVAILABLE',
      message:
        "The tools of the connector 'parcels' are not available to the agent 'shipping-assistant': Failed to list the MCP tools",
    });
    expect(model.requests).toEqual([]);
  });

  it('ends the run when a tool in include is not listed', async () => {
    const model = scripted({ text: '{"answer":"never"}' });
    const error = await agent(model, { tools: [new ConnectorTools('parcels', new Tracker(), ['return'], undefined)] })
      .run(ask('Where?'), {})
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'AGENT_TOOLS_UNAVAILABLE' });
    expect((error as Error).message).toContain("The connector 'parcels' has no tool 'return'");
  });

  it('ends the run when two tools have the same name', async () => {
    const shipping = new Tracker([{ name: 'shipping-cost', inputSchema: { type: 'object' } }]);
    const model = scripted({ text: '{"answer":"never"}' });
    const error = await agent(model, {
      tools: [
        new ToolCall('shipping-cost', shippingCost(), undefined, undefined),
        new ConnectorTools('carrier', shipping, undefined, undefined),
      ],
    })
      .run(ask('How much?'), {})
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: 'AGENT_TOOL_CONFLICT',
      message: "The agent 'shipping-assistant' has two tools named 'shipping-cost'; give a connector's tools a prefix",
    });
  });
});

// A model of kind `model` that plays a scripted model's turns, as a model
// type does its provider's, through `AbstractModel`, which records its calls.
class Played extends AbstractModel {
  constructor(
    private readonly played: IModel,
    telemetry: ITelemetry,
    source?: SourceLocation,
  ) {
    super('claude', undefined, new Events(), telemetry, source);
  }

  getType(): string {
    return 'AnthropicModel';
  }

  getModel(): string {
    return 'claude-test';
  }

  protected call(request: ModelRequest): Promise<ModelReply> {
    return this.played.generate(request);
  }
}

// A workflow that an agent calls as a tool, which keeps what it was given
// under TOOL_CALL each time it runs, and starts no span: what a tool's
// component does with them is its own.
function probe(id: string, given: unknown[], run: () => Promise<unknown> = () => Promise.resolve('ok')): IWorkflow {
  return {
    getId: () => id,
    getDescription: () => 'A probe',
    getSignature: () => ({ id, description: 'A probe' }),
    run: () => {
      given.push(store.get(TOOL_CALL));
      return run();
    },
  };
}

describe('telemetry (OBS-003, OBS-004, OBS-011)', () => {
  const at = (line: number) => ({ file: 'index.tess', importChain: [], line, column: 3 });
  const toolCall = (name: string, id: string) => ({
    'gen_ai.operation.name': 'execute_tool',
    'gen_ai.tool.name': name,
    'gen_ai.tool.call.id': id,
  });

  it('runs in an Agent(@id) span, in which its model is called and its tools run, with no span of its own for a tool', async () => {
    const telemetry = new RecordingTelemetry();
    const model = new Played(
      scripted({ calls: [call('shipping-cost', { weight: 2, country: 'DE' })] }, { text: '{"answer":"€9.50"}' }),
      telemetry.handle('AnthropicModel', 'claude'),
      at(40),
    );
    const shipping = new Workflow('shipping-cost', store, new Events(), {
      params: { schema: shippingParams },
      result: { resolver: resolver(() => ({ cost: 9.5 })) },
      telemetry: telemetry.handle('Workflow', 'shipping-cost'),
    });
    const tool = new ToolCall('shipping-cost', shipping, undefined, undefined, at(5));
    await agent(model, { tools: [tool], telemetry, source: at(2) }).run(ask('What does it cost?'), {});

    // The run's span is named as the script reaches the agent, through a
    // reference, and says where the agent is written, counted from 1.
    const [run] = telemetry.named('Agent(@shipping-assistant)');
    expect(run).toMatchObject({ kind: 'internal', parentSpanId: undefined, failure: undefined });
    expect(run?.attributes).toEqual({
      'tessere.component.type': 'Agent',
      'tessere.component.id': 'shipping-assistant',
      'tessere.block.type': 'Agent',
      'tessere.block.id': 'shipping-assistant',
      'code.file.path': 'index.tess',
      'code.line.number': 3,
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.agent.name': 'shipping-assistant',
      'tessere.outcome': 'completed',
      'tessere.agent.turns': 2,
    });
    // Each turn's model call is a client span beneath it.
    const calls = telemetry.named('AnthropicModel(@claude)');
    expect(calls.map(({ kind, parentSpanId }) => [kind, parentSpanId])).toEqual([
      ['client', run?.spanId],
      ['client', run?.spanId],
    ]);
    // The tool's span is its workflow's run, with the tool call's attributes.
    const [shippingRun] = telemetry.named('Workflow(@shipping-cost)');
    expect(shippingRun?.parentSpanId).toBe(run?.spanId);
    expect(shippingRun?.attributes).toMatchObject(toolCall('shipping-cost', 'call-shipping-cost'));
    expect(telemetry.spans).toHaveLength(4);
    expect(telemetry.values('tessere.agent.duration').map(({ attributes }) => attributes)).toEqual([
      { 'gen_ai.agent.name': 'shipping-assistant', 'tessere.outcome': 'completed' },
    ]);
  });

  it("gives each tool its call's attributes while it runs, and the model none", async () => {
    const telemetry = new RecordingTelemetry();
    const given: unknown[] = [];
    // Two calls of one tool at once each give their own.
    const model = scripted(
      { calls: [call('probe', {}, 'call-1'), call('probe', {}, 'call-2')] },
      { calls: [call('probe', {}, 'call-3')] },
      { text: '{"answer":"done"}' },
    );
    const tool = new ToolCall('probe', probe('probe', given), undefined, undefined);
    await agent(model, { tools: [tool], telemetry }).run(ask('?'), {});

    expect(given).toEqual([toolCall('probe', 'call-1'), toolCall('probe', 'call-2'), toolCall('probe', 'call-3')]);
    expect(model.toolCalls).toEqual([undefined, undefined, undefined]);
    expect(telemetry.spans.map(({ name }) => name)).toEqual(['Agent(@shipping-assistant)']);
  });

  it("gives a connector's tool its name on the connector's system, and with a prefix, the model's as tessere.tool.name", async () => {
    const telemetry = new RecordingTelemetry();
    const parcels = new Tracker();
    const carrier = new Tracker();
    const model = scripted(
      { calls: [call('parcels_track', { code: 'NL1' }, 'call-1'), call('cancel', {}, 'call-2')] },
      { text: '{"answer":"done"}' },
    );
    const tools = [
      new ConnectorTools('parcels', parcels, ['track'], 'parcels_'),
      new ConnectorTools('carrier', carrier, ['cancel'], undefined),
    ];
    await agent(model, { tools, telemetry }).run(ask('?'), {});

    expect(parcels.given).toEqual([{ ...toolCall('track', 'call-1'), 'tessere.tool.name': 'parcels_track' }]);
    expect(carrier.given).toEqual([toolCall('cancel', 'call-2')]);
    expect(telemetry.spans.map(({ name }) => name)).toEqual(['Agent(@shipping-assistant)']);
  });

  it("puts a tool call's attributes on the span of an agent it runs as a tool, under its own, and gives what that runs none", async () => {
    const telemetry = new RecordingTelemetry();
    const given: unknown[] = [];
    const inner = scripted({ calls: [call('probe', {}, 'call-inner')] }, { text: 'Billed.' });
    const billing = agent(inner, {
      id: 'billing',
      params: undefined,
      result: undefined,
      prompt: resolver(() => 'Bill it'),
      tools: [new ToolCall('probe', probe('probe', given), undefined, undefined)],
      telemetry,
      source: at(12),
    });
    const outer = scripted({ calls: [call('billing', {}, 'call-outer')] }, { text: '{"answer":"done"}' });
    const tool = new ToolCall('billing', billing, undefined, undefined, at(6));
    await agent(outer, { tools: [tool], telemetry }).run(ask('?'), {});

    const [run] = telemetry.named('Agent(@shipping-assistant)');
    const [sub] = telemetry.named('Agent(@billing)');
    expect(sub?.parentSpanId).toBe(run?.spanId);
    // Its own gen_ai.operation.name wins.
    expect(sub?.attributes).toEqual({
      'tessere.component.type': 'Agent',
      'tessere.component.id': 'billing',
      'tessere.block.type': 'Agent',
      'tessere.block.id': 'billing',
      'code.file.path': 'index.tess',
      'code.line.number': 13,
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.agent.name': 'billing',
      'gen_ai.tool.name': 'billing',
      'gen_ai.tool.call.id': 'call-outer',
      'tessere.outcome': 'completed',
      'tessere.agent.turns': 2,
    });
    // Its model is called with nothing under the key, and its own tool gets
    // its own call's attributes.
    expect(inner.toolCalls).toEqual([{}, {}]);
    expect(given).toEqual([toolCall('probe', 'call-inner')]);
    expect(run?.attributes['gen_ai.tool.name']).toBeUndefined();
  });

  it('fails the span of a run whose parameters are refused, which holds nothing', async () => {
    const telemetry = new RecordingTelemetry();
    const model = scripted();
    const events = new Events();
    const error = await agent(model, { telemetry, events })
      .run({ other: 1 }, {})
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkflowParamsError);
    expect(telemetry.spans).toEqual([
      expect.objectContaining({
        name: 'Agent(@shipping-assistant)',
        failure: { type: 'WORKFLOW_INVALID_PARAMS', message: (error as Error).message },
        endTime: expect.any(Number),
      }),
    ]);
    expect(telemetry.spans[0]?.attributes['tessere.outcome']).toBe('failed');
    // The run never started.
    expect(model.requests).toEqual([]);
    expect(events.emitted).toEqual([]);
    expect(telemetry.values('tessere.agent.duration')).toEqual([]);

    // A rule that can't be evaluated fails it too.
    const broken = new RecordingTelemetry();
    const rule = {
      id: 'broken',
      condition: resolver(() => {
        throw new TypeError('not a function');
      }),
      error: {},
    };
    await expect(
      agent(scripted(), { telemetry: broken, params: { ...question, rules: [rule] } }).run(ask('?'), {}),
    ).rejects.toThrow();
    expect(
      broken.spans.map(({ name, failure, attributes }) => [name, failure?.type, attributes['tessere.outcome']]),
    ).toEqual([['Agent(@shipping-assistant)', expect.any(String), 'failed']]);
  });

  it('records the failed span of a tool whose bound parameters have no value, as its call block, and its run goes on', async () => {
    const telemetry = new RecordingTelemetry();
    const given: unknown[] = [];
    const unbound = resolver(() => ({ country: undefined }));
    const billing = agent(scripted(), { id: 'billing', params: undefined, result: undefined, telemetry });
    const tools = [
      new ToolCall('shipping-cost', probe('shipping-cost', given), undefined, unbound, at(5)),
      new ToolCall('billing', billing, undefined, unbound, at(6)),
    ];
    const model = scripted(
      { calls: [call('shipping-cost', { weight: 2 }), call('billing', {})] },
      { calls: [call('shipping-cost', { weight: 3 }, 'call-again')] },
      { text: '{"answer":"sorry"}' },
    );
    await agent(model, { tools, telemetry }).run(ask('?'), {});

    // Neither target ran, so neither started a span: the agent records
    // the call blocks', named as the targets' spans are.
    expect(given).toEqual([]);
    const [run] = telemetry.named('Agent(@shipping-assistant)');
    expect(run).toMatchObject({ failure: undefined, attributes: { 'tessere.outcome': 'completed' } });
    const message = "The params of the tool 'shipping-cost' give no value for 'country'";
    const [first, again] = telemetry.named('Workflow(@shipping-cost)');
    expect(first).toMatchObject({
      kind: 'internal',
      parentSpanId: run?.spanId,
      endTime: expect.any(Number),
      failure: { type: 'Error', message },
    });
    expect(first?.attributes).toEqual({
      'tessere.component.type': 'Agent',
      'tessere.component.id': 'shipping-assistant',
      'tessere.block.type': 'Workflow',
      'tessere.block.id': 'shipping-cost',
      'code.file.path': 'index.tess',
      'code.line.number': 6,
      ...toolCall('shipping-cost', 'call-shipping-cost'),
    });
    expect(again?.attributes['gen_ai.tool.call.id']).toBe('call-again');
    const [sub] = telemetry.named('Agent(@billing)');
    expect(sub).toMatchObject({ parentSpanId: run?.spanId, failure: { type: 'Error' } });
    expect(sub?.attributes).toMatchObject({ 'tessere.block.type': 'Agent', 'code.line.number': 7 });
    expect(telemetry.spans).toHaveLength(4);

    // While telemetry is off, it records nothing.
    const off = new RecordingTelemetry(false);
    const quiet = scripted({ calls: [call('shipping-cost', { weight: 2 })] }, { text: '{"answer":"sorry"}' });
    await agent(quiet, { tools: [tools[0] as AgentTool], telemetry: off }).run(ask('?'), {});
    expect(off.spans).toEqual([]);
  });

  it("records the failed span of a connector's tool whose connector refuses the call before it goes out", async () => {
    const telemetry = new RecordingTelemetry();
    const closed = Object.assign(new Tracker(), {
      getType: () => 'McpConnector',
      // It throws rather than giving a promise: no call went out.
      callTool: (): Promise<ProvidedToolResult> => {
        throw new Error('The connector is closed');
      },
    });
    // One that fails once its call is under way fails its own span.
    const failing = new Tracker(undefined, () => Promise.reject(new Error('The server went away')));
    const model = scripted(
      { calls: [call('parcels_track', { code: 'NL1' }, 'call-1'), call('cancel', {}, 'call-2')] },
      { text: '{"answer":"sorry"}' },
    );
    const tools = [
      new ConnectorTools('parcels', closed, ['track'], 'parcels_', at(7)),
      new ConnectorTools('carrier', failing, ['cancel'], undefined, at(8)),
    ];
    await agent(model, { tools, telemetry }).run(ask('?'), {});

    const [run] = telemetry.named('Agent(@shipping-assistant)');
    expect(run?.failure).toBeUndefined();
    expect(telemetry.spans.map(({ name }) => name).sort()).toEqual([
      'Agent(@shipping-assistant)',
      'McpConnector(@parcels)',
    ]);
    const [refused] = telemetry.named('McpConnector(@parcels)');
    expect(refused).toMatchObject({
      kind: 'internal',
      parentSpanId: run?.spanId,
      failure: { type: 'Error', message: 'The connector is closed' },
    });
    expect(refused?.attributes).toMatchObject({
      'tessere.block.type': 'McpConnector',
      'tessere.block.id': 'parcels',
      'code.line.number': 8,
      ...toolCall('track', 'call-1'),
      'tessere.tool.name': 'parcels_track',
    });
  });

  it('starts no span for a tool whose run fails, or that it does not have, and its run goes on', async () => {
    const telemetry = new RecordingTelemetry();
    const events = new Events();
    const given: unknown[] = [];
    const broken = probe('broken', given, () => Promise.reject(new TypeError('not a function')));
    const model = scripted({ calls: [call('broken', {}), call('nope', {})] }, { text: '{"answer":"sorry"}' });
    await agent(model, { tools: [new ToolCall('broken', broken, undefined, undefined)], telemetry, events }).run(
      ask('?'),
      {},
    );

    expect(telemetry.spans.map(({ name, failure }) => [name, failure])).toEqual([
      ['Agent(@shipping-assistant)', undefined],
    ]);
    expect(given).toEqual([toolCall('broken', 'call-broken')]);
    // A tool it doesn't have has only its tool.failed, which names it.
    const failed = events.named('tool.failed').map(({ data }) => (data as { tool: string }).tool);
    expect(failed.sort()).toEqual(['broken', 'nope']);
  });

  it('records no telemetry, and gives its tools nothing, while it is off', async () => {
    const telemetry = new RecordingTelemetry(false);
    const given: unknown[] = [];
    const model = new Played(
      scripted(
        { calls: [call('shipping-cost', { weight: 2, country: 'DE' }), call('probe', {})] },
        { text: '{"answer":"€9.50"}' },
      ),
      telemetry.handle('AnthropicModel', 'claude'),
      at(40),
    );
    const shipping = new Workflow('shipping-cost', store, new Events(), {
      params: { schema: shippingParams },
      result: { resolver: resolver(() => ({ cost: 9.5 })) },
      telemetry: telemetry.handle('Workflow', 'shipping-cost'),
    });
    const tools = [
      new ToolCall('shipping-cost', shipping, undefined, undefined),
      new ToolCall('probe', probe('probe', given), undefined, undefined),
    ];
    expect(await agent(model, { tools, telemetry, source: at(2) }).run(ask('What does it cost?'), {})).toEqual({
      answer: '€9.50',
    });
    // Neither the run, its model nor the tools it calls starts a span, and no duration is recorded.
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
    expect(given).toEqual([undefined]);
  });

  it("holds a prompt step's calls of its model in the step's span", async () => {
    const telemetry = new RecordingTelemetry();
    const model = new Played(scripted({ text: 'orders' }), telemetry.handle('AnthropicModel', 'claude'), at(40));
    const team = new PromptStep(
      'team',
      undefined,
      model,
      'Be brief',
      resolver(() => 'Which team?'),
      undefined,
      undefined,
      undefined,
      undefined,
      store,
      at(31),
    );
    const triage = new Workflow('triage', store, new Events(), {
      steps: [team],
      telemetry: telemetry.handle('Workflow', 'triage'),
    });
    await triage.run({}, {});

    const [step] = telemetry.named('PromptStep(team)');
    const [modelCall] = telemetry.named('AnthropicModel(@claude)');
    expect(modelCall).toMatchObject({ kind: 'client', parentSpanId: step?.spanId });
    expect(modelCall?.attributes).toMatchObject({
      'tessere.block.type': 'AnthropicModel',
      'tessere.block.id': 'claude',
      'code.line.number': 41,
      'gen_ai.operation.name': 'chat',
      'gen_ai.request.model': 'claude-test',
    });
  });

  it('fails the span of a run that fails, with its code', async () => {
    const telemetry = new RecordingTelemetry();
    const model = scripted({ text: 'no answer' }, { text: 'still none' }, { text: 'none' });
    await expect(agent(model, { telemetry, maxTurns: 1 }).run(ask('?'), {})).rejects.toBeInstanceOf(AgentError);
    const [run] = telemetry.spans;
    expect(run?.failure?.type).toMatch(/^AGENT_/);
    expect(run?.attributes['tessere.outcome']).toBe('failed');
    expect(telemetry.values('tessere.agent.duration')[0]?.attributes['error.type']).toBe(run?.failure?.type);
  });
});

describe('debug points (DBG-011)', () => {
  const at = (line: number) => ({ file: 'index.tess', importChain: [], line, column: 3 });

  it('reports the start of a run, each turn and reply, each tool and its end, and its end, in its frame', async () => {
    const recording = new RecordingDebugger();
    const shipping = new Workflow('shipping-cost', store, new Events(), {
      description: 'Calculates the cost of shipping a parcel, in euros',
      params: { schema: shippingParams },
      result: { resolver: resolver(() => ({ cost: 9.5, currency: 'EUR' })) },
      debug: recording.handle('Workflow', 'shipping-cost'),
      source: at(20),
    });
    const tool = new ToolCall('shipping-cost', shipping, undefined, undefined, at(5));
    const model = scripted(
      { calls: [call('shipping-cost', { weight: 2, country: 'DE' })] },
      { text: '{"answer":"€9.50"}' },
    );
    const assistant = agent(model, { tools: [tool], debug: recording, source: at(2) });
    expect(await assistant.run(ask('What does it cost?'), {})).toEqual({ answer: '€9.50' });

    // The tool's frame holds its workflow's run, on the run's thread.
    const [run, toolFrame, shippingRun] = recording.frames;
    expect(run).toMatchObject({ name: 'Agent(@shipping-assistant)', source: at(2), parent: undefined });
    expect(toolFrame).toMatchObject({ name: 'Workflow(@shipping-cost)', source: at(5), concurrent: false });
    expect(toolFrame?.parent).toBe(run);
    expect(toolFrame?.threadId).toBe(run?.threadId);
    expect(shippingRun).toMatchObject({ name: 'Workflow(@shipping-cost)', source: at(20) });
    expect(shippingRun?.parent).toBe(toolFrame);
    expect(recording.trace()).toEqual([
      'start Agent(@shipping-assistant)',
      'turn Agent(@shipping-assistant)',
      'reply Agent(@shipping-assistant)',
      'tool Workflow(@shipping-cost)',
      'start Workflow(@shipping-cost)',
      'end Workflow(@shipping-cost)',
      'end Workflow(@shipping-cost)',
      'turn Agent(@shipping-assistant)',
      'reply Agent(@shipping-assistant)',
      'end Agent(@shipping-assistant)',
    ]);

    // Breakpoints pause at its start and at its tools; the rest only stepping reaches.
    expect(recording.points.filter(({ source }) => source !== undefined).map(({ name }) => name)).toEqual([
      'start',
      'tool',
      'start',
    ]);
    expect(recording.named('start')[0]).toMatchObject({ source: at(2), values: { params: ask('What does it cost?') } });
    const [first, second] = recording.named('turn');
    expect(first?.values).toEqual({
      turn: 1,
      request: {
        instructions: 'You answer questions about shipping costs.',
        messages: [{ role: 'user', text: 'What does it cost?' }],
        tools: [
          {
            name: 'shipping-cost',
            description: 'Calculates the cost of shipping a parcel, in euros',
            inputSchema: shippingInput,
          },
        ],
      },
    });
    expect(second?.values).toMatchObject({
      turn: 2,
      request: {
        messages: [
          { role: 'user', text: 'What does it cost?' },
          { role: 'assistant', text: '', calls: [call('shipping-cost', { weight: 2, country: 'DE' })] },
          {
            role: 'tool',
            results: [{ id: 'call-shipping-cost', output: '{"cost":9.5,"currency":"EUR"}', isError: false }],
          },
        ],
      },
    });
    expect(recording.named('reply')[0]?.values).toEqual({
      turn: 1,
      reply: {
        text: '',
        calls: [call('shipping-cost', { weight: 2, country: 'DE' })],
        stop: 'tool_calls',
        usage: { input: 10, output: 0, cached: 0 },
      },
    });
    expect(recording.named('tool')[0]).toMatchObject({
      source: at(5),
      values: { tool: 'shipping-cost', args: { weight: 2, country: 'DE' }, params: { weight: 2, country: 'DE' } },
    });
    const [shippingEnd, toolEnd, runEnd] = recording.named('end');
    expect(shippingEnd?.frame).toBe(shippingRun);
    expect(toolEnd?.frame).toBe(toolFrame);
    expect(toolEnd?.values).toEqual({ result: { cost: 9.5, currency: 'EUR' } });
    expect(runEnd?.frame).toBe(run);
    expect(runEnd?.values).toEqual({ result: { answer: '€9.50' }, turns: 2 });
    expect(recording.timeouts).toEqual([120_000]);
  });

  it('masks what the schemas mark sensitive in its parameters, its tools and its result', async () => {
    const recording = new RecordingDebugger();
    const lookup = new Workflow('lookup', store, new Events(), {
      params: { schema: object({ code: { type: 'string' }, pin: { type: 'string', sensitive: true } }) },
      result: {
        schema: object({ status: { type: 'string' }, owner: { type: 'string', sensitive: true } }),
        resolver: resolver(() => ({ status: 'shipped', owner: 'Ada' })),
      },
    });
    const model = scripted(
      { calls: [call('lookup', { code: 'A1', pin: '1234' })] },
      { text: '{"answer":"Shipped","token":"t0k"}' },
    );
    const assistant = agent(model, {
      tools: [new ToolCall('lookup', lookup, undefined, undefined)],
      params: { schema: object({ question: { type: 'string' }, account: { type: 'string', sensitive: true } }) },
      result: { schema: object({ answer: { type: 'string' }, token: { type: 'string', sensitive: true } }) },
      debug: recording,
    });
    expect(await assistant.run({ question: 'Where?', account: 'NL01' }, {})).toEqual({
      answer: 'Shipped',
      token: 't0k',
    });

    expect(recording.named('start')[0]?.values).toEqual({ params: { question: 'Where?', account: SENSITIVE_MASK } });
    expect(recording.named('tool')[0]?.values).toEqual({
      tool: 'lookup',
      args: { code: 'A1', pin: SENSITIVE_MASK },
      params: { code: 'A1', pin: SENSITIVE_MASK },
    });
    const [toolEnd, runEnd] = recording.named('end');
    expect(toolEnd?.values).toEqual({ result: { status: 'shipped', owner: SENSITIVE_MASK } });
    expect(runEnd?.values).toEqual({ result: { answer: 'Shipped', token: SENSITIVE_MASK }, turns: 2 });
  });

  it("runs tools called at once each on a thread of its own, and a tool called alone on the run's", async () => {
    const tool = new ToolCall('shipping-cost', shippingCost(), undefined, undefined, at(5));
    const turns = () => [
      {
        calls: [
          call('shipping-cost', { weight: 2, country: 'DE' }, 'a'),
          call('shipping-cost', { weight: 1, country: 'NL' }, 'b'),
        ],
      },
      { calls: [call('shipping-cost', { weight: 3, country: 'FR' })] },
      { text: '{"answer":"done"}' },
    ];
    const recording = new RecordingDebugger();
    await agent(scripted(...turns()), { tools: [tool], debug: recording }).run(ask('?'), {});

    const [run, ...tools] = recording.frames;
    expect(tools.map(({ concurrent, threadName }) => ({ concurrent, threadName }))).toEqual([
      { concurrent: true, threadName: 'Agent(@shipping-assistant) › Workflow(@shipping-cost)' },
      { concurrent: true, threadName: 'Agent(@shipping-assistant) › Workflow(@shipping-cost)' },
      { concurrent: false, threadName: 'Agent(@shipping-assistant)' },
    ]);
    expect(new Set(tools.map(({ threadId }) => threadId)).size).toBe(3);
    expect(tools[2]?.threadId).toBe(run?.threadId);

    // With parallel tools off, they run one after another on the run's thread.
    const serial = new RecordingDebugger();
    await agent(scripted(...turns()), { tools: [tool], debug: serial, parallelTools: false }).run(ask('?'), {});
    expect(serial.frames.slice(1).map(({ concurrent, threadId }) => ({ concurrent, threadId }))).toEqual([
      { concurrent: false, threadId: 1 },
      { concurrent: false, threadId: 1 },
      { concurrent: false, threadId: 1 },
    ]);
  });

  it('holds its run while it is paused at a point, and gets its timeout from the debugger', async () => {
    const recording = new RecordingDebugger();
    recording.pauseAt((point) => point.name === 'tool');
    const tool = new ToolCall('shipping-cost', shippingCost(), undefined, undefined, at(5));
    const model = scripted(
      { calls: [call('shipping-cost', { weight: 2, country: 'DE' })] },
      { text: '{"answer":"€9.50"}' },
    );
    const running = agent(model, { tools: [tool], debug: recording, timeout: 5000 }).run(ask('?'), {});

    const paused = await recording.nextPause();
    expect(paused.values).toMatchObject({ tool: 'shipping-cost' });
    expect(model.requests).toHaveLength(1);
    recording.resume();
    expect(await running).toEqual({ answer: '€9.50' });
    // The debugger's timeout leaves out the time paused (DBG-016).
    expect(recording.timeouts).toEqual([5000]);
  });

  it("reports a tool's failure at its end, and a run's at its end, but nothing of a tool it doesn't have", async () => {
    const recording = new RecordingDebugger();
    const broken = new Workflow('broken', store, new Events(), {
      result: {
        resolver: resolver(() => {
          throw new TypeError('not a function');
        }),
      },
    });
    const model = scripted({ calls: [call('broken', {}), call('nope', {})] }, { text: 'no JSON' }, { text: 'none' });
    const assistant = agent(model, {
      tools: [new ToolCall('broken', broken, undefined, undefined, at(5))],
      debug: recording,
    });
    await expect(assistant.run(ask('?'), {})).rejects.toBeInstanceOf(WorkflowResultError);

    expect(recording.frames.map(({ name }) => name)).toEqual(['Agent(@shipping-assistant)', 'Workflow(@broken)']);
    expect(recording.named('tool').map(({ values }) => values.tool)).toEqual(['broken']);
    const [toolEnd, runEnd] = recording.named('end');
    expect(toolEnd?.values).toEqual({});
    expect(toolEnd?.error).toBeInstanceOf(Error);
    expect(runEnd?.values).toEqual({ turns: 3 });
    expect(runEnd?.error).toBeInstanceOf(WorkflowResultError);
  });

  it("reports a tool whose parameters can't be made, with the model's arguments", async () => {
    const recording = new RecordingDebugger();
    const tool = new ToolCall(
      'shipping-cost',
      shippingCost(),
      undefined,
      resolver(() => ({ country: undefined })),
      at(5),
    );
    const model = scripted({ calls: [call('shipping-cost', { weight: 2 })] }, { text: '{"answer":"sorry"}' });
    await agent(model, { tools: [tool], debug: recording }).run(ask('?'), {});

    expect(recording.named('tool')[0]?.values).toEqual({ tool: 'shipping-cost', args: { weight: 2 } });
    expect(recording.named('end')[0]?.error).toEqual(
      new Error("The params of the tool 'shipping-cost' give no value for 'country'"),
    );
  });

  it("reports the call of a connector's tool in the connector's frame, inside the tool's", async () => {
    const recording = new RecordingDebugger();
    const tracker = Object.assign(
      new Tracker(undefined, (name) =>
        Promise.resolve(
          name === 'track'
            ? { output: '{"at":"Utrecht"}', isError: false }
            : { output: 'This parcel has left', isError: true },
        ),
      ),
      { getType: () => 'McpConnector' },
    );
    const model = scripted(
      { calls: [call('parcels_track', { code: 'NL123' })] },
      { calls: [call('parcels_cancel', { code: 'NL123' })] },
      { text: '{"answer":"In Utrecht."}' },
    );
    const tools = new ConnectorTools('parcels', tracker, undefined, 'parcels_', at(7));
    await agent(model, { tools: [tools], debug: recording }).run(ask('Where is it?'), {});

    expect(recording.trace().slice(3, 7)).toEqual([
      'tool Connector(@parcels)',
      'call McpConnector(@parcels)',
      'response McpConnector(@parcels)',
      'end Connector(@parcels)',
    ]);
    const [toolFrame, callFrame] = recording.frames.slice(1);
    expect(toolFrame).toMatchObject({ name: 'Connector(@parcels)', source: at(7) });
    expect(callFrame).toMatchObject({ name: 'McpConnector(@parcels)', source: at(7) });
    expect(callFrame?.parent).toBe(toolFrame);
    expect(recording.named('tool')[0]).toMatchObject({
      source: at(7),
      values: { tool: 'parcels_track', args: { code: 'NL123' }, params: { code: 'NL123' } },
    });
    expect(recording.named('call')[0]?.values).toEqual({ request: { tool: 'track', args: { code: 'NL123' } } });
    expect(recording.named('response')[0]?.values).toEqual({
      response: { output: '{"at":"Utrecht"}', isError: false },
    });
    const [tracked, cancelled] = recording.named('end');
    expect(tracked?.values).toEqual({ result: '{"at":"Utrecht"}' });
    // What a tool says of a failure it reports is its failure.
    expect(cancelled).toMatchObject({ values: { result: 'This parcel has left' }, error: 'This parcel has left' });
  });

  it("reports a prompt step's calls of its model in the model's frame, at the step", async () => {
    const recording = new RecordingDebugger();
    const stepModel = Object.assign(scripted({ text: 'orders' }), { getType: () => 'AnthropicModel' });
    const team = new PromptStep(
      'team',
      undefined,
      stepModel,
      'Be brief',
      resolver(() => 'Which team?'),
      undefined,
      undefined,
      undefined,
      undefined,
      store,
      at(31),
    );
    const triage = new Workflow('triage', store, new Events(), {
      steps: [team],
      debug: recording.handle('Workflow', 'triage'),
      source: at(30),
    });
    await triage.run({}, {});

    expect(recording.trace()).toEqual([
      'start Workflow(@triage)',
      'step Workflow(@triage)',
      'call AnthropicModel(@model)',
      'reply AnthropicModel(@model)',
      'end Workflow(@triage)',
    ]);
    const [run, calls] = recording.frames;
    expect(calls).toMatchObject({ name: 'AnthropicModel(@model)', source: at(31) });
    expect(calls?.parent).toBe(run);
    expect(recording.named('call')[0]?.values).toEqual({
      request: { instructions: 'Be brief', messages: [{ role: 'user', text: 'Which team?' }], tools: [] },
    });
    expect(recording.named('reply')[0]?.values).toEqual({
      reply: { text: 'orders', calls: [], stop: 'end', usage: { input: 10, output: 0, cached: 0 } },
    });

    // A model that gives no type is a Model, and a call that fails is reported at its reply.
    const failing = new RecordingDebugger();
    const unscripted = new Workflow('triage', store, new Events(), {
      steps: [
        new PromptStep(
          'team',
          undefined,
          scripted(),
          undefined,
          resolver(() => 'Which team?'),
          undefined,
          undefined,
          undefined,
          undefined,
          store,
          at(31),
        ),
      ],
      debug: failing.handle('Workflow', 'triage'),
    });
    await expect(unscripted.run({}, {})).rejects.toThrow('The script has no more turns');
    expect(failing.frames[1]?.name).toBe('Model(@model)');
    expect(failing.named('reply')[0]).toMatchObject({
      values: {},
      error: new Error('The script has no more turns'),
    });
  });

  it('reports nothing while debugging is off', async () => {
    const recording = new RecordingDebugger(false);
    const tool = new ToolCall('shipping-cost', shippingCost(), undefined, undefined, at(5));
    const model = scripted(
      { calls: [call('shipping-cost', { weight: 2, country: 'DE' }), call('parcels_track', { code: 'NL1' })] },
      { text: '{"answer":"€9.50"}' },
    );
    const tools = new ConnectorTools('parcels', new Tracker(), undefined, 'parcels_', at(7));
    await agent(model, { tools: [tool, tools], debug: recording }).run(ask('?'), {});
    expect(recording.points).toEqual([]);
  });
});

describe('capture and Telemetry values (OBS-013 to OBS-016)', () => {
  const card: Schema = { type: 'string', sensitive: true };
  // An agent's parameters with a sensitive card, and an answer with a
  // sensitive token.
  const paying: AgentParams = { schema: object({ order: { type: 'string' }, card }) };
  const paid: AgentResult = { schema: object({ answer: { type: 'string' }, token: { ...card } }) };
  // A resolver that says what it reads, as the builder's do.
  const reading = (reads: string[], read: (context: Record<string, unknown>) => unknown): IResolver => ({
    resolve: (context) => Promise.resolve(read(context)),
    reads,
    readsComplete: true,
  });
  const json = (value: unknown) => JSON.parse(String(value)) as unknown;

  // A workflow tool whose Params and Result mark a card sensitive.
  function charging(telemetry: RecordingTelemetry): ToolCall {
    const charge = new Workflow('charge', store, new Events(), {
      params: { schema: object({ order: { type: 'string' }, card }) },
      result: {
        schema: object({ receipt: { type: 'string' }, card }),
        resolver: resolver(({ params }) => ({ receipt: 'r-1', card: (params as { card: string }).card })),
      },
      telemetry: telemetry.handle('Workflow', 'charge'),
    });
    return new ToolCall('charge', charge, undefined, undefined);
  }

  it("captures a run's params and result, masked by its Params and Result, under always", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['params', 'results'], when: 'always' });
    const model = scripted({ text: '{"answer":"Paid","token":"t-9"}' });
    await agent(model, { telemetry, params: paying, result: paid, prompt: resolver(() => 'Pay') }).run(
      { order: 'o-1', card: '4111' },
      {},
    );

    const [run] = telemetry.named('Agent(@shipping-assistant)');
    expect(json(run?.attributes['tessere.params'])).toEqual({ order: 'o-1', card: SENSITIVE_MASK });
    expect(json(run?.attributes['tessere.result'])).toEqual({ answer: 'Paid', token: SENSITIVE_MASK });
  });

  it('captures refused params whole where Params mark a part sensitive, and builds nothing for a run that completed under failed', async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['params', 'results'] });
    const pay = agent(scripted({ text: '{"answer":"Paid","token":"t-9"}' }), {
      telemetry,
      params: paying,
      result: paid,
    });
    await expect(pay.run({ order: 'o-1', card: { number: '4111' } }, {})).rejects.toBeInstanceOf(WorkflowParamsError);
    const [refused] = telemetry.spans;
    expect(json(refused?.attributes['tessere.params'])).toEqual({ order: 'o-1', card: SENSITIVE_MASK });

    await pay.run({ order: 'o-1', card: '4111' }, {});
    // Only the refused run's span built what it captures.
    expect(telemetry.spans[1]?.captured).toEqual([]);
    expect(telemetry.capturesBuilt).toBe(1);
  });

  it('captures an answer its Result refused, masked as it would be', async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['results'] });
    const model = scripted({ text: '{"token":"t-9"}' }, { text: '{"token":"t-9"}' });
    await expect(
      agent(model, { telemetry, params: paying, result: paid }).run({ order: 'o-1', card: '4111' }, {}),
    ).rejects.toBeInstanceOf(WorkflowResultError);
    expect(json(telemetry.spans[0]?.attributes['tessere.result'])).toEqual({ token: SENSITIVE_MASK });
  });

  it('keeps nothing, nor builds anything, while no kind is captured or telemetry is off', async () => {
    for (const telemetry of [
      new RecordingTelemetry(true, { capture: [], when: 'always' }),
      new RecordingTelemetry(false, { capture: 'all', when: 'always' }),
    ]) {
      const model = new Played(scripted({ text: '{"answer":"Paid","token":"t-9"}' }), telemetry.handle('M', 'm'));
      await agent(model, { telemetry, params: paying, result: paid }).run({ order: 'o-1', card: '4111' }, {});
      expect([telemetry.captureCalls, telemetry.capturesBuilt]).toEqual([0, 0]);
    }
  });

  it('records its Telemetry values once a run is done, reading params and result, masked where they read what is sensitive', async () => {
    const telemetry = new RecordingTelemetry();
    const traced = {
      order: reading(['params.order'], ({ params }) => (params as { order: string }).order),
      card: reading(['params.card'], ({ params }) => (params as { card: string }).card),
      answer: reading(['result.answer'], ({ result }) => (result as { answer: string }).answer),
      token: reading(['result.token'], ({ result }) => (result as { token: string }).token),
    };
    const model = scripted({ text: '{"answer":"Paid","token":"t-9"}' });
    await agent(model, { telemetry, params: paying, result: paid, traced }).run({ order: 'o-1', card: '4111' }, {});

    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.telemetry.order': 'o-1',
      'tessere.telemetry.card': SENSITIVE_MASK,
      'tessere.telemetry.answer': 'Paid',
      'tessere.telemetry.token': SENSITIVE_MASK,
    });
  });

  it('masks a Telemetry value that reads a text answer when a tool returns what is sensitive, which the model may repeat', async () => {
    const telemetry = new RecordingTelemetry();
    const traced = { said: reading(['result'], ({ result }) => result) };
    const model = scripted({ calls: [call('charge', { order: 'o-1', card: '4111' })] }, { text: 'Charged 4111' });
    const run = agent(model, { telemetry, params: undefined, result: undefined, tools: [charging(telemetry)], traced });
    expect(run.getSignature().holdsSensitive).toBe(true);
    await run.run({}, {});
    expect(telemetry.named('Agent(@shipping-assistant)')[0]?.attributes['tessere.telemetry.said']).toBe(SENSITIVE_MASK);

    // Without anything sensitive, the answer is recorded.
    const plain = new RecordingTelemetry();
    const open = agent(scripted({ text: 'Hello' }), { telemetry: plain, params: undefined, result: undefined, traced });
    expect(open.getSignature().holdsSensitive).toBe(false);
    await open.run({}, {});
    expect(plain.spans[0]?.attributes['tessere.telemetry.said']).toBe('Hello');
  });

  it('evaluates no Telemetry value for refused params, nor while telemetry is off, and warns once of one that fails', async () => {
    const events = new Events();
    const telemetry = new RecordingTelemetry();
    const traced = { token: reading(['result.token'], ({ result }) => (result as { token: string }).token) };
    const pay = agent(scripted({ text: 'no' }, { text: 'no' }, { text: 'no' }, { text: 'no' }), {
      telemetry,
      events,
      params: paying,
      result: paid,
      traced,
    });
    await expect(pay.run({ card: 1 }, {})).rejects.toBeInstanceOf(WorkflowParamsError);
    expect(events.named('telemetry.failed')).toEqual([]);
    // The run fails, without an answer, so result is undefined, twice: told once.
    await expect(pay.run({ order: 'o-1', card: '4111' }, {})).rejects.toBeInstanceOf(WorkflowResultError);
    await expect(pay.run({ order: 'o-1', card: '4111' }, {})).rejects.toBeInstanceOf(WorkflowResultError);
    expect(events.named('telemetry.failed').map(({ data }) => data)).toEqual([
      expect.objectContaining({ block: 'Agent(@shipping-assistant)', name: 'token' }),
    ]);
    expect(telemetry.values('tessere.telemetry.failures')).toHaveLength(2);

    let evaluated = 0;
    const off = new RecordingTelemetry(false);
    const counted = { n: reading(['params.order'], () => (evaluated += 1)) };
    await agent(scripted({ text: '{"answer":"Paid","token":"t-9"}' }), {
      telemetry: off,
      params: paying,
      result: paid,
      traced: counted,
    }).run({ order: 'o-1', card: '4111' }, {});
    expect(evaluated).toBe(0);
  });

  it("says whether it holds anything sensitive in its signature, by its schemas and its tools', also through a cycle", () => {
    const telemetry = new RecordingTelemetry();
    expect(agent(scripted(), { params: paying, result: undefined }).getSignature().holdsSensitive).toBe(true);
    expect(agent(scripted(), { params: question, result: answer }).getSignature().holdsSensitive).toBe(false);
    expect(agent(scripted(), { tools: [charging(telemetry)] }).getSignature().holdsSensitive).toBe(true);
    // A tool that calls back into the agent counts as holding something
    // while it is worked out.
    const holder: { outer?: Agent } = {};
    const back: IWorkflow = {
      getId: () => 'back',
      getDescription: () => undefined,
      getSignature: () => ({ id: 'back', holdsSensitive: holder.outer?.getSignature().holdsSensitive }),
      run: () => Promise.resolve(null),
    };
    const outer = agent(scripted(), { tools: [new ToolCall('back', back, undefined, undefined)] });
    holder.outer = outer;
    expect(outer.getSignature().holdsSensitive).toBe(true);
    expect(outer.getSignature()).toBe(outer.getSignature());
  });

  it("captures a model call's instructions, messages and reply as the GenAI conventions shape them, with prompts", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['prompts'], when: 'always' });
    const model = new Played(
      scripted(
        { text: 'Let me charge it.', calls: [call('charge', { order: 'o-1', card: '4111' })] },
        { text: '{"answer":"Paid","token":"t-9"}' },
      ),
      telemetry.handle('AnthropicModel', 'claude'),
    );
    // Without a prompt, the parameters as JSON, which Params mask.
    await agent(model, {
      telemetry,
      params: paying,
      result: paid,
      prompt: undefined,
      tools: [charging(telemetry)],
    }).run({ order: 'o-1', card: '4111' }, {});

    const [first, second] = telemetry.named('AnthropicModel(@claude)');
    expect(json(first?.attributes['gen_ai.system_instructions'])).toEqual([
      { type: 'text', content: 'You answer questions about shipping costs.' },
    ]);
    const asked = { role: 'user', parts: [{ type: 'text', content: '{"order":"o-1","card":"‹sensitive›"}' }] };
    expect(json(first?.attributes['gen_ai.input.messages'])).toEqual([asked]);
    const calling = {
      role: 'assistant',
      parts: [
        { type: 'text', content: 'Let me charge it.' },
        { type: 'tool_call', id: 'call-charge', name: 'charge', arguments: { order: 'o-1', card: SENSITIVE_MASK } },
      ],
    };
    expect(json(first?.attributes['gen_ai.output.messages'])).toEqual([{ ...calling, finish_reason: 'tool_call' }]);
    // The tool's result, as the model was given it, masked by its Result.
    expect(json(second?.attributes['gen_ai.input.messages'])).toEqual([
      asked,
      calling,
      {
        role: 'tool',
        parts: [{ type: 'tool_call_response', id: 'call-charge', response: { receipt: 'r-1', card: SENSITIVE_MASK } }],
      },
    ]);
    // The answer, masked by the agent's Result.
    expect(json(second?.attributes['gen_ai.output.messages'])).toEqual([
      {
        role: 'assistant',
        parts: [{ type: 'text', content: JSON.stringify({ answer: 'Paid', token: SENSITIVE_MASK }) }],
        finish_reason: 'stop',
      },
    ]);
    // The tool's span, the workflow's run, has the call's arguments and its
    // result, masked by its Params and Result.
    const [charge] = telemetry.named('Workflow(@charge)');
    expect(json(charge?.attributes['gen_ai.tool.call.arguments'])).toEqual({ order: 'o-1', card: SENSITIVE_MASK });
    expect(json(charge?.attributes['gen_ai.tool.call.result'])).toEqual({ receipt: 'r-1', card: SENSITIVE_MASK });
  });

  it('cuts what a model call captures by its structure', async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['prompts'], when: 'always' });
    const model = new Played(scripted({ text: 'x'.repeat(5000) }), telemetry.handle('AnthropicModel', 'claude'));
    await agent(model, { telemetry, result: undefined, prompt: resolver(() => 'y'.repeat(5000)) }).run(ask('?'), {});
    const [span] = telemetry.named('AnthropicModel(@claude)');
    for (const name of ['gen_ai.input.messages', 'gen_ai.output.messages']) {
      const text = String(span?.attributes[name]);
      expect(text.length).toBeLessThanOrEqual(4096);
      expect(text).toContain('…');
      expect(() => json(text)).not.toThrow();
    }
  });

  it('captures what a model call was sent under failed only when the call failed, without a reply', async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['prompts'] });
    const failing: IModel = {
      getId: () => 'model',
      generate: () => Promise.reject(new Error('The stream broke')),
    };
    const model = new Played(failing, telemetry.handle('AnthropicModel', 'claude'));
    await expect(agent(model, { telemetry, result: undefined }).run(ask('Hi'), {})).rejects.toThrow();
    const [span] = telemetry.named('AnthropicModel(@claude)');
    expect(span?.captured.map(({ values }) => Object.keys(values))).toEqual([
      ['gen_ai.system_instructions', 'gen_ai.input.messages', 'gen_ai.output.messages'],
    ]);
    expect(span?.attributes['gen_ai.output.messages']).toBeUndefined();
    expect(json(span?.attributes['gen_ai.input.messages'])).toEqual([
      { role: 'user', parts: [{ type: 'text', content: 'Hi' }] },
    ]);

    // One that succeeds builds nothing.
    const quiet = new RecordingTelemetry(true, { capture: ['prompts'] });
    const answering = new Played(scripted({ text: 'Hello' }), quiet.handle('AnthropicModel', 'claude'));
    await agent(answering, { telemetry: quiet, result: undefined }).run(ask('Hi'), {});
    expect([quiet.captureCalls, quiet.capturesBuilt]).toEqual([1, 0]);
  });

  it("captures an agent's arguments and answer on its span when another agent runs it as a tool", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['prompts'], when: 'always' });
    const inner = agent(scripted({ text: '{"answer":"Paid","token":"t-9"}' }), {
      id: 'billing',
      telemetry,
      params: paying,
      result: paid,
    });
    const model = scripted({ calls: [call('billing', { order: 'o-1', card: '4111' })] }, { text: 'Done' });
    await agent(model, {
      telemetry,
      result: undefined,
      tools: [new ToolCall('billing', inner, undefined, undefined)],
    }).run(ask('?'), {});
    const [billing] = telemetry.named('Agent(@billing)');
    expect(json(billing?.attributes['gen_ai.tool.call.arguments'])).toEqual({ order: 'o-1', card: SENSITIVE_MASK });
    expect(json(billing?.attributes['gen_ai.tool.call.result'])).toEqual({ answer: 'Paid', token: SENSITIVE_MASK });
    // The outer agent, run by nobody, isn't a tool call.
    expect(telemetry.named('Agent(@shipping-assistant)')[0]?.attributes['gen_ai.tool.call.arguments']).toBeUndefined();
  });

  it("captures the model's arguments on the span of a tool call it refuses, masked by the tool's Params", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['prompts'] });
    const tool = new ToolCall(
      'charge',
      charging(telemetry).getTarget(),
      undefined,
      resolver(() => ({ order: undefined })),
    );
    const model = scripted({ calls: [call('charge', { card: '4111' })] }, { text: 'Failed' });
    await agent(model, { telemetry, result: undefined, tools: [tool] }).run(ask('?'), {});
    const [refused] = telemetry.named('Workflow(@charge)');
    expect(refused?.failure).toBeDefined();
    expect(json(refused?.attributes['gen_ai.tool.call.arguments'])).toEqual({ card: SENSITIVE_MASK });
  });
});
