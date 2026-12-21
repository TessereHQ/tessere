import type { DebugFrame, IToolProvider, ProvidedToolResult, SourceLocation } from '@tessere/core';
import { debugName, isToolProvider } from '@tessere/core';
import type { ToolDefinition } from './Model';

// The names providers allow for a tool (ToolDefinition), and what a prefix
// may hold so that it keeps them so.
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const PREFIX = /^[a-zA-Z0-9_-]*$/;

/** One tool of a connector, as a run of an agent offers it to the model. */
export type ConnectorTool = {
  /** The tool's name on the connector's system. */
  readonly remote: string;
  /** The tool as the model sees it, with the prefix before its name. */
  readonly definition: ToolDefinition;
};

/**
 * The tools of a connector that is a tool provider, such as an MCP
 * connector, as one of an agent's tools: the script type `Agent/Connector`,
 * written `Connector(@id)` in its `Tools`. The agent lists them for each run,
 * from what the provider gives, and the model calls them by name.
 */
export class ConnectorTools {
  private readonly provider: IToolProvider;
  private readonly prefix: string;
  private readonly connectorType: string;
  private readonly frame: DebugFrame;

  /**
   * @param id The id of the connector.
   * @param target The connector, which the block's id refers to
   *   (`$target`). It must be a tool provider.
   * @param include The names of the tools to offer, as the connector's
   *   system names them. Undefined for all of them.
   * @param prefix Put before the name of each tool the model sees, so that
   *   tools of different systems keep apart, such as `gh_`. Undefined for
   *   none.
   * @param source Where the entry is written in the agent's `Tools`, which
   *   the debug points of its tools' calls are at (`$source`).
   * @throws Error if the connector does not provide tools, or the prefix is
   *   not letters, digits, `_` and `-`.
   */
  constructor(
    private readonly id: string,
    target: unknown,
    private readonly include: readonly string[] | undefined,
    prefix: string | undefined,
    private readonly source?: SourceLocation,
  ) {
    if (!isToolProvider(target)) {
      throw new Error(`The connector '${id}' does not provide tools, so it cannot be one of an agent's tools`);
    }
    if (prefix !== undefined && !PREFIX.test(prefix)) {
      throw new Error(`The prefix of the tools of the connector '${id}' can only hold letters, digits, _ and -`);
    }
    this.provider = target;
    this.prefix = prefix ?? '';
    // The frame of a call, named after the connector as the script reaches
    // it, through a reference, such as `McpConnector(@github)`, as a
    // connector step's call is.
    const { getType } = target as { getType?: unknown };
    this.connectorType = typeof getType === 'function' ? String(getType.call(target)) : 'Connector';
    this.frame = { name: debugName(this.connectorType, id, { reference: true }), source };
  }

  getId(): string {
    return this.id;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  /**
   * The connector's type as scripts write it, such as `McpConnector`, which
   * names the frame of a call of one of its tools, and the span an agent
   * records for a call that fails before it goes out. `Connector` for a
   * connector that gives no type.
   */
  getConnectorType(): string {
    return this.connectorType;
  }

  /** The debug frame of a call of one of its tools, at the entry, named after the connector (DBG-011). */
  callFrame(): DebugFrame {
    return this.frame;
  }

  /**
   * The tools to offer, from what the connector lists.
   *
   * @throws Error if the listing fails, a tool in `include` is not listed,
   *   or a tool's name, with the prefix, is not one providers allow.
   */
  async tools(signal?: AbortSignal): Promise<readonly ConnectorTool[]> {
    const listed = await this.provider.listTools(signal);
    const byName = new Map(listed.map((tool) => [tool.name, tool]));
    const chosen =
      this.include === undefined
        ? listed
        : this.include.map((name) => {
            const tool = byName.get(name);
            if (tool === undefined) {
              throw new Error(`The connector '${this.id}' has no tool '${name}'`);
            }
            return tool;
          });
    return chosen.map((tool) => {
      const name = `${this.prefix}${tool.name}`;
      if (!TOOL_NAME.test(name)) {
        throw new Error(
          `The tool '${name}' of the connector '${this.id}' needs a name of at most 64 letters, digits, _ and -`,
        );
      }
      return {
        remote: tool.name,
        definition: { name, description: tool.description ?? '', inputSchema: tool.inputSchema },
      };
    });
  }

  /** Calls one of the tools, by its name on the connector's system. */
  call(remote: string, args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<ProvidedToolResult> {
    return this.provider.callTool(remote, args, signal);
  }
}
