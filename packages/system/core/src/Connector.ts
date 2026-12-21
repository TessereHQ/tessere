import type { Config } from '.';

/**
 * A connector's request, as code that calls any connector sees it, such as a
 * ConnectorStep. Each connector type takes a request of its own shape, which
 * it gives as `IConnector`'s first type argument (CORE-007).
 */
export type ConnectorRequest = unknown;

/**
 * A connector's response, as code that calls any connector sees it. Each
 * connector type gives a response of its own shape, which it gives as
 * `IConnector`'s second type argument (CORE-007).
 */
export type ConnectorResponse = unknown;

/**
 * A connector, which performs one operation against another system for each
 * call of `do`. A connector type implements it with its own request and
 * response, as `IConnector<HttpConnectorRequest, HttpConnectorResponse>`, and
 * is still an `IConnector`, whose request and response are `unknown`, to code
 * that calls any connector (CORE-007).
 *
 * @typeParam Request What it takes for one operation, such as what a step
 *   gives in its `options`.
 * @typeParam Response What it gives back, which a step stores.
 */
export interface IConnector<Request = ConnectorRequest, Response = ConnectorResponse> {
  getId(): string;
  getDescription(): string | undefined;
  getType(): string;
  getConfig(): Config;
  /**
   * Performs one operation. It is a method, not a property holding a
   * function, because TypeScript checks a method's parameters bivariantly:
   * that is what makes a connector with its own request an `IConnector`.
   */
  do(request: Request): Promise<Response>;
  /**
   * Releases what the connector holds, such as connections or sessions, when
   * the service stops (CONN-005). A connector that holds nothing leaves it
   * out.
   */
  close?(): Promise<void>;
}

export type ConnectorResolver = (id: string) => IConnector;

/**
 * A tool that another system offers, such as a tool of a remote MCP server,
 * as a tool provider describes it.
 */
export type ProvidedTool = {
  readonly name: string;
  readonly description?: string | undefined;
  /** What the tool takes, in JSON Schema: always an object. */
  readonly inputSchema: Readonly<Record<string, unknown>>;
  /** What the tool gives, in JSON Schema, when the system says. */
  readonly outputSchema?: Readonly<Record<string, unknown>> | undefined;
  /**
   * Whether the system says the tool changes nothing, or is safe to repeat.
   * These are the system's own claims, which nothing checks.
   */
  readonly readOnly?: boolean | undefined;
  readonly idempotent?: boolean | undefined;
};

/** What a provided tool gave. */
export type ProvidedToolResult = {
  /** The result as text for a model: its structured content as JSON, or else its text. */
  readonly output: string;
  /** Whether the tool reports that it failed. Its output then says why, for a model. */
  readonly isError: boolean;
  /** Its structured content, when it has any. */
  readonly structured?: unknown;
};

/**
 * A component that offers tools of another system, such as a connector to an
 * MCP server, so that agents can use them without knowing the protocol.
 *
 * An agent records no span of its own for a tool it calls: the provider's
 * call is the tool's span. So a provider puts the attributes the agent gives
 * under `TOOL_CALL` on its call's span, its own winning where both name one,
 * and runs what it calls with `{}` under the key (CORE-054).
 */
export interface IToolProvider {
  /** The tools the system offers. A provider may keep the list for a time. */
  listTools(signal?: AbortSignal): Promise<readonly ProvidedTool[]>;
  /** Calls one of the tools with its arguments. */
  callTool(name: string, args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<ProvidedToolResult>;
}

/** Whether a value, such as a connector, is a tool provider. */
export function isToolProvider(value: unknown): value is IToolProvider {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Partial<Record<keyof IToolProvider, unknown>>;
  return typeof candidate.listTools === 'function' && typeof candidate.callTool === 'function';
}
