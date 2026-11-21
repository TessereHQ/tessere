import { describe, expect, it } from '@jest/globals';
import type { IToolProvider, ProvidedTool } from '@tessere/core';
import { ConnectorTools } from './ConnectorTools';

function provider(tools: ProvidedTool[]): IToolProvider {
  return {
    listTools: () => Promise.resolve(tools),
    callTool: (name, args) => Promise.resolve({ output: JSON.stringify({ name, args }), isError: false }),
  };
}

const listed: ProvidedTool[] = [
  { name: 'search', description: 'Searches', inputSchema: { type: 'object' } },
  { name: 'get', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } },
];

describe('ConnectorTools', () => {
  it('refuses a connector that provides no tools', () => {
    expect(() => new ConnectorTools('http', { do: () => undefined }, undefined, undefined)).toThrow(
      "The connector 'http' does not provide tools, so it cannot be one of an agent's tools",
    );
  });

  it('refuses a prefix that would make names providers do not allow', () => {
    expect(() => new ConnectorTools('github', provider(listed), undefined, 'gh.')).toThrow(
      "The prefix of the tools of the connector 'github' can only hold letters, digits, _ and -",
    );
  });

  it('gives every listed tool, in the order of include when it is given', async () => {
    expect(
      (await new ConnectorTools('github', provider(listed), undefined, undefined).tools()).map((t) => t.remote),
    ).toEqual(['search', 'get']);
    const chosen = await new ConnectorTools('github', provider(listed), ['get', 'search'], 'gh_').tools();
    expect(chosen).toEqual([
      {
        remote: 'get',
        definition: {
          name: 'gh_get',
          description: '',
          inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
        },
      },
      { remote: 'search', definition: { name: 'gh_search', description: 'Searches', inputSchema: { type: 'object' } } },
    ]);
  });

  it('refuses a tool whose name, with the prefix, is not one providers allow', async () => {
    const long = new ConnectorTools(
      'github',
      provider([{ name: 'x'.repeat(60), inputSchema: {} }]),
      undefined,
      'github_',
    );
    await expect(long.tools()).rejects.toThrow('needs a name of at most 64 letters, digits, _ and -');
    const dotted = new ConnectorTools(
      'github',
      provider([{ name: 'repo.get', inputSchema: {} }]),
      undefined,
      undefined,
    );
    await expect(dotted.tools()).rejects.toThrow("The tool 'repo.get' of the connector 'github'");
  });

  it('calls a tool by its own name', async () => {
    const tools = new ConnectorTools('github', provider(listed), undefined, 'gh_');
    expect(tools.getId()).toBe('github');
    expect(await tools.call('get', { id: '1' })).toEqual({
      output: '{"name":"get","args":{"id":"1"}}',
      isError: false,
    });
  });
});
