import type {
  BlockSpan,
  Config,
  IConnector,
  IEventEmitter,
  IExecutionContext,
  IHistogram,
  ISpan,
  ITelemetry,
  IToolProvider,
  ProvidedTool,
  ProvidedToolResult,
  SourceLocation,
} from '@tessere/core';
import {
  blockSpan,
  capture,
  captures,
  DomainError,
  errorCauses,
  errorType,
  headerAttributes,
  NOOP_TELEMETRY,
  redactedUrl,
  TOOL_CALL,
} from '@tessere/core';
import {
  Client,
  ProtocolError,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import type { CallToolResult, ContentBlock, Tool } from '@modelcontextprotocol/client';

export const TYPE = 'McpConnector';

// Milliseconds a call may take, and a tool listing is kept, when the config
// gives none, as the manifest's defaults.
const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_TOOLS_TTL = 300_000;

// How the connector introduces itself to servers.
const CLIENT_INFO = { name: 'tessere', version: '0.1.0' };

/** The events an MCP connector emits: one for each listing, each call and each retry. */
export type McpConnectorEvent = 'tools.listed' | 'call.completed' | 'call.retried' | 'call.failed';

/** The two operations of the protocol that the connector uses. */
export type McpConnectorOperation = 'tools/list' | 'tools/call';

export type McpConnectorConfig = Config & {
  /** The server's Streamable HTTP endpoint, such as `https://example.com/mcp`. */
  url: string;
  /** Headers sent with every request, such as `Authorization`. */
  headers?: Record<string, string>;
  /** Milliseconds one attempt may take before it fails. 30000 if not given. */
  timeout?: number;
  /**
   * How many times a call that got no answer, or an HTTP error status, is
   * tried again: a listing
   * always, a tool only when the server says it is read-only or idempotent.
   * 0 if not given.
   */
  retryCount?: number;
  /** Milliseconds to wait before each retry. 0 if not given. */
  retryDelay?: number;
  /** Milliseconds a listing of the server's tools is kept. 300000 if not given. */
  toolsTtl?: number;
};

/** What an `McpConnector` may be made without. */
export type McpConnectorOptions = {
  /** Where the script defines the connector, its `$source`, for its spans. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
  /**
   * The service's executions, its `$context`, from which the span of a call
   * of a tool takes the attributes that an agent that calls the tool gives it,
   * under `TOOL_CALL` (OBS-011). Undefined for none.
   */
  readonly context?: IExecutionContext | undefined;
};

/** What a ConnectorStep asks of the connector: one call of one tool. */
export type McpConnectorRequest = {
  tool: string;
  arguments?: Record<string, unknown>;
};

/**
 * One item of a tool's result, as MCP gives it: its `type`, such as `text`,
 * `image`, `audio`, `resource` or `resource_link`, and the fields of that
 * type, such as a text item's `text`. Declared here rather than taken from
 * the SDK, so that the package's types don't depend on the SDK's.
 */
export type McpContent = Readonly<Record<string, unknown>> & { readonly type: string };

/**
 * What a tool gave. A tool that reports a failure gives `isError`, which is
 * an answer, not an error of the call, as an HTTP response with status 500 is.
 */
export type McpConnectorResponse = {
  content: readonly McpContent[];
  structuredContent?: unknown;
  isError: boolean;
  /** The text items of `content`, joined by newlines. */
  text: string;
};

type NumericSetting = 'timeout' | 'retryCount' | 'retryDelay' | 'toolsTtl';

export class McpConnectorError extends DomainError {
  constructor(
    message: string,
    public readonly id: string,
  ) {
    super(message);
  }
}

export class McpConnectorConfigError extends McpConnectorError {
  constructor(
    message: string,
    id: string,
    public readonly field: 'url' | NumericSetting,
    public readonly value: unknown,
  ) {
    super(message, id);
  }
}

/** A call that failed for good: no answer, an error of the protocol, or a request that is not valid. */
export class McpConnectorRequestError extends McpConnectorError {
  constructor(
    message: string,
    id: string,
    public readonly operation: McpConnectorOperation,
    public readonly tool: string | undefined,
    public readonly reason: unknown,
    public readonly attempts: number,
  ) {
    super(message, id);
  }
}

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The SDK's message for an error status whose answer had no body.
const EMPTY_BODY = 'Error POSTing to endpoint:';

// What an event says of a failure: its message, and for an HTTP error
// status, the status, which also leads the message, such as `HTTP 401
// Unauthorized: Error POSTing to endpoint: <body>`, so that one without a
// body still says what happened. The SDK's message is kept as it is, so the
// event holds no more of the body than it did, and left out when it only
// says that there was no body.
function failureOf(error: unknown): { error: string; status?: number } {
  if (error instanceof SdkHttpError) {
    const status = error.status;
    const statusText = error.statusText;
    const head = `HTTP ${status}${statusText !== undefined && statusText !== '' ? ` ${statusText}` : ''}`;
    const message = error.message.trim();
    return { error: message === '' || message === EMPTY_BODY ? head : `${head}: ${message}`, status };
  }
  return { error: messageOf(error) };
}

// Waits for a connection to open, or for the signal of an attempt, so that
// an attempt that gives up while it waits leaves the connection to open for
// the others.
async function opened(connection: Connection, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  let stop: (() => void) | undefined;
  try {
    await Promise.race([
      connection.ready,
      new Promise<never>((_, reject) => {
        stop = () => {
          reject(signal.reason as Error);
        };
        signal.addEventListener('abort', stop, { once: true });
      }),
    ]);
  } finally {
    if (stop !== undefined) {
      signal.removeEventListener('abort', stop);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The url as events report it: without its query string, which can hold
// secrets.
function withoutQuery(url: URL): string {
  return `${url.origin}${url.pathname}`;
}

// The text items of a tool's result.
function textOf(content: readonly ContentBlock[]): string {
  return content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
}

// A tool as a tool provider describes it, without the protocol's own fields.
function provided(tool: Tool): ProvidedTool {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    outputSchema: tool.outputSchema,
    readOnly: tool.annotations?.readOnlyHint,
    idempotent: tool.annotations?.idempotentHint,
  };
}

// A call to try: its operation, the tool it calls, and whether it may be
// tried again when it gets no answer or an HTTP error status.
type Call = {
  operation: McpConnectorOperation;
  tool?: string | undefined;
  repeatable: boolean;
  // The arguments of a tool's call, which its spans capture under `prompts`.
  args?: Readonly<Record<string, unknown>> | undefined;
};

// What the span of an attempt to call a tool captures under `prompts`
// (OBS-014): the result the server gave for it, as OpenTelemetry's
// conventions for generative AI give it, an object: its content, its
// structured content, if it has any, and `isError`, when it reports a
// failure. Nothing of its `_meta`.
function capturedResult(result: CallToolResult): Record<string, unknown> {
  return {
    content: result.content,
    ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
    ...(result.isError === true ? { isError: true } : {}),
  };
}

// A connection to the server, which all calls share.
type Connection = {
  client: Client;
  transport: StreamableHTTPClientTransport;
  // Settles once the connection is open, or failed to open.
  ready: Promise<void>;
  // Gives up opening it, when it is closed before it opened.
  abort: AbortController;
  // The attempts that use it now.
  calls: number;
  // Whether new calls open another, since this one is broken.
  dropped: boolean;
  // Settles once it is closed, after it was asked to close.
  closed?: Promise<void>;
};

// Whether an error says that the connection it came from is broken, so that
// no call should use it again: the SDK found it closed, a request failed on
// the network, or the server answered 404 for the connection's session,
// which it has forgotten. Anything else is one call's: an error the server
// answers with, another HTTP status, a timeout, or an answer that isn't
// valid, whether the SDK finds its result not valid, or the transport its
// body not JSON (a SyntaxError) or not JSON-RPC (a ZodError), since an
// answer came over the connection.
function isBroken(error: unknown, session: string | undefined): boolean {
  if (error instanceof SdkHttpError) {
    return error.status === 404 && session !== undefined;
  }
  if (error instanceof SdkError) {
    return error.code === SdkErrorCode.ConnectionClosed || error.code === SdkErrorCode.NotConnected;
  }
  // By name, since fetch's errors may come from another realm, as in tests.
  const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined;
  if (name === 'SyntaxError' || name === 'ZodError') {
    return false;
  }
  return !(error instanceof ProtocolError);
}

// The `_meta` that carries the trace context of a request (SEP-414), or
// nothing when there is none to send.
function metaOf(meta: Readonly<Record<string, string>>): { _meta?: Record<string, string> } {
  return Object.keys(meta).length === 0 ? {} : { _meta: { ...meta } };
}

/**
 * Calls the tools of a remote MCP server, over Streamable HTTP. The script
 * type `McpConnector`. A workflow calls one tool with a ConnectorStep, and an
 * agent offers the server's tools to its model with `Connector(@id)`, since
 * the connector is a tool provider. Each listing and call is reported as an
 * event, without its arguments or result.
 */
export class McpConnector implements IConnector<McpConnectorRequest, McpConnectorResponse>, IToolProvider {
  private readonly url: URL;
  private readonly timeout: number;
  private readonly retryCount: number;
  private readonly retryDelay: number;
  private readonly toolsTtl: number;
  // The connection to the server, opened on first use and kept, or
  // undefined until then, and again after it was dropped or closed.
  private connection: Connection | undefined;
  // Connections that were dropped while calls still used them, which close
  // after their last call.
  private readonly dropped = new Set<Connection>();
  // How many times it was closed, so that a call that began before it was
  // closed opens no new connection after.
  private closings = 0;
  // The last listing of the server's tools, and when it was made.
  private listing: { tools: readonly Tool[]; at: number } | undefined;
  private readonly durations: IHistogram;
  // The name and attributes of each attempt's span, built the first time
  // telemetry is on, and kept, since they are the same for every call.
  private named: BlockSpan | undefined;

  /**
   * @param telemetry The connector's `$telemetry`: a client span for each
   *   attempt of a listing or a call, which carries the trace on to the
   *   server in the request's `_meta`, and the duration of each (OBS-003,
   *   OBS-004). Undefined to record nothing.
   * @throws McpConnectorConfigError if the url is not a valid http(s) URL,
   *   or a number of milliseconds or retries is not a whole number of zero
   *   or more.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    private readonly config: McpConnectorConfig,
    private readonly events: IEventEmitter<McpConnectorEvent>,
    private readonly telemetry: ITelemetry = NOOP_TELEMETRY,
    private readonly options: McpConnectorOptions = {},
  ) {
    this.durations = telemetry.histogram('mcp.client.operation.duration', {
      description: 'Duration of the MCP requests a client sends',
      duration: true,
    });
    this.url = this.parseUrl(config.url);
    // A timeout of 0 would abort every call at once, so it means the default.
    this.timeout = this.setting('timeout', DEFAULT_TIMEOUT) || DEFAULT_TIMEOUT;
    this.retryCount = this.setting('retryCount', 0);
    this.retryDelay = this.setting('retryDelay', 0);
    this.toolsTtl = this.setting('toolsTtl', DEFAULT_TOOLS_TTL);
  }

  getType(): string {
    return TYPE;
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getConfig(): McpConnectorConfig {
    return this.config;
  }

  /**
   * Calls one tool, for a ConnectorStep.
   *
   * @throws McpConnectorRequestError if the request is not valid, or the
   *   call fails for good.
   */
  async do(request: McpConnectorRequest): Promise<McpConnectorResponse> {
    if (!isRecord(request) || typeof request.tool !== 'string' || request.tool === '') {
      throw new McpConnectorRequestError(
        'An MCP request must name its tool',
        this.id,
        'tools/call',
        undefined,
        undefined,
        0,
      );
    }
    if (request.arguments !== undefined && !isRecord(request.arguments)) {
      throw new McpConnectorRequestError(
        `The arguments of the tool '${request.tool}' must be an object`,
        this.id,
        'tools/call',
        request.tool,
        undefined,
        0,
      );
    }
    const result = await this.call(request.tool, request.arguments ?? {}, undefined);
    const content = result.content;
    return {
      content,
      ...(result.structuredContent !== undefined ? { structuredContent: result.structuredContent } : {}),
      isError: result.isError === true,
      text: textOf(content),
    };
  }

  /**
   * The server's tools, as it last listed them, kept for `toolsTtl`
   * milliseconds.
   *
   * @throws McpConnectorRequestError if the listing fails for good.
   */
  async listTools(signal?: AbortSignal): Promise<readonly ProvidedTool[]> {
    return (await this.tools(signal)).map(provided);
  }

  /**
   * Calls one tool, for an agent: its result as text for the model, its
   * structured content as JSON if it has any.
   *
   * @throws McpConnectorRequestError if the call fails for good.
   */
  async callTool(
    name: string,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<ProvidedToolResult> {
    const result = await this.call(name, args, signal);
    const structured = result.structuredContent;
    return {
      output: structured !== undefined ? JSON.stringify(structured) : textOf(result.content),
      isError: result.isError === true,
      ...(structured !== undefined ? { structured } : {}),
    };
  }

  /**
   * Ends the session with the server, if it keeps one, and closes the
   * connection, and those dropped that calls still used (CONN-005).
   */
  async close(): Promise<void> {
    this.closings += 1;
    const connection = this.connection;
    this.connection = undefined;
    this.listing = undefined;
    const dropped = [...this.dropped];
    this.dropped.clear();
    await Promise.all(dropped.map((old) => this.shut(old)));
    if (connection === undefined) {
      return;
    }
    connection.closed ??= this.end(connection);
    await connection.closed;
  }

  // Ends the session of a connection, if the server keeps one, and closes it.
  // One still opening is given up, rather than waited for.
  private async end(connection: Connection): Promise<void> {
    connection.abort.abort();
    try {
      await connection.ready;
    } catch {
      // A connection that never opened has nothing to end.
      return;
    }
    try {
      if (connection.transport.sessionId !== undefined) {
        await connection.transport.terminateSession();
      }
    } finally {
      await connection.client.close();
    }
  }

  private async tools(signal: AbortSignal | undefined): Promise<readonly Tool[]> {
    const listing = this.listing;
    if (listing !== undefined && performance.now() - listing.at < this.toolsTtl) {
      return listing.tools;
    }
    const start = performance.now();
    const { tools } = await this.attempt(
      { operation: 'tools/list', repeatable: true },
      signal,
      async (client, options, meta) => {
        const params = metaOf(meta);
        return client.listTools(params._meta === undefined ? undefined : params, { ...options, cacheMode: 'refresh' });
      },
    );
    this.listing = { tools, at: performance.now() };
    this.events.emit('tools.listed', { url: withoutQuery(this.url), count: tools.length, duration: since(start) });
    return tools;
  }

  private async call(
    name: string,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal | undefined,
  ): Promise<CallToolResult> {
    // Whether a call may be repeated is the server's word, from the last
    // listing. Without one, it is not repeated.
    const tool = this.listing?.tools.find((candidate) => candidate.name === name);
    const repeatable = tool?.annotations?.readOnlyHint === true || tool?.annotations?.idempotentHint === true;
    const start = performance.now();
    const result = await this.attempt(
      { operation: 'tools/call', tool: name, repeatable, args },
      signal,
      (client, options, meta) => client.callTool({ name, arguments: { ...args }, ...metaOf(meta) }, options),
    );
    this.events.emit('call.completed', { tool: name, isError: result.isError === true, duration: since(start) });
    return result;
  }

  // Runs one call, within the timeout of each attempt, and tries it again as
  // the config says when it got no answer, or an HTTP error status, and may
  // be repeated. An error of the protocol the server answers with is final.
  // A call whose caller gives up is not tried again either, nor one that the
  // connector was closed during, which would open a connection that nothing
  // closes. A failed attempt drops its connection only when the connection
  // is broken, so that the calls beside it are not failed with it.
  private async attempt<T>(
    call: Call,
    signal: AbortSignal | undefined,
    fn: (client: Client, options: { signal: AbortSignal; timeout: number }, meta: Record<string, string>) => Promise<T>,
  ): Promise<T> {
    const start = performance.now();
    const maxAttempts = call.repeatable ? this.retryCount + 1 : 1;
    let lastError: unknown;
    let attempts = 0;
    // A session the server has forgotten is opened again once, at no cost
    // to the retries.
    let reopened = false;
    const closings = this.closings;
    while (attempts < maxAttempts && this.closings === closings) {
      attempts += 1;
      const attemptSignal =
        signal === undefined
          ? AbortSignal.timeout(this.timeout)
          : AbortSignal.any([signal, AbortSignal.timeout(this.timeout)]);
      let session: string | undefined;
      const connection = this.connect();
      try {
        return await this.traced(call, async (meta) => {
          await opened(connection, attemptSignal);
          session = connection.transport.sessionId;
          // The SDK ends a request after its own timeout, 60 seconds, unless
          // it is given one, so the connector's is given beside the signal.
          return fn(connection.client, { signal: attemptSignal, timeout: this.timeout }, meta);
        });
      } catch (error) {
        lastError = error;
        if (error instanceof ProtocolError) {
          break;
        }
        // An attempt that was stopped, by its timeout or its caller, says
        // nothing of the connection.
        if (!attemptSignal.aborted && isBroken(error, session)) {
          this.drop(connection);
        }
        if (signal?.aborted === true || this.closings !== closings) {
          break;
        }
        if (!reopened && session !== undefined && error instanceof SdkHttpError && error.status === 404) {
          reopened = true;
          attempts -= 1;
          continue;
        }
        if (attempts >= maxAttempts) {
          break;
        }
        this.events.emit('call.retried', {
          operation: call.operation,
          ...(call.tool !== undefined ? { tool: call.tool } : {}),
          attempt: attempts,
          ...failureOf(error),
        });
        if (this.retryDelay > 0) {
          await sleep(this.retryDelay);
        }
      } finally {
        this.release(connection);
      }
    }
    this.events.emit('call.failed', {
      operation: call.operation,
      ...(call.tool !== undefined ? { tool: call.tool } : {}),
      ...failureOf(lastError),
      duration: since(start),
    });
    const what = call.tool !== undefined ? `call the MCP tool '${call.tool}'` : 'list the MCP tools';
    throw new McpConnectorRequestError(`Failed to ${what}`, this.id, call.operation, call.tool, lastError, attempts);
  }

  // One attempt in a client span of its own, named for the connector as the
  // script reaches it, through a reference, `McpConnector(@github)`
  // (OBS-011), with the attributes that MCP's conventions name it by,
  // `mcp.method.name` and `gen_ai.tool.name`, whose trace goes on to the
  // server in the request's `_meta` (SEP-414). A call of a tool that an agent
  // makes is the span of the agent's tool, which takes the attributes the
  // agent gives it, under its own. An attempt that fails fails the span, and
  // so does a tool that reports a failure, as `tool_error`. While the
  // operator captures `calls`, the span captures what the attempt sent and
  // what it failed with; while it captures `prompts`, a tool's arguments and
  // the result the attempt got.
  private async traced<T>(call: Call, fn: (meta: Record<string, string>) => Promise<T>): Promise<T> {
    // While telemetry is off, nothing is built for it (OBS-006).
    if (!this.telemetry.enabled) {
      return fn({});
    }
    const attributes = {
      'mcp.method.name': call.operation,
      'gen_ai.tool.name': call.tool,
      'server.address': this.url.hostname,
      'server.port': this.url.port === '' ? (this.url.protocol === 'https:' ? 443 : 80) : Number(this.url.port),
    };
    this.named ??= blockSpan(TYPE, this.id, { reference: true, source: this.options.source });
    const named = this.named;
    // An agent's tool call, such as its gen_ai.tool.call.id; the server's
    // name for the tool stays the connector's gen_ai.tool.name.
    const tool = call.operation === 'tools/call' ? this.options.context?.get(TOOL_CALL) : undefined;
    const start = performance.now();
    let failure: string | undefined;
    try {
      return await this.telemetry.span(
        named.name,
        { kind: 'client', attributes: { ...tool, ...named.attributes, ...attributes } },
        async (span) => {
          const meta: Record<string, string> = {};
          this.telemetry.inject(meta);
          const exchange = this.capturing(span);
          const answer = this.capturingTool(span, call);
          let result: T;
          try {
            result = await fn(meta);
          } catch (error) {
            if (exchange !== undefined) {
              exchange.error = error;
            }
            throw error;
          }
          if (answer !== undefined) {
            answer.result = result as CallToolResult;
          }
          if ((result as { isError?: unknown } | null)?.isError === true) {
            failure = 'tool_error';
            span.fail(failure);
          }
          return result;
        },
      );
    } catch (error) {
      failure = errorType(error);
      throw error;
    } finally {
      this.durations.record(since(start), { ...attributes, 'error.type': failure, 'tessere.component.id': this.id });
    }
  }

  // Gives an attempt's span what it sent, and what it failed with, which it
  // captures when it ends, if it qualifies (OBS-014): the URL with its query,
  // redacted (OBS-012); the headers of the settings the operator names,
  // never a header of OBS-012, such as `authorization`; and the causes of
  // the error it failed with. A tool's arguments and result are not among
  // them, but `prompts`' (`capturingTool`). Nothing is kept, nor any function
  // made, unless the operator captures `calls` and the span is recording.
  private capturing(span: ISpan): { error?: unknown } | undefined {
    if (!captures(this.telemetry, 'calls') || !span.isRecording()) {
      return undefined;
    }
    const exchange: { error?: unknown } = {};
    capture(span, 'calls', () => ({
      'url.full': redactedUrl(this.url),
      'tessere.error.causes': errorCauses(exchange.error),
      ...headerAttributes(this.telemetry, 'http.request.header.', this.config.headers),
    }));
    return exchange;
  }

  // Gives the span of an attempt to call a tool what it captures of
  // `prompts`, when it ends, if it qualifies (OBS-014): the arguments sent,
  // as `gen_ai.tool.call.arguments`, and the result the server gave, as
  // `gen_ai.tool.call.result`, as OpenTelemetry's conventions for generative
  // AI name them, also one that reports a failure, which fails the span; an
  // attempt that failed with an error has none. No schema describes them,
  // so only the engine masks them, for the script's secrets (OBS-015).
  // Nothing is kept, nor any function made, for a listing, or unless the
  // operator captures `prompts` and the span is recording.
  private capturingTool(span: ISpan, call: Call): { result?: CallToolResult } | undefined {
    if (call.operation !== 'tools/call' || !captures(this.telemetry, 'prompts') || !span.isRecording()) {
      return undefined;
    }
    const answer: { result?: CallToolResult } = {};
    const args = call.args ?? {};
    capture(span, 'prompts', () => ({
      'gen_ai.tool.call.arguments': args,
      'gen_ai.tool.call.result': answer.result === undefined ? undefined : capturedResult(answer.result),
    }));
    return answer;
  }

  // The connection to the server, opened the first time it is needed, for
  // one more attempt, which releases it when it ends. It opens within the
  // connector's timeout, whatever the signal of the attempt that opened it,
  // since other calls wait for it too, unless it is closed first. One that
  // fails to open is dropped.
  private connect(): Connection {
    let connection = this.connection;
    if (connection === undefined) {
      const client = new Client(CLIENT_INFO);
      const headers = this.config.headers;
      const transport = new StreamableHTTPClientTransport(
        this.url,
        headers !== undefined ? { requestInit: { headers } } : {},
      );
      const abort = new AbortController();
      const ready = client.connect(transport, {
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(this.timeout)]),
        timeout: this.timeout,
      });
      const created: Connection = { client, transport, ready, abort, calls: 0, dropped: false };
      ready.catch(() => {
        this.drop(created);
      });
      this.connection = connection = created;
    }
    connection.calls += 1;
    return connection;
  }

  // Ends an attempt's use of its connection, and closes a dropped one after
  // its last call.
  private release(connection: Connection): void {
    connection.calls -= 1;
    if (connection.dropped && connection.calls === 0) {
      this.dropped.delete(connection);
      void this.shut(connection);
    }
  }

  // Forgets a broken connection, so that the next call opens another. The
  // calls that still use it finish on it, and it closes after the last.
  private drop(connection: Connection): void {
    if (connection.dropped) {
      return;
    }
    connection.dropped = true;
    if (this.connection === connection) {
      this.connection = undefined;
    }
    if (connection.calls === 0) {
      void this.shut(connection);
    } else {
      this.dropped.add(connection);
    }
  }

  // Closes a dropped connection, once, without ending its session, which is
  // broken or forgotten.
  private shut(connection: Connection): Promise<void> {
    connection.abort.abort();
    connection.closed ??= connection.ready.then(
      () => connection.client.close(),
      () => undefined,
    );
    return connection.closed.catch(() => undefined);
  }

  private parseUrl(value: unknown): URL {
    try {
      const url = new URL(String(value));
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        return url;
      }
    } catch {
      // Reported below.
    }
    throw new McpConnectorConfigError('McpConnector url must be an http or https URL', this.id, 'url', value);
  }

  private setting(field: NumericSetting, fallback: number): number {
    const value = this.config[field];
    if (value === undefined) {
      return fallback;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new McpConnectorConfigError(
        `McpConnector ${field} must be a whole number of zero or more`,
        this.id,
        field,
        value,
      );
    }
    return value;
  }
}
