import { describe, expect, it } from '@jest/globals';
import type { ServiceModelNode, ServiceModelValue } from '@tessere/core';
import { planTests } from './Plan';

function node(
  type: string,
  kind: string,
  id: string | undefined,
  attributes: Record<string, ServiceModelValue> = {},
  children: Record<string, ServiceModelNode | ServiceModelNode[]> = {},
): ServiceModelNode {
  return { type, kind, ...(id === undefined ? {} : { id }), attributes, children };
}

// A block written Type(@id), which refers to a definition.
function referring(
  type: string,
  kind: string,
  target: ServiceModelNode,
  attributes = {},
  children = {},
): ServiceModelNode {
  return {
    ...node(type, kind, target.id, attributes, children),
    target: { $__value__: 'reference', id: target.id ?? '', target },
  };
}

const api = node('HttpConnector', 'connector', 'api');
const db = node('PostgresConnector', 'connector', 'db');
const claude = node('AnthropicModel', 'model', 'claude');
const logger = node('Logger', 'logger', undefined);
const listener = node('HttpListener', 'listener', 'web');
const workflow = node(
  'Workflow',
  'workflow',
  'cost',
  {},
  {
    Steps: [
      node('ConnectorStep', 'step', 'price'),
      node('BundleStep', 'step', 'bundle', {}, { Steps: [node('DataStep', 'step', 'inner')] }),
    ],
  },
);
const agent = node('Agent', 'agent', 'assistant');

function modelWith(suite: ServiceModelNode): ServiceModelNode {
  return node(
    'Service',
    'service',
    undefined,
    { name: 'Shop' },
    {
      Logger: logger,
      Connectors: [api, db],
      Models: [claude],
      Listeners: [listener],
      Workflows: [workflow],
      Agents: [agent],
      TestSuite: suite,
    },
  );
}

describe('planTests', () => {
  const sharedMock = referring('TestSuite/Mocks/Connector', 'mock', api);
  const ownMock = referring('TestSuite/Mocks/Connector', 'mock', api, { tools: [] });
  const workflowMock = referring('TestSuite/Mocks/Workflow', 'mock', workflow);
  const first = node(
    'TestSuite/Test',
    'test',
    'first',
    { description: 'The first', env: { MODE: 'ONE' } },
    {
      Workflow: referring('TestSuite/Test/Workflow', 'call', workflow),
    },
  );
  const second = node(
    'TestSuite/Test',
    'test',
    'second',
    {},
    {
      Mocks: node('TestSuite/Mocks', 'mock', undefined, {}, { Definitions: [ownMock, workflowMock] }),
      Agent: referring('TestSuite/Test/Agent', 'call', agent),
    },
  );
  const suite = node(
    'TestSuite',
    'suite',
    undefined,
    { env: { MODE: 'TEST', SECRET: 'x', COUNT: 3 } },
    {
      Mocks: node('TestSuite/Mocks', 'mock', undefined, {}, { Definitions: [sharedMock] }),
      Tests: [first, second],
    },
  );
  const plan = planTests(modelWith(suite), 'TestSuite');

  it('takes the test file out of the service, and finds its workflows and agents by id', () => {
    expect(Object.keys(plan.service.children)).not.toContain('TestSuite');
    expect(plan.service.attributes).toEqual({ name: 'Shop' });
    expect(plan.suite).toBe(suite);
    expect([...plan.workflows.keys()]).toEqual(['cost', 'assistant']);
  });

  it("gives each test the file's environment, with its own values in place, of strings only", () => {
    const [one, two] = plan.tests;
    expect(one?.env).toEqual({ MODE: 'ONE', SECRET: 'x' });
    expect(two?.env).toEqual({ MODE: 'TEST', SECRET: 'x' });
    expect(one?.process).toEqual({});
    expect(one).toMatchObject({ id: 'first', description: 'The first', node: first, problems: [] });
    expect(two?.description).toBeUndefined();
  });

  it("puts the file's mocks in place, merged with a test's own for the same definition", () => {
    const [one, two] = plan.tests;
    expect(one?.substitutes.get(api)).toBe(sharedMock);
    const merged = two?.substitutes.get(api);
    expect(merged).toMatchObject({ type: 'TestSuite/Mocks/Connector', id: 'api', attributes: { tools: [] } });
    expect(merged?.target?.target).toBe(api);
    expect(two?.substitutes.get(workflow)).toBe(workflowMock);
    expect(one?.substitutes.has(workflow)).toBe(false);
    expect(merged === undefined ? undefined : two?.replaced.get(merged)).toBe(api);
    expect(one?.suites).toEqual([]);
  });

  it('replaces every other connector and model by one that refuses, and the Logger by the log of a test', () => {
    const [one] = plan.tests;
    expect(one?.substitutes.get(db)).toEqual({
      type: 'TestSuite/Mocks/Connector',
      kind: 'mock',
      id: 'db',
      attributes: {},
      children: {},
    });
    expect(one?.substitutes.get(claude)).toEqual({
      type: 'TestSuite/Mocks/Model',
      kind: 'mock',
      id: 'claude',
      attributes: {},
      children: {},
    });
    expect(one?.substitutes.get(logger)).toEqual({
      type: 'TestSuite/Log',
      kind: 'logger',
      attributes: {},
      children: {},
    });
    expect(one?.substitutes.has(listener)).toBe(false);
    expect(one?.mocks.map(({ type, id }) => `${type} ${id ?? ''}`)).toEqual([
      'TestSuite/Mocks/Connector api',
      'TestSuite/Mocks/Connector db',
      'TestSuite/Mocks/Model claude',
    ]);
  });

  it('finds steps its workflow does not have, at any depth, and a state, an item or an index without a step', () => {
    const step = (attributes: Record<string, ServiceModelValue>) =>
      planTests(
        modelWith(
          node(
            'TestSuite',
            'suite',
            undefined,
            {},
            {
              Tests: [
                node(
                  'TestSuite/Test',
                  'test',
                  't',
                  {},
                  { Workflow: referring('TestSuite/Test/Workflow', 'call', workflow, attributes) },
                ),
              ],
            },
          ),
        ),
        'TestSuite',
      ).tests[0]?.problems;
    expect(step({ step: 'inner', state: { price: 1 } })).toEqual([]);
    expect(step({ step: 'missing' })).toEqual(["@cost has no step 'missing'. Its steps: price, bundle, inner"]);
    expect(step({ step: 'inner', state: { other: 1 } })).toEqual([
      "state gives 'other', which is not a step of @cost. Its steps: price, bundle, inner",
    ]);
    expect(step({ state: {} })).toEqual([
      'state is the state before a step, so it needs step: one of price, bundle, inner',
    ]);
    expect(step({ step: 'inner', item: { id: 1 }, index: 2 })).toEqual([]);
    expect(step({ item: null, index: 2 })).toEqual([
      'item is what a step inside a CollectionStep reads, so it needs step: one of price, bundle, inner',
      'index is what a step inside a CollectionStep reads, so it needs step: one of price, bundle, inner',
    ]);
  });

  it('finds checks without matchers, and patterns that are not regular expressions', () => {
    const checks = (...given: Record<string, ServiceModelValue>[]) =>
      planTests(
        modelWith(
          node(
            'TestSuite',
            'suite',
            undefined,
            {},
            {
              Tests: [
                node(
                  'TestSuite/Test',
                  'test',
                  't',
                  {},
                  {
                    Agent: referring('TestSuite/Test/Agent', 'call', agent),
                    Expect: node(
                      'TestSuite/Test/Expect',
                      'test',
                      undefined,
                      {},
                      {
                        Checks: given.map((attributes, index) =>
                          node('TestSuite/Test/Expect/Check', 'test', index === 0 ? 'first' : undefined, attributes),
                        ),
                      },
                    ),
                  },
                ),
              ],
            },
          ),
        ),
        'TestSuite',
      ).tests[0]?.problems;
    expect(checks({ value: 1, matches: 'a+', not: { matches: 'b' } })).toEqual([]);
    expect(checks({ value: 1, tolerance: 1 }, { value: 1, matches: '(' })).toEqual([
      'Check first gives no matcher, so it checks nothing',
      expect.stringContaining("Check 2's matches is not a regular expression"),
    ]);
    expect(checks({ value: 1, not: { matches: '[' } })?.[0]).toContain(
      "Check first's matches is not a regular expression",
    );
  });

  it('refuses a model without a test file', () => {
    expect(() => planTests(node('Service', 'service', undefined), 'TestSuite')).toThrow(
      'The script holds no TestSuite',
    );
  });
});

describe("planTests of an app's commands (APP-017)", () => {
  const config = node('Config', 'config', undefined, { region: 'eu' });
  const json = node('App/Option', 'parameter', 'json');
  const failed = node('App/Output', 'output', 'failed');
  const quote = node('App/Command', 'command', 'quote');
  const help = node('App/Command', 'command', 'help');
  const ofCommand = node(
    'TestSuite/Test',
    'test',
    'quotes',
    {},
    { Command: referring('TestSuite/Test/Command', 'call', quote) },
  );
  const ofWorkflow = node(
    'TestSuite/Test',
    'test',
    'costs',
    {},
    { Workflow: referring('TestSuite/Test/Workflow', 'call', workflow) },
  );
  const suite = node('TestSuite', 'suite', undefined, {}, { Tests: [ofCommand, ofWorkflow] });
  const app = node(
    'App',
    'app',
    undefined,
    { name: 'Tea shop support', command: 'teashop', version: '1.0.0' },
    {
      Config: config,
      Logger: logger,
      Options: [json],
      Outputs: [failed],
      Connectors: [api],
      Models: [claude],
      Workflows: [workflow],
      Agents: [agent],
      Commands: [quote, help],
      TestSuite: suite,
    },
  );
  const [command, other] = planTests(app, 'TestSuite').tests;

  it('gives a test of a command the app, without the definitions it builds only when its call reaches them', () => {
    expect(command?.root?.type).toBe('App');
    expect(command?.root?.attributes).toEqual({ name: 'Tea shop support', command: 'teashop', version: '1.0.0' });
    // The same nodes, so that the command the test calls is the one its app holds.
    expect(command?.root?.children).toEqual({
      Config: config,
      Logger: logger,
      Options: [json],
      Outputs: [failed],
      Commands: [quote, help],
    });
    expect((command?.root?.children.Commands as ServiceModelNode[])[0]).toBe(quote);
  });

  it('gives any other test no root', () => {
    expect(other?.id).toBe('costs');
    expect(other?.root).toBeUndefined();
  });
});

describe('planTests with suites nested in the file', () => {
  const call = (id: string, attributes: Record<string, ServiceModelValue> = {}) =>
    node('TestSuite/Mocks/Connector/Call', 'mock', id, attributes);
  const mockOf = (
    target: ServiceModelNode,
    calls: ServiceModelNode[],
    attributes: Record<string, ServiceModelValue> = {},
    type = 'TestSuite/Mocks/Connector',
  ) => referring(type, 'mock', target, attributes, { Calls: calls });
  const mocks = (...definitions: ServiceModelNode[]) =>
    node('TestSuite/Mocks', 'mock', undefined, {}, { Definitions: definitions });
  const test = (id: string, children: Record<string, ServiceModelNode | ServiceModelNode[]> = {}, attributes = {}) =>
    node('TestSuite/Test', 'test', id, attributes, {
      Agent: referring('TestSuite/Test/Agent', 'call', agent),
      ...children,
    });

  const fetch = call('fetch');
  const submit = call('submit');
  const refused = call('refused');
  const outerReply = node('TestSuite/Mocks/Model/Reply', 'mock', 'outer');
  const innerReply = node('TestSuite/Mocks/Model/Reply', 'mock', 'inner');

  const plain = test('plain');
  const own = test('own', { Mocks: mocks(mockOf(api, [refused])) }, { env: { MODE: 'OWN' }, process: { pid: 7 } });
  const replacing = test('replacing', { Mocks: mocks(mockOf(api, [refused], { replace: true })) });
  const talking = test('talking', {
    Mocks: mocks(referring('TestSuite/Mocks/Model', 'mock', claude, {}, { Replies: [innerReply] })),
  });
  const deeper = node(
    'TestSuite',
    'suite',
    'deeper',
    { env: { REGION: 'eu' }, process: { hostname: 'deep' } },
    { Tests: [test('deep')] },
  );
  const inner = node(
    'TestSuite',
    'suite',
    'submitting',
    { description: 'Once fetched', env: { MODE: 'SUITE' }, process: { cpus: 4 } },
    {
      Mocks: mocks(mockOf(api, [submit], { tools: [{ name: 'suite' }] })),
      Tests: [plain, own, replacing, talking, deeper],
    },
  );
  const suite = node(
    'TestSuite',
    'suite',
    undefined,
    { env: { MODE: 'FILE', SECRET: 'x' }, process: { cpus: 2, hostname: 'file' } },
    {
      Mocks: mocks(
        mockOf(api, [fetch], { tools: [{ name: 'file' }] }),
        referring('TestSuite/Mocks/Model', 'mock', claude, {}, { Replies: [outerReply] }),
      ),
      Tests: [test('outside'), inner],
    },
  );
  const plan = planTests(modelWith(suite), 'TestSuite');
  const byId = (id: string) => plan.tests.find((each) => each.id === id);
  const callsOf = (id: string, target = api) =>
    [byId(id)?.substitutes.get(target)?.children.Calls].flat().map((each) => each?.id);

  it('plans every test, at any depth, in the order they are written, with the suites that hold it', () => {
    expect(plan.tests.map(({ id }) => id)).toEqual(['outside', 'plain', 'own', 'replacing', 'talking', 'deep']);
    expect(byId('outside')?.suites).toEqual([]);
    expect(byId('plain')?.suites).toEqual([{ id: 'submitting', description: 'Once fetched', source: undefined }]);
    expect(byId('deep')?.suites.map(({ id }) => id)).toEqual(['submitting', 'deeper']);
  });

  it("tries a level's calls before those of the levels around it, and keeps its own other entries", () => {
    expect(callsOf('outside')).toEqual(['fetch']);
    expect(callsOf('plain')).toEqual(['submit', 'fetch']);
    expect(callsOf('own')).toEqual(['refused', 'submit', 'fetch']);
    expect(callsOf('deep')).toEqual(['submit', 'fetch']);
    expect(byId('plain')?.substitutes.get(api)?.attributes.tools).toEqual([{ name: 'suite' }]);
    expect(byId('own')?.substitutes.get(api)?.attributes.tools).toEqual([{ name: 'suite' }]);
  });

  it('lets a mock replace those around it, and a model mock always does', () => {
    expect(callsOf('replacing')).toEqual(['refused']);
    expect([byId('plain')?.substitutes.get(claude)?.children.Replies].flat().map((each) => each?.id)).toEqual([
      'outer',
    ]);
    expect([byId('talking')?.substitutes.get(claude)?.children.Replies].flat().map((each) => each?.id)).toEqual([
      'inner',
    ]);
  });

  it("gives each test the environment of every level around it, the innermost's values first", () => {
    expect(byId('outside')?.env).toEqual({ MODE: 'FILE', SECRET: 'x' });
    expect(byId('plain')?.env).toEqual({ MODE: 'SUITE', SECRET: 'x' });
    expect(byId('own')?.env).toEqual({ MODE: 'OWN', SECRET: 'x' });
    expect(byId('deep')?.env).toEqual({ MODE: 'SUITE', SECRET: 'x', REGION: 'eu' });
  });

  it("gives each test the values of process every level around it pins, the innermost's first", () => {
    expect(byId('outside')?.process).toEqual({ cpus: 2, hostname: 'file' });
    expect(byId('plain')?.process).toEqual({ cpus: 4, hostname: 'file' });
    expect(byId('own')?.process).toEqual({ cpus: 4, hostname: 'file', pid: 7 });
    expect(byId('deep')?.process).toEqual({ cpus: 4, hostname: 'deep' });
  });

  it('finds an id given to more than one test or suite of the file, at any depth', () => {
    const twice = planTests(
      modelWith(
        node(
          'TestSuite',
          'suite',
          undefined,
          {},
          {
            Tests: [
              test('same'),
              node('TestSuite', 'suite', 'same', {}, { Tests: [test('inside')] }),
              node('TestSuite', 'suite', 'group', {}, { Tests: [test('inside')] }),
            ],
          },
        ),
      ),
      'TestSuite',
    );
    const message = (id: string) => `The id '${id}' is given to more than one test or suite of this file`;
    expect(twice.tests.map(({ problems }) => problems)).toEqual([
      [message('same')],
      [message('same'), message('inside')],
      [message('inside')],
    ]);
  });
});

describe('planTests with fixtures', () => {
  const test = (id: string, attributes: Record<string, ServiceModelValue> = {}) =>
    node('TestSuite/Test', 'test', id, attributes, { Agent: referring('TestSuite/Test/Agent', 'call', agent) });
  const file: ServiceModelValue = { $__value__: 'placeholder', source: 'yaml', name: 'fixtures.yaml', secret: false };
  const plan = (suite: ServiceModelNode) => planTests(modelWith(suite), 'TestSuite');

  it('merges the fixtures of each level by their names, the innermost first', () => {
    const { tests } = plan(
      node(
        'TestSuite',
        'suite',
        undefined,
        { fixtures: { key: 'abc', answer: 'file' } },
        {
          Tests: [
            test('outside'),
            node(
              'TestSuite',
              'suite',
              'group',
              { fixtures: { answer: 'suite', nested: { a: 1 } } },
              {
                Tests: [test('inside', { fixtures: { answer: 'test' } }), test('plain')],
              },
            ),
          ],
        },
      ),
    );
    expect(tests.map(({ fixtures }) => fixtures)).toEqual([
      { key: 'abc', answer: 'file' },
      { key: 'abc', answer: 'test', nested: { a: 1 } },
      { key: 'abc', answer: 'suite', nested: { a: 1 } },
    ]);
    expect(tests.map(({ problems }) => problems)).toEqual([[], [], []]);
  });

  it('gives none without fixtures, and fixtures read from a file as a whole alone', () => {
    expect(plan(node('TestSuite', 'suite', undefined, {}, { Tests: [test('none')] })).tests[0]?.fixtures).toEqual({});
    const fromFile = plan(
      node(
        'TestSuite',
        'suite',
        undefined,
        { fixtures: file },
        {
          Tests: [test('alone'), test('mixed', { fixtures: { key: 'x' } })],
        },
      ),
    );
    expect(fromFile.tests[0]?.fixtures).toBe(file);
    expect(fromFile.tests[0]?.problems).toEqual([]);
    expect(fromFile.tests[1]?.problems).toEqual([
      expect.stringContaining("fixtures read from a file as a whole can't be merged") as unknown as string,
    ]);
    const nested = plan(
      node(
        'TestSuite',
        'suite',
        undefined,
        { fixtures: { key: 'x' } },
        {
          Tests: [node('TestSuite', 'suite', 'group', { fixtures: file }, { Tests: [test('below')] })],
        },
      ),
    );
    expect(nested.tests[0]?.problems).toEqual([
      expect.stringContaining("can't be merged with those of the levels around them") as unknown as string,
    ]);
  });
});
