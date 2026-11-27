import { describe, expect, it } from '@jest/globals';
import type { IWorkflow, Schema } from '@tessere/core';
import { ToolCall } from './ToolCall';

function workflow(params: Schema | undefined, description?: string): IWorkflow {
  return {
    getId: () => 'find-orders',
    getDescription: () => description,
    getSignature: () => ({ id: 'find-orders', description, params }),
    run: () => Promise.resolve(null),
  };
}

const orders: Schema = {
  type: 'object',
  properties: [
    { name: 'customerId', schema: { type: 'string' }, required: true },
    { name: 'status', schema: { type: 'string' }, required: true },
  ],
};

describe('ToolCall', () => {
  it('describes its workflow as a tool, without the parameters the script binds', async () => {
    const call = new ToolCall('find-orders', workflow(orders, 'Lists orders'), undefined, {
      resolve: (context) => Promise.resolve({ customerId: (context.params as { id: string }).id }),
    });
    const bound = await call.getBound({ params: { id: 'c1' } });
    expect(bound).toEqual({ customerId: 'c1' });
    expect(call.definition(bound)).toEqual({
      name: 'find-orders',
      description: 'Lists orders',
      inputSchema: {
        type: 'object',
        properties: { status: { type: 'string' } },
        required: ['status'],
        additionalProperties: false,
      },
    });
    expect(call.paramsFor({ status: 'open', customerId: 'someone else' }, bound)).toEqual({
      status: 'open',
      customerId: 'c1',
    });
    expect(call.getId()).toBe('find-orders');
  });

  it('keeps a parameter bound that the script gives no value, and cannot be called then', async () => {
    const call = new ToolCall('find-orders', workflow(orders, 'Lists orders'), undefined, {
      resolve: (context) => Promise.resolve({ customerId: (context.params as { id?: string }).id }),
    });
    // The agent was not given the id the script binds the customer to.
    const bound = await call.getBound({ params: {} });
    expect(Object.keys(bound)).toEqual(['customerId']);
    // The model does not see the parameter, so it cannot choose a customer.
    expect(call.definition(bound).inputSchema).toEqual({
      type: 'object',
      properties: { status: { type: 'string' } },
      required: ['status'],
      additionalProperties: false,
    });
    // And a value it gives all the same is not used: the tool does not run.
    expect(() => call.paramsFor({ status: 'open', customerId: 'someone else' }, bound)).toThrow(
      "The params of the tool 'find-orders' give no value for 'customerId'",
    );
  });

  it('replaces the description, and takes no parameters for a workflow without Params', async () => {
    const call = new ToolCall('find-orders', workflow(undefined), 'Call it for orders', undefined);
    expect(await call.getBound({})).toEqual({});
    expect(call.definition({})).toEqual({
      name: 'find-orders',
      description: 'Call it for orders',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    });
  });

  it("wraps parameters that aren't an object in a value", () => {
    const call = new ToolCall('find-orders', workflow({ type: 'string' }), undefined, undefined);
    expect(call.isWrapped()).toBe(true);
    expect(call.definition({}).inputSchema).toEqual({
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
      additionalProperties: false,
    });
    expect(call.paramsFor({ value: 'abc' }, {})).toBe('abc');
  });

  it('refuses bound parameters that are not an object', async () => {
    const call = new ToolCall('find-orders', workflow(orders), undefined, { resolve: () => Promise.resolve('x') });
    await expect(call.getBound({})).rejects.toThrow("The params of the tool 'find-orders' must give an object");
  });
});
