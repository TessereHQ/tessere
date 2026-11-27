import { describe, expect, it } from '@jest/globals';
import type { IWorkflow, Schema } from '@tessere/core';
import { McpTool } from './Tool';

function workflow(params: Schema | undefined, result?: Schema, description?: string): IWorkflow {
  return {
    getId: () => 'w',
    getDescription: () => description,
    getSignature: () => ({ id: 'w', description, params, result }),
    run: () => Promise.resolve(null),
  };
}

describe('McpTool', () => {
  it('lists a workflow without Params as taking no arguments, with its own description or none', async () => {
    const tool = new McpTool('w', workflow(undefined), undefined, undefined);
    expect(await tool.getBound({})).toEqual({});
    expect(tool.definition({})).toEqual({
      name: 'w',
      description: '',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    });
    expect(
      new McpTool('w', workflow(undefined, undefined, 'Does w'), undefined, undefined).definition({}),
    ).toMatchObject({
      description: 'Does w',
    });
  });

  it('leaves out bound parameters from an object without required ones, and gives no output for other results', () => {
    const tool = new McpTool(
      'w',
      workflow(
        {
          type: 'object',
          properties: [
            { name: 'a', schema: { type: 'any' } },
            { name: 'b', schema: { type: 'any' } },
          ],
        },
        { type: 'string' },
      ),
      'Replaced',
      undefined,
    );
    expect(tool.definition({ a: 1 })).toEqual({
      name: 'w',
      description: 'Replaced',
      inputSchema: { type: 'object', properties: { b: {} }, additionalProperties: false },
    });
    expect(tool.paramsFor({ a: 2, b: 3 }, { a: 1 })).toEqual({ a: 1, b: 3 });
  });

  it('keeps a parameter bound that the script gives no value, and cannot be called then', async () => {
    const tool = new McpTool(
      'w',
      workflow({
        type: 'object',
        properties: [
          { name: 'a', schema: { type: 'any' }, required: true },
          { name: 'b', schema: { type: 'any' } },
        ],
      }),
      undefined,
      { resolve: () => Promise.resolve({ a: undefined }) },
    );
    const bound = await tool.getBound({});
    expect(Object.keys(bound)).toEqual(['a']);
    // A client does not see the parameter, and a value it gives all the same
    // is not used.
    expect(tool.definition(bound).inputSchema).toEqual({
      type: 'object',
      properties: { b: {} },
      additionalProperties: false,
    });
    expect(() => tool.paramsFor({ a: 'chosen', b: 1 }, bound)).toThrow(
      "The params of the tool 'w' give no value for 'a'",
    );
  });

  it('wraps parameters that are not an object in a value', async () => {
    const tool = new McpTool('w', workflow({ type: 'string' }), undefined, undefined);
    expect(await tool.getBound({})).toEqual({});
    expect(tool.definition({}).inputSchema).toEqual({
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
      additionalProperties: false,
    });
    expect(tool.paramsFor({ value: 'x' }, {})).toBe('x');
  });
});
