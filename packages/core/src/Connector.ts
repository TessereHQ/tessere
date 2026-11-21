import type { Config } from '.';

export type ConnectorRequest = unknown;
export type ConnectorResponse = unknown;

export interface IConnector {
  getId(): string;
  getDescription(): string;
  getType(): string;
  getConfig(): Config;
  do(request: ConnectorRequest): Promise<ConnectorResponse>;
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
