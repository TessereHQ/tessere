import { DomainError, NOOP_DEBUGGER, SENSITIVE_MASK, WorkflowParamsError } from '@tessere/core';
import type {
  Config,
  ConnectorRequest,
  ConnectorResponse,
  IConnector,
  IDebugger,
  IExecutionContext,
  IResolver,
  IToolProvider,
  IWorkflow,
  ProvidedTool,
  ProvidedToolResult,
  SourceLocation,
  WorkflowRequest,
  WorkflowResult,
  WorkflowSignature,
} from '@tessere/core';
import type { IModel, ModelReply, ModelRequest, ToolCallPart } from '@tessere/agent';
import { ValuesChecker } from '@tessere/manifest';
import type { ManifestSchema, ManifestType } from '@tessere/manifest';
import { checkValue, redact } from '@tessere/schema';
import type { TestFailure } from './Report';
import { differences, errorValue, isPlainObject, plainData, show } from './Values';

/**
 * A definition of the script that a test replaces, by its id: it answers as
 * the test says, and tells, once the test has run, what went wrong.
 */
export interface IMock {
  /**
   * What went wrong with the mock in the test: the calls that nothing
   * answered, and the calls that weren't made as many times as they must be.
   */
  verify(): TestFailure[];
  /**
   * Gives the mock the type of the definition it replaces, such as the
   * response a connector type declares, which it checks what it gives
   * against. The runner calls it once the mock is built.
   */
  replaces?(type: ManifestType): void;
}

/** Whether a value, such as one a test's build gives, is a mock. */
export function isMock(value: unknown): value is IMock {
  return typeof value === 'object' && value !== null && typeof (value as Partial<IMock>).verify === 'function';
}

/** A call reached a mock that nothing in the test answers. It fails the test. */
export class MockError extends DomainError {
  readonly code = 'TEST_UNANSWERED';

  constructor(message: string) {
    super(message);
    this.name = 'MockError';
  }
}

/**
 * The error a mock's call gives instead of an answer, as the test writes it:
 * its message, and its other fields, such as a `code`, as its own.
 */
export class MockedError extends DomainError {
  constructor(fields: Readonly<Record<string, unknown>>) {
    super(typeof fields.message === 'string' ? fields.message : 'A mocked error');
    this.name = 'MockedError';
    for (const [key, value] of Object.entries(fields)) {
      if (key !== 'message') {
        Object.defineProperty(this, key, { value, enumerable: true });
      }
    }
  }
}

/**
 * Reports the point of a mock's answer (`answer`), in debug mode: at the call
 * or the reply that answered, exposing what the mock was given and its
 * `answer`, or the `error` a call gives, as the test writes it, where a
 * breakpoint pauses; or, for a mock that couldn't answer, at the mock, as a
 * failure, which pauses for Failures.
 */
async function reportAnswer(
  debug: IDebugger,
  source: SourceLocation | undefined,
  given: Readonly<Record<string, unknown>>,
  outcome: { answer: unknown } | { error: unknown },
): Promise<void> {
  if (!debug.enabled) {
    return;
  }
  if ('answer' in outcome) {
    await debug.point({ name: 'answer', source, values: { ...given, answer: outcome.answer } });
  } else if (outcome.error instanceof MockedError) {
    await debug.point({ name: 'answer', source, values: { ...given, error: errorValue(outcome.error) } });
  } else {
    await debug.point({ name: 'answer', source, values: given, error: outcome.error });
  }
}

// A count, as a report says it.
function times(count: number): string {
  return count === 1 ? '1 time' : `${count} times`;
}

// A call of a mock, as a report names it: by its id, or by its place among
// the mock's calls.
function callLabel(id: string | undefined, index: number): string {
  return id === undefined ? `call ${index + 1}` : `call '${id}'`;
}

// What a call of a mock shares, whatever it replaces: whether it is used up,
// and how many times it was made.
class Counted {
  protected made = 0;

  constructor(
    protected readonly id: string | undefined,
    private readonly times: number | undefined,
    protected readonly source: SourceLocation | undefined,
  ) {}

  getId(): string | undefined {
    return this.id;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  usedUp(): boolean {
    return this.times !== undefined && this.made >= this.times;
  }

  /** The failure of a call that must be made a number of times and wasn't, or none. */
  verify(owner: string, index: number): TestFailure[] {
    if (this.times === undefined || this.made === this.times) {
      return [];
    }
    return [
      {
        message: `The ${callLabel(this.id, index)} of the mock of @${owner} must be made ${times(this.times)}, but was made ${times(this.made)}`,
        source: this.source,
      },
    ];
  }
}

/**
 * A call that a connector's mock answers: the script type
 * `TestSuite/Mocks/Connector/Call`.
 */
export class ConnectorCall extends Counted {
  /**
   * @param request An example of the requests it answers. Undefined for any.
   * @param condition Whether it answers a request, from `config` and `request`.
   * @param response What it gives, from `config` and `request`.
   * @param error What it fails with instead.
   */
  constructor(
    id: string | undefined,
    times: number | undefined,
    private readonly request: unknown,
    private readonly condition: IResolver | undefined,
    private readonly response: IResolver | undefined,
    private readonly error: Readonly<Record<string, unknown>> | undefined,
    source?: SourceLocation,
  ) {
    super(id, times, source);
  }

  /** Why it doesn't answer a request, or undefined if it does. */
  async mismatch(request: ConnectorRequest, config: Config): Promise<string | undefined> {
    if (this.usedUp()) {
      return 'it is used up';
    }
    if (this.request !== undefined) {
      const [first] = differences(this.request, request, 'request');
      if (first !== undefined) {
        return `${first.path}: ${first.message}`;
      }
    }
    if (this.condition !== undefined && (await this.condition.resolve({ config, request })) !== true) {
      return 'its condition gave false';
    }
    return undefined;
  }

  /** Answers a request it matches: gives its response, or fails with its error. */
  async answer(request: ConnectorRequest, config: Config): Promise<ConnectorResponse> {
    this.made += 1;
    if (this.error !== undefined) {
      throw new MockedError(this.error);
    }
    return this.response?.resolve({ config, request });
  }
}

/**
 * A connector's mock: the script type `TestSuite/Mocks/Connector`. It answers
 * each call with the first of its calls that matches it, and fails a call
 * that none does, so that no test reaches the system. A connector that no
 * mock names is replaced by one without calls, which refuses every call. It
 * offers the tools the test gives, for an agent that offers a connector's
 * tools.
 */
export class ConnectorMock implements IConnector, IToolProvider, IMock {
  private readonly unanswered: TestFailure[] = [];
  private response: ManifestType | undefined;
  private readonly checker = new ValuesChecker();

  /**
   * @param tools The tools its system offers, if it offers any.
   * @param context The execution context, whose `config` its calls' expressions read.
   * @param debug Reports its points in debug mode: when it is asked, at the
   *   mock, and when it answers, at the call that answers.
   */
  constructor(
    private readonly id: string,
    private readonly tools: readonly { name: string; description?: string; input?: Record<string, unknown> }[] = [],
    private readonly calls: readonly ConnectorCall[] = [],
    private readonly context?: IExecutionContext,
    private readonly source?: SourceLocation,
    private readonly debug: IDebugger = NOOP_DEBUGGER,
  ) {}

  getId(): string {
    return this.id;
  }

  getDescription(): string {
    return `A mock of @${this.id}`;
  }

  getType(): string {
    return 'TestSuite/Mocks/Connector';
  }

  getConfig(): Config {
    return {};
  }

  replaces(type: ManifestType): void {
    this.response = type.response === undefined ? undefined : responseType(type.response);
  }

  async do(request: ConnectorRequest): Promise<ConnectorResponse> {
    const { debug } = this;
    if (debug.enabled) {
      await debug.point({ name: 'mock', source: this.source, values: { request } });
    }
    const config = (this.context?.values().config ?? {}) as Config;
    const reasons: string[] = [];
    for (const [index, call] of this.calls.entries()) {
      const mismatch = await call.mismatch(request, config);
      if (mismatch === undefined) {
        let response: ConnectorResponse;
        try {
          response = this.checked(await call.answer(request, config), index, call.getId());
        } catch (error) {
          await reportAnswer(debug, call.getSource(), { request }, { error });
          throw error;
        }
        await reportAnswer(debug, call.getSource(), { request }, { answer: response });
        return response;
      }
      reasons.push(`its ${callLabel(call.getId(), index)}: ${mismatch}`);
    }
    const message =
      this.calls.length === 0
        ? `No mock answers the call of @${this.id}, with the request ${show(request)}: mock it with Connector(@${this.id})`
        : `No call of the mock of @${this.id} answers the request ${show(request)}:\n${reasons.map((reason) => `- ${reason}`).join('\n')}`;
    this.unanswered.push({ message, source: this.source });
    const error = new MockError(message);
    await reportAnswer(debug, this.source, { request }, { error });
    throw error;
  }

  listTools(): Promise<readonly ProvidedTool[]> {
    return Promise.resolve(
      this.tools.map((tool) => ({
        name: tool.name,
        ...(tool.description === undefined ? {} : { description: tool.description }),
        inputSchema: tool.input ?? { type: 'object' },
      })),
    );
  }

  // A tool's call is a call of the connector with the request { tool,
  // arguments }, as an McpConnector takes it, and its response is read as an
  // McpConnector's.
  async callTool(name: string, args: Readonly<Record<string, unknown>>): Promise<ProvidedToolResult> {
    const response = (await this.do({ tool: name, arguments: args })) as
      | {
          text?: unknown;
          structuredContent?: unknown;
          isError?: unknown;
        }
      | null
      | undefined;
    const structured = response?.structuredContent;
    const output =
      structured === undefined
        ? typeof response?.text === 'string'
          ? response.text
          : JSON.stringify(response ?? null)
        : JSON.stringify(structured);
    return { output, isError: response?.isError === true, ...(structured === undefined ? {} : { structured }) };
  }

  verify(): TestFailure[] {
    return [...this.unanswered, ...this.calls.flatMap((call, index) => call.verify(this.id, index))];
  }

  // A response, checked against the response its connector's type declares,
  // with the schema's defaults applied, as the DSL applies them to one the
  // test file writes.
  private checked(response: ConnectorResponse, index: number, id: string | undefined): ConnectorResponse {
    if (this.response === undefined) {
      return response;
    }
    try {
      return this.checker.check(this.response, withDefaults(this.response.schema, response));
    } catch (error) {
      const message = `The response of the ${callLabel(id, index)} of the mock of @${this.id} is not one its connector gives: ${error instanceof Error ? error.message : String(error)}`;
      this.unanswered.push({ message, source: this.source });
      throw new MockError(message);
    }
  }
}

// A schema as a type, so that the values checker checks a value against it.
function responseType(schema: ManifestSchema): ManifestType {
  return { kind: 'response', id: 'none', schema };
}

// An object with the defaults of its schema's properties for the keys it
// leaves out.
function withDefaults(schema: ManifestSchema, value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) {
    return { value };
  }
  const copy: Record<string, unknown> = { ...value };
  for (const [name, property] of Object.entries(schema.properties ?? {})) {
    if (copy[name] === undefined && property.default !== undefined) {
      copy[name] = structuredClone(property.default);
    }
  }
  return copy;
}

/**
 * A call that a workflow's or an agent's mock answers: the script types
 * `TestSuite/Mocks/Workflow/Call` and `TestSuite/Mocks/Agent/Call`.
 */
export class WorkflowMockCall extends Counted {
  /**
   * @param params An example of the params it answers. Undefined for any.
   * @param result What it gives, from `config` and `params`.
   */
  constructor(
    id: string | undefined,
    times: number | undefined,
    private readonly params: unknown,
    private readonly condition: IResolver | undefined,
    private readonly result: IResolver | undefined,
    private readonly error: Readonly<Record<string, unknown>> | undefined,
    source?: SourceLocation,
  ) {
    super(id, times, source);
  }

  async mismatch(params: WorkflowRequest | undefined, config: Config): Promise<string | undefined> {
    if (this.usedUp()) {
      return 'it is used up';
    }
    if (this.params !== undefined) {
      const [first] = differences(this.params, params, 'params');
      if (first !== undefined) {
        return `${first.path}: ${first.message}`;
      }
    }
    if (this.condition !== undefined && (await this.condition.resolve({ config, params })) !== true) {
      return 'its condition gave false';
    }
    return undefined;
  }

  async answer(params: WorkflowRequest | undefined, config: Config): Promise<WorkflowResult> {
    this.made += 1;
    if (this.error !== undefined) {
      throw new MockedError(this.error);
    }
    return this.result?.resolve({ config, params });
  }
}

/**
 * A workflow's or an agent's mock: the script types `TestSuite/Mocks/Workflow`
 * and `TestSuite/Mocks/Agent`. It replaces the definition everywhere it is
 * called, with its id, description and `Params`, so that an agent describes
 * it to its model as before. It checks the params it is given against the
 * `Params` schema, rejecting those the definition would, and the results it
 * gives against the `Result`.
 */
export class WorkflowMock implements IWorkflow, IMock {
  private readonly unanswered: TestFailure[] = [];

  /**
   * @param target The workflow or agent it replaces.
   * @param debug Reports its points in debug mode: when it is asked, at the
   *   mock, and when it answers, at the call that answers, with what the
   *   schemas of the definition it replaces mark `sensitive` masked (WF-024).
   */
  constructor(
    private readonly id: string,
    private readonly target: IWorkflow,
    private readonly calls: readonly WorkflowMockCall[] = [],
    private readonly context?: IExecutionContext,
    private readonly source?: SourceLocation,
    private readonly debug: IDebugger = NOOP_DEBUGGER,
  ) {}

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.target.getDescription();
  }

  getSignature(): WorkflowSignature {
    return this.target.getSignature();
  }

  async run(request: WorkflowRequest | undefined, config: Config): Promise<WorkflowResult> {
    const { params: schema, result: resultSchema, formats } = this.getSignature();
    const { debug } = this;
    const shown = (params: unknown) => ({ params: redact(schema, params, { mask: SENSITIVE_MASK }) });
    if (debug.enabled) {
      await debug.point({ name: 'mock', source: this.source, values: shown(request) });
    }
    let params = request;
    if (schema !== undefined) {
      const checked = checkValue(schema, request ?? {}, { formats, what: 'The parameters' });
      if (!checked.ok) {
        const error = new WorkflowParamsError(this.id, checked.problems);
        await reportAnswer(debug, this.source, shown(request), { error });
        throw error;
      }
      params = checked.value as WorkflowRequest;
    }
    const values = (this.context?.values().config ?? config) as Config;
    const reasons: string[] = [];
    for (const [index, call] of this.calls.entries()) {
      const mismatch = await call.mismatch(params, values);
      if (mismatch !== undefined) {
        reasons.push(`its ${callLabel(call.getId(), index)}: ${mismatch}`);
        continue;
      }
      let result: WorkflowResult;
      try {
        result = await this.answered(call, index, params, values);
      } catch (error) {
        await reportAnswer(debug, call.getSource(), shown(params), { error });
        throw error;
      }
      await reportAnswer(debug, call.getSource(), shown(params), {
        answer: redact(resultSchema, result, { mask: SENSITIVE_MASK }),
      });
      return result;
    }
    const message =
      this.calls.length === 0
        ? `The mock of @${this.id} answers no call, but was called with ${show(params)}`
        : `No call of the mock of @${this.id} answers the params ${show(params)}:\n${reasons.map((reason) => `- ${reason}`).join('\n')}`;
    this.unanswered.push({ message, source: this.source });
    const error = new MockError(message);
    await reportAnswer(debug, this.source, shown(params), { error });
    throw error;
  }

  // The result of a call that answers, checked against the Result of the
  // definition the mock replaces.
  private async answered(
    call: WorkflowMockCall,
    index: number,
    params: WorkflowRequest | undefined,
    config: Config,
  ): Promise<WorkflowResult> {
    const { result: resultSchema, formats } = this.getSignature();
    const result = await call.answer(params, config);
    if (resultSchema === undefined) {
      return result;
    }
    const checked = checkValue(resultSchema, result, { formats, what: 'The result' });
    if (!checked.ok) {
      const message = `The result of the ${callLabel(call.getId(), index)} of the mock of @${this.id} doesn't match its Result: ${checked.problems.map(({ message: problem }) => problem).join('; ')}`;
      this.unanswered.push({ message, source: this.source });
      throw new MockError(message);
    }
    return checked.value;
  }

  verify(): TestFailure[] {
    return [...this.unanswered, ...this.calls.flatMap((call, index) => call.verify(this.id, index))];
  }
}

/** One reply of a model's mock: the script type `TestSuite/Mocks/Model/Reply`. */
export class ModelMockReply {
  /**
   * @param condition Whether what the model is asked, `request`, is what the
   *   test expects.
   * @param answer An answer of the shape of the asker's `Result`, given as
   *   JSON text, as structured output.
   * @param calls The tools the model asks for, by their names.
   */
  constructor(
    private readonly id: string | undefined,
    private readonly condition: IResolver | undefined,
    private readonly text: string | undefined,
    private readonly answer: unknown,
    private readonly calls: readonly { tool: string; input?: Record<string, unknown> }[] = [],
    private readonly stop: 'max_tokens' | 'refusal' | undefined,
    private readonly usage: { input?: number; output?: number } | undefined,
    private readonly source?: SourceLocation,
  ) {}

  getId(): string | undefined {
    return this.id;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  /**
   * Whether the reply answers a request, by its condition, which reads a copy
   * of it as data: an expression's values are read-only, and the request's
   * messages are the asker's own.
   */
  async holds(request: ModelRequest, config: Config): Promise<boolean> {
    if (this.condition === undefined) {
      return true;
    }
    return (await this.condition.resolve({ config, request: asked(request) })) === true;
  }

  /** The reply, as a model gives it, its calls with ids made of the model's id, the turn and their place. */
  reply(model: string, turn: number): ModelReply {
    const text = this.answer === undefined ? (this.text ?? '') : JSON.stringify(this.answer);
    const calls: ToolCallPart[] = this.calls.map((call, index) => ({
      id: `${model}-${turn}-${index + 1}`,
      name: call.tool,
      input: call.input ?? {},
    }));
    return {
      message: { role: 'assistant', text, calls },
      stop: calls.length > 0 ? 'tool_calls' : (this.stop ?? 'end'),
      usage: { input: this.usage?.input ?? 0, output: this.usage?.output ?? 0, cached: 0 },
    };
  }
}

/**
 * A model's mock: the script type `TestSuite/Mocks/Model`. It replies with
 * its replies in order, one each time it is asked, so that a test can say
 * what an agent's model asks for and answers. A request after its last reply
 * fails, and so does a test that leaves a reply unused. A model that no mock
 * names is replaced by one without replies, which refuses every request.
 */
export class ModelMock implements IModel, IMock {
  private asked = 0;
  private readonly unanswered: TestFailure[] = [];

  /**
   * @param debug Reports its points in debug mode: when it is asked, at the
   *   mock, and when it replies, at the reply.
   */
  constructor(
    private readonly id: string,
    private readonly replies: readonly ModelMockReply[] = [],
    private readonly context?: IExecutionContext,
    private readonly source?: SourceLocation,
    private readonly debug: IDebugger = NOOP_DEBUGGER,
  ) {}

  getId(): string {
    return this.id;
  }

  async generate(request: ModelRequest): Promise<ModelReply> {
    const { debug } = this;
    // What the model is asked, as data, as a reply's condition reads it.
    const given = debug.enabled ? { request: asked(request) } : {};
    if (debug.enabled) {
      await debug.point({ name: 'mock', source: this.source, values: given });
    }
    const turn = this.asked + 1;
    const reply = this.replies[this.asked];
    if (reply === undefined) {
      const message =
        this.replies.length === 0
          ? `No mock replies for the model @${this.id}: mock it with Model(@${this.id})`
          : `The model @${this.id} was asked ${times(turn)}, but its mock has ${this.replies.length === 1 ? '1 reply' : `${this.replies.length} replies`}`;
      this.unanswered.push({ message, source: this.source });
      const error = new MockError(message);
      await reportAnswer(debug, this.source, given, { error });
      throw error;
    }
    this.asked = turn;
    const config = (this.context?.values().config ?? {}) as Config;
    if (!(await reply.holds(request, config))) {
      const label = reply.getId() === undefined ? `reply ${turn}` : `reply '${reply.getId() ?? ''}'`;
      const message = `The condition of the ${label} of the mock of @${this.id} gave false for what the model was asked`;
      this.unanswered.push({ message, source: reply.getSource() ?? this.source });
      const error = new MockError(message);
      await reportAnswer(debug, reply.getSource() ?? this.source, given, { error });
      throw error;
    }
    const answer = reply.reply(this.id, turn);
    await reportAnswer(debug, reply.getSource() ?? this.source, given, { answer });
    if (answer.message.text !== '') {
      request.onText?.(answer.message.text);
    }
    return answer;
  }

  verify(): TestFailure[] {
    const unused = this.replies.length - this.asked;
    if (unused <= 0 || this.unanswered.length > 0) {
      return this.unanswered;
    }
    return [
      {
        message: `The model @${this.id} was asked ${times(this.asked)}, so ${unused === 1 ? '1 reply' : `${unused} replies`} of its mock went unused`,
        source: this.source,
      },
    ];
  }
}

// What a model is asked, as data: an expression's values are read-only, and
// the request's messages are the asker's own.
function asked(request: ModelRequest): unknown {
  const { instructions, messages, tools, output } = request;
  return plainData({ instructions, messages, tools, output });
}

/** The mocks of a test or a test file: the script type `TestSuite/Mocks`. */
export class Mocks {
  constructor(private readonly definitions: readonly unknown[] = []) {}

  getDefinitions(): readonly unknown[] {
    return this.definitions;
  }
}
