import { describe, expect, it } from '@jest/globals';
import type { IWorkflow } from '@tessere/core';
import { Handler, Service } from '.';

function workflow(id: string): IWorkflow {
  return {
    getId: () => id,
    getDescription: () => undefined,
    getSignature: () => ({ id }),
    run: () => Promise.resolve(id),
  };
}

describe('Service', () => {
  it('holds what the script configures, with defaults for what it leaves out', () => {
    const service = new Service(
      { name: 'Name', description: 'About', version: '1.0.0', authors: [{ name: 'Ada' }], license: 'MIT' },
      { getValues: () => ({ key: 'value' }) },
    );
    expect(service.getName()).toBe('Name');
    expect(service.getDescription()).toBe('About');
    expect(service.getVersion()).toBe('1.0.0');
    expect(service.getAuthors()).toEqual([{ name: 'Ada' }]);
    expect(service.getLicense()).toBe('MIT');
    expect(service.getConfig()).toEqual({ key: 'value' });

    const bare = new Service({ name: 'Bare' });
    bare.setLogger(undefined);
    bare.setModels(undefined);
    bare.setConnectors(undefined);
    bare.setWorkflows(undefined);
    bare.setAgents(undefined);
    bare.setListeners(undefined);
    expect([bare.getDescription(), bare.getVersion(), bare.getLicense()]).toEqual([undefined, undefined, undefined]);
    expect(bare.getAuthors()).toEqual([]);
    expect(bare.getConfig()).toEqual({});
    expect(bare.getLogger()).toBeUndefined();
    expect([
      bare.getModels(),
      bare.getConnectors(),
      bare.getWorkflows(),
      bare.getAgents(),
      bare.getListeners(),
    ]).toEqual([[], [], [], [], []]);
  });

  it('finds a workflow or an agent by its id', () => {
    const service = new Service({ name: 'Name' });
    const greet = workflow('greet');
    const assistant = workflow('assistant');
    const model = { id: 'claude' };
    service.setWorkflows([greet]);
    service.setAgents([assistant]);
    service.setModels([model]);
    expect(service.getWorkflow('greet')).toBe(greet);
    expect(service.getWorkflow('assistant')).toBe(assistant);
    expect(service.getAgents()).toEqual([assistant]);
    expect(service.getModels()).toEqual([model]);
    expect(() => service.getWorkflow('nope')).toThrow("The service has no workflow or agent 'nope'");
  });
});

describe('Handler', () => {
  it('calls exactly one workflow or agent, with its parameters', async () => {
    const calls = new Handler(workflow('greet'), undefined, { resolve: (context) => Promise.resolve(context.request) });
    expect(calls.kind).toBe('workflow');
    expect(calls.getWorkflowId()).toBe('greet');
    expect(await calls.getParams({ request: { name: 'Ada' } })).toEqual({ name: 'Ada' });

    const asks = new Handler(undefined, workflow('assistant'), undefined);
    expect(asks.kind).toBe('agent');
    expect(asks.getWorkflowId()).toBe('assistant');
    expect(await asks.getParams({})).toEqual({});

    expect(() => new Handler(undefined, undefined, undefined)).toThrow('A handler calls exactly one workflow or agent');
    expect(() => new Handler(workflow('a'), workflow('b'), undefined)).toThrow(
      'A handler calls exactly one workflow or agent',
    );
  });
});
