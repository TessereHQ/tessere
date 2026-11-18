import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type {
  Config,
  Execution,
  IEventEmitter,
  ILogger,
  IListener,
  IResolver,
  ListenerContext,
  WorkflowRequest,
} from '@tessere/core';
import { WorkflowParamsError } from '@tessere/core';
import { createMcpHandler, ProtocolError, ProtocolErrorCode, Server } from '@modelcontextprotocol/server';
import type { CallToolResult, McpHttpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { NodeIncomingMessageLike } from '@modelcontextprotocol/node';
import type { McpTool } from './Tool';

/** An `McpListener`'s `Config` (LMCP-001). */
export type McpListenerConfig = Config & {
  port: number;
  /** The address to listen on. `0.0.0.0` if not given. */
  host?: string;
  /** The path MCP requests are sent to. `/mcp` if not given. */
  path?: string;
  /** Milliseconds to let requests in flight finish when the service stops. 10000 if not given. */
  drainTimeout?: number;
};

/** An MCP request as expressions read it, as `request`: its method, path and headers. */
export type McpRequest = {
  method: string;
  path: string;
  headers: Readonly<Record<string, string | string[] | undefined>>;
};

/** The events an MCP listener emits (LMCP-006). */
export type McpListenerEvent = 'session.unmapped' | 'tool.completed' | 'tool.rejected' | 'tool.failed';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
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
function errorOf(error: string, problems?: readonly string[]): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(problems === undefined ? { error } : { error, problems }) }],
    isError: true,
  };
}

/**
 * Lets agents elsewhere, such as Claude or ChatGPT, use a project's workflows
 * and agents as tools, over the Model Context Protocol's Streamable HTTP
 * transport (LMCP-001): the script type `McpListener`. Each request is handled
 * in an execution of its own (LSN-007), with the request as `request`.
 */
export class McpListener implements IListener {
  private tools: readonly McpTool[] = [];
  private server: HttpServer | undefined;
  private handler: McpHttpHandler | undefined;
  private readonly sockets = new Set<Socket>();
  // The execution of the request being handled, which the MCP server's
  // handlers run in.
  private readonly current = new AsyncLocalStorage<Execution>();

  /**
   * @param session The session mapping (EXC-004). Undefined for none.
   * @param logger The system log, for faults the script did not cause.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    private readonly config: McpListenerConfig,
    private readonly session: IResolver | undefined,
    private readonly logger: ILogger,
    private readonly events: IEventEmitter<McpListenerEvent>,
  ) {}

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

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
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
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', (error) => {
        reject(
          new Error(`The MCP listener '${this.id}' cannot listen on ${host}:${this.config.port}: ${messageOf(error)}`),
        );
      });
      server.listen(this.config.port, host, () => {
        resolve();
      });
    });
    this.server = server;
    this.logger.info('The MCP listener started', { listener: this.id, host, port: this.getPort(), path });
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (server === undefined) {
      return;
    }
    this.server = undefined;
    const closed = new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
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
        connections: this.sockets.size,
      });
      for (const socket of this.sockets) {
        socket.destroy();
      }
      await closed;
    }
    await this.handler?.close();
    this.handler = undefined;
    this.logger.info('The MCP listener stopped', { listener: this.id });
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

    server.setRequestHandler('tools/list', async () => {
      const values = this.current.getStore()?.values() ?? { config: context.config };
      const tools = [];
      for (const tool of this.tools) {
        tools.push(tool.definition(await tool.getBound(values)));
      }
      return { tools } as never;
    });

    server.setRequestHandler('tools/call', async (request) => {
      const { name, arguments: args = {} } = request.params;
      const tool = byName.get(name);
      if (tool === undefined) {
        this.events.emit('tool.rejected', { tool: name, reason: 'unknown' });
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, `There is no tool '${name}'`);
      }
      return this.call(tool, args, context);
    });
    return server;
  }

  // Calls one tool: its workflow or agent, through the framework, with the
  // client's arguments and the parameters the script binds.
  private async call(tool: McpTool, args: Record<string, unknown>, context: ListenerContext): Promise<CallToolResult> {
    const start = performance.now();
    const name = tool.getId();
    const values = this.current.getStore()?.values() ?? { config: context.config };
    let params: unknown;
    try {
      params = tool.paramsFor(args, await tool.getBound(values));
    } catch (error) {
      this.events.emit('tool.rejected', { tool: name, reason: 'mapping', problems: [messageOf(error)] });
      return errorOf('The arguments could not be mapped');
    }
    try {
      const result = await context.workflowResolver(name, params as WorkflowRequest);
      this.events.emit('tool.completed', { tool: name, duration: since(start) });
      return resultOf(result);
    } catch (error) {
      if (error instanceof WorkflowParamsError) {
        this.events.emit('tool.rejected', { tool: name, reason: 'parameters', problems: error.problems });
        return errorOf('The arguments are not valid', error.problems);
      }
      this.events.emit('tool.failed', { tool: name, error: messageOf(error), duration: since(start) });
      return errorOf('The tool failed');
    }
  }
}
