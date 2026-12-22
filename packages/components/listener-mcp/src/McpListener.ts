import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type {
  BlockSpan,
  Config,
  Execution,
  ExpressionContext,
  IDebugger,
  IEventEmitter,
  IExecutionContext,
  IHistogram,
  IInjectable,
  ILogger,
  IListener,
  IResolver,
  ISpan,
  ITelemetry,
  ListenerContext,
  ProgressOptions,
  ProgressRun,
  SourceLocation,
  TraceCarrier,
  WorkflowRequest,
} from '@tessere/core';
import {
  blockSpan,
  capture,
  captures,
  debugName,
  errorType,
  headerAttributes,
  headerMask,
  NOOP_DEBUGGER,
  NOOP_SPAN,
  NOOP_TELEMETRY,
  PROGRESS,
  ProgressChannel,
  redactedQuery,
  refuse,
  sessionAttributes,
  traced,
  TracedMaps,
  WorkflowParamsError,
} from '@tessere/core';
import { createMcpHandler, ProtocolError, ProtocolErrorCode, Server } from '@modelcontextprotocol/server';
import type { CallToolResult, McpHttpHandler, Notification } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { NodeIncomingMessageLike } from '@modelcontextprotocol/node';
import { hostsAllowed, LOOPBACK_NAMES, parseHosts, parseOrigins, refusalOf } from './Allowlist';
import type { McpTool } from './Tool';

// The trace context a client sends in a request's `_meta`, as SEP-414 has it:
// its keys whose values are text.
function carrierOf(meta: Readonly<Record<string, unknown>> | undefined): TraceCarrier {
  return Object.fromEntries(
    ['traceparent', 'tracestate', 'baggage'].flatMap((key) => {
      const value = meta?.[key];
      return typeof value === 'string' ? [[key, value]] : [];
    }),
  );
}

/** An `McpListener`'s `Config` (LMCP-001). */
export type McpListenerConfig = Config & {
  port: number;
  /** The address to listen on. `0.0.0.0` if not given. */
  host?: string;
  /** The path MCP requests are sent to. `/mcp` if not given. */
  path?: string;
  /** Milliseconds to let requests in flight finish when the service stops. 10000 if not given. */
  drainTimeout?: number;
  /**
   * The host names clients reach the listener by, in its requests' `Host`
   * header (LMCP-010): a list, or one text with commas between them. If not
   * given, `localhost`, `127.0.0.1` and `[::1]` while it listens on a
   * loopback address, and every host while it listens on another.
   */
  allowedHosts?: readonly string[] | string;
  /**
   * The host names of the web pages that may call the listener, in its
   * requests' `Origin` header, or every origin of a scheme, as
   * `moz-extension://*` (LMCP-010): a list, or one text with commas between
   * them. `localhost`, `127.0.0.1` and `[::1]` if not given.
   */
  allowedOrigins?: readonly string[] | string;
};

/** What an MCP listener may take besides its id, its config and what is injected. */
export type McpListenerOptions = {
  description?: string | undefined;
  /** The `Session` block: the session's attributes, from `request` (EXC-004). Undefined for none. */
  session?: IResolver | undefined;
  /**
   * What also goes on the span of each MCP request (LSN-011, OBS-013): a
   * list of the names of the session's values, each as
   * `tessere.session.<name>`, beside its id; or a map of values, by name,
   * each as `tessere.traced.<name>`, resolved once the request is answered,
   * from the request as it came in, `request`, `session` and `config`.
   * Undefined for none.
   */
  traced?: readonly string[] | Readonly<Record<string, IResolver>> | undefined;
  /**
   * The listener's `$telemetry`: a server span for each MCP request, which
   * continues the trace its client sent, and the durations of requests
   * (OBS-003, OBS-004). Undefined to record nothing.
   */
  telemetry?: ITelemetry | undefined;
  /**
   * The listener's `$debug`: in debug mode, each call of a tool is a frame,
   * at the tool, with a point once its parameters are mapped, one at its
   * result, and one at a mapping that fails (DBG-011). Undefined to report
   * nothing.
   */
  debug?: IDebugger | undefined;
  /**
   * Where the listener is written (`$source`), which its spans give as
   * `code.file.path` and `code.line.number` (OBS-011). Undefined for a
   * listener built in code.
   */
  source?: SourceLocation | undefined;
};

/** An MCP request as expressions read it, as `request`: its method, path and headers. */
export type McpRequest = {
  method: string;
  path: string;
  headers: Readonly<Record<string, string | string[] | undefined>>;
};

/**
 * What the listener gives for a call of a tool it is given to handle
 * (`inject`): what the calling agent would get, as MCP's result of a tool
 * call holds it.
 */
export type McpReply = {
  /** The result as content, such as `{ type: 'text', text }`. */
  content: readonly unknown[];
  /** The result as an object, when it is one. */
  structuredContent?: Record<string, unknown>;
  /** Whether the call failed: its content says why. */
  isError?: boolean;
};

/** The events an MCP listener emits (LMCP-006). */
export type McpListenerEvent =
  | 'session.unmapped'
  | 'request.rejected'
  | 'tool.completed'
  | 'tool.rejected'
  | 'tool.failed'
  | 'progress.event.failed'
  | 'traced.failed';

/** What a client gives to ask for progress on a call: a token, a string or a number. */
type ProgressToken = string | number;

// Where an MCP request's headers are, for its expressions, whose headers of
// OBS-012 no traced value records.
const HEADERS = ['request.headers'];

// Whether a listener's `traced` is a list of the session's names, rather
// than a map of values.
function isList(traced: McpListenerOptions['traced']): traced is readonly string[] {
  return Array.isArray(traced);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Makes a response end its connection, while the listener stops: with
// `Connection: close`, if its headers haven't gone out, so that the client
// opens another connection for its next request, and by closing it once the
// response is sent, for one whose headers kept it, as the SDK's streams say
// `keep-alive`.
function closingConnection(response: ServerResponse): void {
  if (!response.headersSent) {
    response.setHeader('connection', 'close');
  }
  const { socket } = response.req;
  response.once('finish', () => {
    socket.end();
  });
}

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

// The message of a progress notification for an event: what the script's
// form gives, a string as it is, anything else as JSON; or for an event in
// its default form, its message, its name and its public data.
function progressMessage(name: string, data: unknown): string {
  if (typeof data === 'string') {
    return data;
  }
  const event = data as { message?: unknown; data?: unknown } | null;
  if (name.includes('.') && typeof event?.message === 'string') {
    return `${event.message} (${name}) ${JSON.stringify(event.data ?? {})}`;
  }
  return data === undefined ? 'null' : JSON.stringify(data);
}

// The channel of one tool call whose client asked for progress: it tells the
// client of each event the tool's Progress block lets through, as a progress
// notification. An agent's text is not sent: MCP has no way to stream a
// tool's result.
class McpProgressChannel extends ProgressChannel {
  private sent = 0;

  constructor(
    target: string,
    options: ProgressOptions,
    values: () => ExpressionContext,
    private readonly token: ProgressToken,
    private readonly notify: (notification: Notification) => Promise<void>,
    private readonly failed: (form: string, event: string, error: unknown) => void,
  ) {
    super(target, options, values);
  }

  override text(): void {
    // Not sent over MCP.
  }

  override partial(): void {
    // Not sent over MCP.
  }

  override retry(_run: ProgressRun): void {
    // Not sent over MCP.
  }

  protected opened(): void {
    // The response is the SDK's, which turns into a stream when a
    // notification comes before the result.
  }

  protected async send(name: string, data: unknown): Promise<void> {
    this.sent += 1;
    await this.notify({
      method: 'notifications/progress',
      params: { progressToken: this.token, progress: this.sent, message: progressMessage(name, data) },
    });
  }

  protected formFailed(form: string, event: string, error: unknown): void {
    this.failed(form, event, error);
  }
}

// A result for the calling agent: the value as JSON text, and as structured
// content when it is an object, as MCP gives it.
function resultOf(value: unknown): CallToolResult {
  return {
    content: [{ type: 'text', text: value === undefined ? 'null' : JSON.stringify(value) }],
    ...(isRecord(value) ? { structuredContent: value } : {}),
  };
}

// A result that tells the calling agent what went wrong, so that it can
// recover, without internal details (RSP-002).
function errorOf(error: string, problems?: readonly unknown[]): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(problems === undefined ? { error } : { error, problems }) }],
    isError: true,
  };
}

/**
 * Lets agents elsewhere, such as Claude or ChatGPT, use a service's workflows
 * and agents as tools, over the Model Context Protocol's Streamable HTTP
 * transport (LMCP-001): the script type `McpListener`. Each request is handled
 * in an execution of its own (LSN-007), with the request as `request`.
 */
export class McpListener implements IListener, IInjectable {
  private tools: readonly McpTool[] = [];
  private server: HttpServer | undefined;
  private handler: McpHttpHandler | undefined;
  // The open connections, with how many requests each has in progress.
  private readonly connections = new Map<Socket, number>();
  // The responses in progress, and whether the listener is stopping: each
  // response then ends its connection.
  private readonly responses = new Set<ServerResponse>();
  private stopping = false;
  // The execution of the request being handled, which the MCP server's
  // handlers run in.
  private readonly current = new AsyncLocalStorage<Execution>();
  private readonly durations: IHistogram;
  // The hosts the script allows, if it names any, and the origins the
  // listener allows (LMCP-010).
  private readonly allowedHosts: readonly string[] | undefined;
  private readonly allowedOrigins: readonly string[];
  private readonly description: string | undefined;
  private readonly session: IResolver | undefined;
  // What `traced` gives: the session's names, as a list, or values, as a map.
  private readonly traced: readonly string[];
  private readonly tracedMap: Readonly<Record<string, IResolver>> | undefined;
  // Evaluates the traced maps of the listener and of its tools (OBS-013).
  private readonly tracedMaps: TracedMaps;
  // The query of each HTTP request whose spans capture `requests`, which
  // `request` doesn't hold: kept only while the listener captures them.
  private readonly queries = new WeakMap<Execution, string>();
  private readonly telemetry: ITelemetry;
  private readonly debug: IDebugger;
  private readonly source: SourceLocation | undefined;
  // The name and attributes of its spans, built the first time telemetry
  // records one, and kept: they are the same for every request (OBS-011).
  private named: BlockSpan | undefined;

  /**
   * @param logger The system log, for faults the script did not cause.
   * @param context The execution context, in which a tool's run gets its
   *   progress channel. Undefined for a listener that sends no progress.
   * @throws Error if `allowedHosts` or `allowedOrigins` names none, or an
   *   entry that is not a host name (LMCP-010).
   */
  constructor(
    private readonly id: string,
    private readonly config: McpListenerConfig,
    private readonly logger: ILogger,
    private readonly events: IEventEmitter<McpListenerEvent>,
    private readonly context: IExecutionContext | undefined,
    options: McpListenerOptions = {},
  ) {
    this.description = options.description;
    this.session = options.session;
    this.traced = isList(options.traced) ? options.traced : [];
    this.tracedMap = isList(options.traced) ? undefined : options.traced;
    this.telemetry = options.telemetry ?? NOOP_TELEMETRY;
    this.tracedMaps = new TracedMaps(this.telemetry, {
      failed: (data) => {
        this.events.emit('traced.failed', data);
      },
      mask: headerMask(HEADERS),
    });
    this.debug = options.debug ?? NOOP_DEBUGGER;
    this.source = options.source;
    this.durations = this.telemetry.histogram('mcp.server.operation.duration', {
      description: 'Duration of the MCP requests a server handles',
      duration: true,
    });
    const what = `The MCP listener '${id}'`;
    this.allowedHosts = config.allowedHosts === undefined ? undefined : parseHosts(config.allowedHosts, what);
    this.allowedOrigins =
      config.allowedOrigins === undefined ? LOOPBACK_NAMES : parseOrigins(config.allowedOrigins, what);
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getType(): string {
    return 'McpListener';
  }

  getConfig(): McpListenerConfig {
    return this.config;
  }

  setTools(tools: readonly McpTool[] | undefined): void {
    this.tools = tools ?? [];
  }

  /** The port the listener accepts requests on, once it has started, such as the one chosen for port 0. */
  getPort(): number | undefined {
    const address = this.server?.address();
    return typeof address === 'object' && address !== null ? address.port : undefined;
  }

  async start(context: ListenerContext): Promise<void> {
    if (this.server !== undefined) {
      throw new Error(`The MCP listener '${this.id}' is already started`);
    }
    const path = this.config.path ?? '/mcp';
    const host = this.config.host ?? '0.0.0.0';
    this.handler = createMcpHandler(() => this.serverFor(context));
    const handle = toNodeHandler(this.handler);
    // The hosts it allows, or undefined for every host (LMCP-010): none until
    // it knows the address it listens on.
    let hosts: readonly string[] | undefined = [];

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      this.count(req.socket, 1);
      res.on('close', () => {
        this.count(req.socket, -1);
      });
      this.inProgress(res);
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== path) {
        res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ message: 'Not Found' }));
        return;
      }
      const request: McpRequest = { method: req.method ?? 'GET', path: url.pathname, headers: { ...req.headers } };
      void context
        .execute({ values: { request }, session: this.session }, (execution) => {
          if (execution.sessionError !== undefined) {
            this.events.emit('session.unmapped', { error: execution.sessionError });
          }
          // Its query, which its spans capture with `requests` (OBS-014).
          if (url.search.length > 1 && captures(this.telemetry, 'requests')) {
            this.queries.set(execution, url.search.slice(1));
          }
          // A request a web page could send through DNS rebinding is refused,
          // as MCP asks, before its body is read (LMCP-009).
          const refusal = refusalOf(req.headers, hosts, this.allowedOrigins);
          if (refusal !== undefined) {
            this.events.emit('request.rejected', {
              reason: refusal.reason,
              ...(req.headers.host === undefined ? {} : { host: req.headers.host }),
              ...(req.headers.origin === undefined ? {} : { origin: req.headers.origin }),
            });
            res
              .writeHead(403, { 'content-type': 'application/json' })
              .end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: refusal.message }, id: null }));
            return Promise.resolve();
          }
          // Node's request leaves `method` optional, as the adapter's does.
          return this.current.run(execution, () => handle(req as NodeIncomingMessageLike, res));
        })
        .catch((error: unknown) => {
          this.logger.error('An MCP request failed unexpectedly', { listener: this.id, error: messageOf(error) });
          if (!res.headersSent) {
            res.writeHead(500, { 'content-type': 'application/json' });
          }
          res.end();
        });
    });
    server.on('connection', (socket: Socket) => {
      this.connections.set(socket, 0);
      socket.on('close', () => this.connections.delete(socket));
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', (error) => {
        reject(
          new Error(`The MCP listener '${this.id}' cannot listen on ${host}:${this.config.port}: ${messageOf(error)}`),
        );
      });
      server.listen(this.config.port, host, () => {
        // Node handles no connection before this.
        hosts = hostsAllowed((server.address() as AddressInfo).address, this.allowedHosts);
        resolve();
      });
    });
    this.server = server;
    this.stopping = false;
    this.logger.info('The MCP listener started', { listener: this.id, host, port: this.getPort(), path });
  }

  // Keeps a response until it ends, so that stopping can end its connection
  // with it (LMCP-005), or ends it with it already, while the listener stops.
  private inProgress(response: ServerResponse): void {
    if (this.stopping) {
      closingConnection(response);
      return;
    }
    this.responses.add(response);
    response.once('close', () => this.responses.delete(response));
  }

  // Counts a request that starts, or ends, on its connection.
  private count(socket: Socket, change: 1 | -1): void {
    const requests = this.connections.get(socket);
    if (requests !== undefined) {
      this.connections.set(socket, requests + change);
    }
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (server === undefined) {
      return;
    }
    this.server = undefined;
    // The responses in progress end their connections, so that the drain
    // ends with the last of them, and their clients open new connections,
    // which reach a running instance.
    this.stopping = true;
    for (const response of this.responses) {
      closingConnection(response);
    }
    this.responses.clear();
    const closed = new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
    // Node.js closes a kept-alive connection once it is idle, but not one that
    // hasn't carried a request yet, such as the spare connection a browser
    // opens, which would hold the stop until the drain timeout.
    for (const [socket, requests] of this.connections) {
      if (requests === 0) {
        socket.destroy();
      }
    }
    const timeout = this.config.drainTimeout ?? 10_000;
    let timer: NodeJS.Timeout | undefined;
    const drained = await Promise.race([
      closed.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          resolve(false);
        }, timeout);
      }),
    ]);
    clearTimeout(timer);
    if (!drained) {
      this.logger.warn('The MCP listener closed connections still open after its drain timeout', {
        listener: this.id,
        connections: this.connections.size,
      });
      for (const socket of this.connections.keys()) {
        socket.destroy();
      }
      await closed;
    }
    await this.handler?.close();
    this.handler = undefined;
    this.logger.info('The MCP listener stopped', { listener: this.id });
  }

  /**
   * Handles one call of a tool without listening (`IInjectable`), such as one
   * a test describes: in an execution of its own, as a `tools/call` request
   * is, with the request's `headers` for its session mapping, and the
   * parameters the script binds.
   *
   * @param event The `tool`'s name, its `arguments`, and the request's
   *   `headers`, if any, whose names are lower-cased, as over HTTP.
   * @returns What the calling agent would get: the result as content, or what
   *   went wrong, with `isError`.
   * @throws Error if the listener offers no such tool.
   */
  async inject(context: ListenerContext, event: unknown): Promise<McpReply> {
    const {
      tool: name,
      arguments: args = {},
      headers: given,
    } = (event ?? {}) as {
      tool?: unknown;
      arguments?: Record<string, unknown>;
      headers?: unknown;
    };
    // Named in lower case, as Node gives a request's headers over HTTP, so
    // that a script reads them alike in a test and in production; a list
    // stays the list it is.
    const headers = Object.fromEntries(
      Object.entries(isRecord(given) ? given : {}).map(([key, value]) => [
        key.toLowerCase(),
        Array.isArray(value) ? value.map(String) : String(value),
      ]),
    );
    const tool = this.tools.find((each) => each.getId() === name);
    if (tool === undefined) {
      const names = this.tools.map((each) => each.getId());
      throw new Error(
        `The MCP listener '${this.id}' has no tool '${String(name)}'. Its tools: ${names.length === 0 ? 'none' : names.join(', ')}`,
      );
    }
    const request: McpRequest = { method: 'POST', path: this.config.path ?? '/mcp', headers };
    return context.execute({ values: { request }, session: this.session }, (execution) =>
      this.current.run(execution, async (): Promise<McpReply> => {
        const { content, structuredContent, isError } = await this.inSpan(
          'tools/call',
          name as string,
          undefined,
          tool,
          (span) => {
            // In the listener's span, as the call is: it is the call's event.
            if (execution.sessionError !== undefined) {
              this.events.emit('session.unmapped', { error: execution.sessionError });
            }
            return this.call(tool, args, context, undefined, span);
          },
        );
        return {
          content,
          ...(isRecord(structuredContent) ? { structuredContent } : {}),
          ...(isError === undefined ? {} : { isError }),
        };
      }),
    );
  }

  // One MCP server for one request, as the SDK's stateless serving asks for:
  // it lists the tools, and calls them in the request's execution. The
  // low-level server is used, since the tools' schemas are JSON Schemas that
  // Tessere checks itself, when the workflow runs (WF-002).
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- the high-level McpServer checks arguments itself
  private serverFor(context: ListenerContext): Server {
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- the high-level McpServer checks arguments itself
    const server = new Server({ name: this.id, version: '1.0.0' }, { capabilities: { tools: {} } });
    const byName = new Map(this.tools.map((tool) => [tool.getId(), tool]));

    server.setRequestHandler('tools/list', (request) =>
      this.inSpan('tools/list', undefined, request.params?._meta, undefined, async () => {
        const values = this.current.getStore()?.values() ?? { config: context.config };
        const tools = [];
        for (const tool of this.tools) {
          tools.push(tool.definition(await tool.getBound(values)));
        }
        return { tools } as never;
      }),
    );

    server.setRequestHandler('tools/call', (request, ctx) => {
      const { name, arguments: args = {}, _meta: meta } = request.params;
      const tool = byName.get(name);
      return this.inSpan('tools/call', name, meta, tool, (span) => {
        if (tool === undefined) {
          this.events.emit('tool.rejected', { tool: name, reason: 'unknown' });
          throw new ProtocolError(ProtocolErrorCode.InvalidParams, `There is no tool '${name}'`);
        }
        const token = meta?.progressToken;
        return this.call(
          tool,
          args,
          context,
          token === undefined ? undefined : { token, notify: ctx.mcpReq.notify },
          span,
        );
      });
    });
    return server;
  }

  // Handles one MCP request in a server span, named for the listener as the
  // script writes it, `McpListener(assistant)` (OBS-011), with the attributes
  // of MCP's conventions, `mcp.method.name` and `gen_ai.tool.name`, which
  // their name for it, `tools/call find-orders`, is made of (OBS-003). A
  // tool's run is its child, which the workflow or agent names: the tool has
  // no span of its own. It continues the trace its client sent in the
  // request's `_meta` (SEP-414), or else in the headers of the HTTP request.
  // A request that fails, or a tool whose workflow fails, fails the span; a
  // client's arguments that are refused don't, since the fault is the
  // client's, but refuse it (OBS-014). Once the request is answered, the span
  // gets the values of the listener's traced map, and of the tool's, which
  // has no span of its own (OBS-013), and what it captures of `requests`.
  private async inSpan<T>(
    method: 'tools/call' | 'tools/list',
    tool: string | undefined,
    meta: Readonly<Record<string, unknown>> | undefined,
    called: McpTool | undefined,
    fn: (span: ISpan) => Promise<T>,
  ): Promise<T> {
    // While telemetry is off, nothing is built for it (OBS-006).
    if (!this.telemetry.enabled) {
      return fn(NOOP_SPAN);
    }
    const execution = this.current.getStore();
    const headers = (execution?.values().request as McpRequest | undefined)?.headers ?? {};
    const parent = this.telemetry.extract(carrierOf(meta)) ?? this.telemetry.extract(headers);
    const attributes = { 'mcp.method.name': method, 'gen_ai.tool.name': tool };
    const named = (this.named ??= blockSpan(this.getType(), this.id, { source: this.source }));
    const start = performance.now();
    // What failed the span, if anything did, for the duration's error.type:
    // what the request threw, or what failed the tool, which it answers with.
    let failure: unknown;
    try {
      return await this.telemetry.span(
        named.name,
        // The session's values go on the span only, never on the duration
        // (OBS-009).
        {
          kind: 'server',
          parent,
          attributes: { ...named.attributes, ...attributes, ...sessionAttributes(execution?.session, this.traced) },
        },
        async (span) => {
          this.capturing(span, execution);
          const tracked: ISpan = {
            setAttributes: (given) => {
              span.setAttributes(given);
            },
            setName: (name) => {
              span.setName(name);
            },
            fail: (error) => {
              failure = error;
              span.fail(error);
            },
            end: (time) => {
              span.end(time);
            },
            run: (run) => span.run(run),
            isRecording: () => span.isRecording(),
            capture: (kind, values) => {
              capture(span, kind, values);
            },
            traced: (values) => {
              traced(span, values);
            },
            refuse: () => {
              refuse(span);
            },
          };
          try {
            return await fn(tracked);
          } catch (error) {
            failure = error;
            throw error;
          } finally {
            await this.trace(span, execution, called);
          }
        },
      );
    } finally {
      this.durations.record(since(start), {
        ...attributes,
        'error.type': failure === undefined ? undefined : errorType(failure),
      });
    }
  }

  // Gives a request's span the values of the listener's traced map, from the
  // request as it came in, as its Session reads it, and `session`; then
  // those of the tool's map, if it was called, which has no span of its own,
  // in the scope of its `params`, without what `vars` would hold, so that
  // the tool's values win where both name one (OBS-013).
  private async trace(span: ISpan, execution: Execution | undefined, tool: McpTool | undefined): Promise<void> {
    if (!span.isRecording()) {
      return;
    }
    const values = execution?.values() ?? {};
    if (this.tracedMap !== undefined) {
      const named = (this.named ??= blockSpan(this.getType(), this.id, { source: this.source }));
      await this.tracedMaps.record(
        span,
        { key: this, type: this.getType(), id: this.id, name: named.name, traced: this.tracedMap },
        { config: values.config, session: values.session, request: values.request },
      );
    }
    const map = tool?.getTraced();
    if (tool !== undefined && map !== undefined) {
      const type = tool.getDebugType();
      await this.tracedMaps.record(
        span,
        { key: tool, type, id: tool.getId(), name: debugName(type, tool.getId(), { reference: true }), traced: map },
        { ...values, vars: undefined },
      );
    }
  }

  // Gives a call's span what it captures of `prompts` (OBS-014), which it
  // builds when it ends, if it qualifies: the client's arguments, as
  // `gen_ai.tool.call.arguments`, and, once the call completed, its result,
  // as `gen_ai.tool.call.result`, as OpenTelemetry's conventions for
  // generative AI name them, masked by the target's `Params` and `Result`
  // where they mark a value `sensitive`, a part of another shape whole
  // (OBS-015). A call that is refused or fails has no result. Nothing is
  // kept, nor any closure made, unless the span captures `prompts`.
  private capturingCall(
    span: ISpan,
    tool: McpTool,
    args: Readonly<Record<string, unknown>>,
  ): { result?: { readonly value: unknown } } | undefined {
    if (!captures(this.telemetry, 'prompts') || !span.isRecording()) {
      return undefined;
    }
    const answer: { result?: { readonly value: unknown } } = {};
    capture(span, 'prompts', () => ({
      'gen_ai.tool.call.arguments': tool.capturedArguments(args),
      'gen_ai.tool.call.result': answer.result === undefined ? undefined : tool.capturedResult(answer.result.value),
    }));
    return answer;
  }

  // Keeps what a request's span captures of `requests` (OBS-014), which it
  // builds when it ends, if it qualifies: the HTTP request's query, with
  // what holds credentials redacted, and its headers that the operator
  // names, never those of OBS-012. Nothing else: the SDK's transport writes
  // the response after the span ends, so the listener holds neither its
  // headers nor its body, and a tool call's arguments and result are
  // `prompts`' (`capturingCall`), and the tools a listing gives nobody's.
  // Nothing is kept, nor any closure made, unless the span captures
  // `requests`.
  private capturing(span: ISpan, execution: Execution | undefined): void {
    if (!captures(this.telemetry, 'requests') || !span.isRecording()) {
      return;
    }
    const query = execution === undefined ? undefined : this.queries.get(execution);
    const headers = (execution?.values().request as McpRequest | undefined)?.headers;
    capture(span, 'requests', () => ({
      'url.query': query === undefined ? undefined : redactedQuery(query),
      ...headerAttributes(this.telemetry, 'http.request.header.', headers),
    }));
  }

  // Calls one tool: its workflow or agent, through the runtime, with the
  // client's arguments and the parameters the script binds. Each call is a
  // debug frame of its own, at the tool, named as the script writes the
  // tool, a reference, `Workflow(@find-orders)`, as the span of its run is,
  // on a thread named after the request, and its result is the reply's
  // point, before it is sent (DBG-011).
  private async call(
    tool: McpTool,
    args: Record<string, unknown>,
    context: ListenerContext,
    progress: { token: ProgressToken; notify: (notification: Notification) => Promise<void> } | undefined,
    span: ISpan,
  ): Promise<CallToolResult> {
    const source = tool.getSource();
    const frame = {
      name: debugName(tool.getDebugType(), tool.getId(), { reference: true }),
      thread: `tools/call ${tool.getId()}`,
      source,
    };
    return this.debug.frame(frame, async () => {
      const { result, shown } = await this.callTool(tool, args, context, progress, span);
      if (this.debug.enabled) {
        await this.debug.point({ name: 'reply', source, values: { ...this.executionValues(), response: shown } });
      }
      return result;
    });
  }

  // What the debug points of a call expose of its execution (EXC-002): its
  // values, without the service's config, which the debugger shows beside
  // them.
  private executionValues(): Record<string, unknown> {
    const values = this.current.getStore()?.values() ?? {};
    return Object.fromEntries(Object.entries(values).filter(([name]) => name !== 'config'));
  }

  // A tool's call, and its result as the reply's debug point shows it: the
  // target's, masked where its Result marks it sensitive.
  private async callTool(
    tool: McpTool,
    args: Record<string, unknown>,
    context: ListenerContext,
    progress: { token: ProgressToken; notify: (notification: Notification) => Promise<void> } | undefined,
    span: ISpan,
  ): Promise<{ result: CallToolResult; shown: CallToolResult }> {
    const failed = (result: CallToolResult) => ({ result, shown: result });
    const start = performance.now();
    const name = tool.getId();
    const answer = this.capturingCall(span, tool, args);
    const values = this.current.getStore()?.values() ?? { config: context.config };
    let params: unknown;
    try {
      params = tool.paramsFor(args, await tool.getBound(values));
    } catch (error) {
      // A mapping of the script's that fails, or that gives no value for a
      // parameter it binds (DBG-011).
      if (this.debug.enabled) {
        await this.debug.point({
          name: 'failure',
          source: tool.getSource(),
          values: { ...this.executionValues(), ...tool.shownCall(args) },
          error,
        });
      }
      this.events.emit('tool.rejected', { tool: name, reason: 'mapping', problems: [messageOf(error)] });
      if (span.isRecording()) {
        span.setAttributes({ 'tessere.outcome': 'rejected' });
      }
      // A result with isError that is the client's fault refuses the span,
      // which captures as one that failed (OBS-014).
      refuse(span);
      return failed(errorOf('The arguments could not be mapped'));
    }
    // The call's point, which is its event's too: the call takes the event
    // (DBG-011). The run of what it calls has a frame of its own.
    if (this.debug.enabled) {
      await this.debug.point({
        name: 'call',
        source: tool.getSource(),
        values: { ...this.executionValues(), ...tool.shownCall(args, { value: params }) },
      });
    }
    // A client that asks for progress, on a tool that sends it, is told of
    // the run's events as notifications.
    const options = tool.getProgress();
    const executions = this.context;
    const channel =
      progress === undefined || options === undefined || executions === undefined
        ? undefined
        : new McpProgressChannel(
            name,
            options,
            () => this.current.getStore()?.values() ?? { config: context.config },
            progress.token,
            progress.notify,
            // A form fails in the run, whose span is current there: the
            // event is the listener's, in its own span (OBS-011).
            (form, event, error) => {
              span.run(() => {
                this.events.emit('progress.event.failed', { tool: name, form, event, error: messageOf(error) });
              });
            },
          );
    const run = () => context.workflowResolver(name, params as WorkflowRequest);
    try {
      const result = await (channel === undefined || executions === undefined
        ? run()
        : executions.withValue(PROGRESS, channel, run));
      await channel?.drained();
      this.events.emit('tool.completed', { tool: name, duration: since(start) });
      if (answer !== undefined) {
        answer.result = { value: result };
      }
      return { result: resultOf(result), shown: resultOf(this.debug.enabled ? tool.shownResult(result) : result) };
    } catch (error) {
      await channel?.drained();
      if (error instanceof WorkflowParamsError) {
        this.events.emit('tool.rejected', { tool: name, reason: 'parameters', problems: error.problems });
        if (span.isRecording()) {
          span.setAttributes({ 'tessere.outcome': 'rejected' });
        }
        refuse(span);
        return failed(errorOf('The arguments are not valid', error.problems));
      }
      this.events.emit('tool.failed', { tool: name, error: messageOf(error), duration: since(start) });
      span.fail(error);
      if (span.isRecording()) {
        span.setAttributes({ 'tessere.outcome': 'failed' });
      }
      return failed(errorOf('The tool failed'));
    }
  }
}
