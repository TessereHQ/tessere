import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, IResolver, ServiceModelNode, ServiceModelValue } from '@tessere/core';
import type { Manifest, ManifestSchema } from '@tessere/manifest';
import { Dsl } from './Dsl';

// A file attached to a script, as a test file is to the script it tests: it
// is checked as a block of the script's root, with the script's definitions
// and Config, and values whose schemas the definitions' types declare
// (`schemaOf`), such as a mock's request and response.

// An engine that reads `config.<key>` wherever an expression names it, so
// that the keys of Config are checked.
const engines: ExpressionEngines = {
  default: 'js',
  engines: {
    js: {
      scan: 'code',
      check(source: string): ExpressionCheck {
        const reads = [...source.matchAll(/\b(?:config|fixtures|other)\.\w+/g)].map(([read]) => read);
        return { errors: [], warnings: [], reads, readsComplete: true, deterministic: true };
      },
      compile(): IResolver {
        throw new Error('not used');
      },
    },
  },
};

const ofKind = (kind: string): ManifestSchema => ({ 'x-tessere': { component: { kind } } });
const ofType = (type: string): ManifestSchema => ({ 'x-tessere': { component: { type } } });
const inline = (items: ManifestSchema): ManifestSchema => ({ type: 'array', items, 'x-tessere': { inline: true } });

const manifest: Manifest = {
  types: {
    Service: {
      kind: 'service',
      id: 'none',
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          Config: ofKind('config'),
          Workflows: inline(ofKind('workflow')),
          Connectors: inline(ofKind('connector')),
          Listeners: inline(ofKind('listener')),
        },
      },
    },
    Config: {
      kind: 'config',
      id: 'none',
      schema: { type: 'object', additionalProperties: { 'x-tessere': { expression: 'instantiation' } } },
    },
    Workflow: {
      kind: 'workflow',
      id: 'required',
      schema: {
        type: 'object',
        properties: { Params: { 'x-tessere': { schema: true } }, Result: { 'x-tessere': { schema: true } } },
      },
    },
    Db: {
      kind: 'connector',
      id: 'required',
      schema: { type: 'object', properties: { Queries: { type: 'array', items: ofType('Query') } } },
      request: {
        type: 'object',
        properties: {
          query: { 'x-tessere': { reference: 'query', within: 'connector' } },
          sql: { type: 'string' },
          params: { type: 'object', 'x-tessere': { expression: 'runtime' } },
          limit: { type: 'integer', default: 10 },
        },
        additionalProperties: false,
        'x-tessere': { exactlyOne: ['query', 'sql'] },
      },
      response: {
        type: 'object',
        properties: {
          rows: { type: 'array' },
          row: { type: ['object', 'null'], default: null },
        },
        required: ['rows'],
        additionalProperties: false,
      },
      types: {
        Query: { kind: 'query', id: 'required', schema: { type: 'object', properties: { sql: { type: 'string' } } } },
      },
    },
    Web: {
      kind: 'listener',
      id: 'required',
      schema: { type: 'object' },
      inject: {
        event: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
          additionalProperties: false,
        },
      },
    },
    // The attached type: a test file's root.
    Suite: {
      kind: 'suite',
      id: 'none',
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          fixtures: { type: 'object', additionalProperties: true },
          Mocks: { 'x-tessere': { component: { type: 'Mocks' }, instantiationScope: ['fixtures'] } },
          Tests: { ...inline(ofType('Case')), 'x-tessere': { inline: true, instantiationScope: ['fixtures'] } },
        },
      },
      types: {
        Case: {
          kind: 'test',
          id: 'required',
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: { Workflow: ofType('Workflow'), Listener: ofType('Listener') },
          },
          types: {
            Workflow: {
              kind: 'call',
              id: { reference: 'workflow' },
              schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  params: {
                    type: 'object',
                    'x-tessere': { expression: 'instantiation', keysOf: { reference: '$id', schema: 'Params' } },
                  },
                },
              },
            },
            Listener: {
              kind: 'call',
              id: { reference: 'listener' },
              schema: {
                type: 'object',
                additionalProperties: false,
                properties: { event: { type: 'object', 'x-tessere': { schemaOf: { field: 'event' } } } },
              },
            },
          },
        },
        Mocks: {
          kind: 'mock',
          id: 'none',
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: { Definitions: inline({ 'x-tessere': { component: [{ type: 'Db' }, { type: 'Flow' }] } }) },
          },
          types: {
            Db: {
              kind: 'mock',
              id: { reference: 'connector' },
              schema: { type: 'object', additionalProperties: false, properties: { Calls: inline(ofType('Call')) } },
              types: {
                Call: {
                  kind: 'mock',
                  id: 'optional',
                  schema: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      request: {
                        type: 'object',
                        'x-tessere': { expression: 'instantiation', schemaOf: { field: 'request', partial: true } },
                      },
                      response: { 'x-tessere': { schemaOf: { field: 'response' } } },
                    },
                  },
                },
              },
            },
            Flow: {
              kind: 'mock',
              id: { reference: 'workflow' },
              schema: { type: 'object', additionalProperties: false, properties: { Calls: inline(ofType('Call')) } },
              types: {
                Call: {
                  kind: 'mock',
                  id: 'optional',
                  schema: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      params: { 'x-tessere': { keysOf: { reference: '$target', schema: 'Params', partial: true } } },
                      result: { 'x-tessere': { keysOf: { reference: '$target', schema: 'Result' } } },
                      error: { type: 'object', properties: { message: { type: 'string' } } },
                    },
                    'x-tessere': { exactlyOne: ['result', 'error'] },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};

const script = `Service
  Config
    limit = 10

  Workflow(w)
    Params
      a: integer
      b?: string
    Result
      ok: boolean

  Db(db)
    Queries
      Query(by-id)
        sql = "SELECT * FROM t WHERE id = :id"

  Web(web)
`;

// Processes the script, at /p/index.tess, with files of its own, and the
// files named attached.
function processWith(
  files: Record<string, string>,
  attach: string[],
  options: { attachType?: string; script?: string } = {},
) {
  const all: Record<string, string> = { '/p/index.tess': options.script ?? script, ...files };
  const dsl = new Dsl({
    read: (path) =>
      Object.hasOwn(all, path) ? Promise.resolve(all[path] ?? '') : Promise.reject(new Error(`No file ${path}`)),
    manifests: [manifest],
    engines,
    rootType: 'Service',
    ...(options.attachType === undefined
      ? { attachType: 'Suite' }
      : options.attachType === ''
        ? {}
        : { attachType: options.attachType }),
  });
  return dsl.process('/p/index.tess', { attach });
}

async function diagnostics(test: string): Promise<string[]> {
  const { diagnostics: found } = await processWith({ '/p/index.test.tess': test }, ['/p/index.test.tess']);
  return found.map(({ code, message }) => `${code}: ${message}`);
}

function childrenOf(node: ServiceModelNode | undefined, name: string): ServiceModelNode[] {
  const child = node?.children[name];
  return child === undefined ? [] : [child].flat();
}

const valid = `Suite
  Mocks
    Db(@db)
      Call
        request
          query = @by-id
          params
            id = 1
        response
          rows = []
    Flow(@w)
      Call
        params
          a = 1
        result
          ok = true
  Case(one)
    Workflow(@w)
      params
        a = {{ config.limit }}
  Case(two)
    Listener(@web)
      event
        path = "/"
`;

describe('a file attached to a script', () => {
  it("is checked as a block of the script's root, with its definitions and Config", async () => {
    expect(await diagnostics(valid)).toEqual([]);
  });

  it('is in the model as a block of the root, whose references are to the definitions', async () => {
    const { model } = await processWith({ '/p/index.test.tess': valid }, ['/p/index.test.tess']);
    const suite = childrenOf(model ?? undefined, 'Suite')[0];
    const [db] = childrenOf(model ?? undefined, 'Connectors');
    const [mock] = childrenOf(childrenOf(suite, 'Mocks')[0], 'Definitions');
    expect(mock?.target?.target).toBe(db);
    const [call] = childrenOf(mock, 'Calls');
    const request = call?.attributes.request as Record<string, ServiceModelValue>;
    // The query the request refers to is the connector's own node.
    expect((request.query as { target: ServiceModelNode }).target).toBe(childrenOf(db, 'Queries')[0]);
    // A partial request gets no defaults; a response gets those of its schema.
    expect(request).not.toHaveProperty('limit');
    expect(call?.attributes.response).toEqual({ rows: [], row: null });
    expect(childrenOf(suite, 'Tests').map(({ id }) => id)).toEqual(['one', 'two']);
  });

  it("checks a mock's request against its connector's, with every property optional, and its response", async () => {
    expect(
      await diagnostics(`Suite
  Mocks
    Db(@db)
      Call
        request
          methd = "GET"
          query = @nope
        response
          row = null
  Case(one)
    Workflow(@w)
      params
        a = 1
`),
    ).toEqual([
      "DSL_INVALID_VALUE: 'request' has no 'methd'. Available: query, sql, params, limit",
      "DSL_UNRESOLVED_REFERENCE: @db has no query 'nope'. Available: by-id",
      "DSL_MISSING_REQUIRED: 'response' is missing 'rows'",
    ]);
  });

  it("checks a workflow mock's params and result against the Params and Result of what it replaces", async () => {
    expect(
      await diagnostics(`Suite
  Mocks
    Flow(@w)
      Call
        params
          c = 1
        result
          done = true
  Case(one)
    Workflow(@w)
      params
        a = 1
`),
    ).toEqual([
      "DSL_INVALID_VALUE: 'c' is not one of the Params of @w. Available: a, b",
      "DSL_INVALID_VALUE: 'done' is not one of the Result of @w. Available: ok",
      "DSL_MISSING_REQUIRED: 'ok' is required by the Result of @w",
    ]);
  });

  it("doesn't ask a workflow mock's call that fails for the Result of what it replaces", async () => {
    expect(
      await diagnostics(`Suite
  Mocks
    Flow(@w)
      Call
        error
          message = "down"
  Case(one)
    Workflow(@w)
      params
        a = 1
`),
    ).toEqual([]);
  });

  it("checks a call's params, a listener's event, and the keys of Config an expression reads", async () => {
    expect(
      await diagnostics(`Suite
  Case(one)
    Workflow(@w)
      params
        a = {{ config.missing }}
        z = 1
  Case(two)
    Listener(@web)
      event
        query = "x"
`),
    ).toEqual([
      "DSL_INVALID_VALUE: 'z' is not one of the Params of @w. Available: a, b",
      "DSL_UNKNOWN_CONFIG_KEY: 'config.missing' is not defined in Config. Defined: limit",
      "DSL_MISSING_REQUIRED: 'event' is missing 'path'",
      "DSL_INVALID_VALUE: 'event' has no 'query'. Available: path",
    ]);
  });

  it('leaves a value unchecked whose definition is not known', async () => {
    expect(
      await diagnostics(`Suite
  Mocks
    Db(@nothing)
      Call
        request
          anything = 1
  Case(one)
    Workflow(@w)
      params
        a = 1
`),
    ).toEqual(["DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'nothing'. Available: db"]);
  });

  it('must be of the attached type, and is accepted only when attached', async () => {
    const wrong = await processWith({ '/p/index.test.tess': 'Service\n' }, ['/p/index.test.tess']);
    expect(wrong.model).toBeNull();
    expect(wrong.diagnostics.map(String)).toContain(
      '/p/index.test.tess:1:1: error DSL_UNKNOWN_TYPE: The root block of /p/index.test.tess must be Suite, not Service',
    );

    const written = await processWith({}, [], { script: `${script}\n  Suite\n    Case(one)\n      Workflow(@w)\n` });
    expect(written.diagnostics.map(({ code, message }) => `${code}: ${message}`)).toContain(
      'DSL_NOT_ALLOWED: A Suite is written in a file of its own, such as index.test.tess, not in the script',
    );

    const nowhere = await processWith({ '/p/index.test.tess': valid }, ['/p/index.test.tess'], { attachType: '' });
    expect(nowhere.diagnostics.map(({ code, message }) => `${code}: ${message}`)).toEqual([
      'DSL_NOT_ALLOWED: Suite cannot be attached to a script here',
    ]);
  });

  it("is refused without the attached type, and its own problems name its lines, its imports' too", async () => {
    const plain = await processWith({}, [], { attachType: '', script: `${script}\n  Suite\n` });
    expect(plain.diagnostics.map(({ code }) => code)).toContain('DSL_TYPE_NOT_ACCEPTED');

    const missing = await processWith({}, ['/p/missing.test.tess']);
    expect(missing.model).toBeNull();
    expect(missing.diagnostics.map(({ code }) => code)).toEqual(['DSL_SCRIPT_NOT_FOUND']);

    const imported = await processWith(
      {
        '/p/index.test.tess':
          'Suite\n  Mocks\n    import "./db.mock.tess"\n  Case(one)\n    Workflow(@w)\n      params\n        a = 1\n',
        '/p/db.mock.tess': 'Db(@db)\n  Call\n    request\n      sql = 1\n',
      },
      ['/p/index.test.tess'],
    );
    expect(imported.diagnostics.map(String)).toEqual([
      "/p/db.mock.tess:4:7: error DSL_INVALID_VALUE: 'request.sql' must be of type string, not number\n  imported from /p/index.test.tess",
    ]);
  });
});

describe('names an expression evaluated at instantiation reads', () => {
  it('are config, and those a property names, such as the fixtures of a test', async () => {
    expect(
      await diagnostics(`Suite
  fixtures
    id = 1
  Mocks
    Db(@db)
      Call
        request
          query = @by-id
          params
            id = {{ fixtures.id }}
  Case(one)
    Workflow(@w)
      params
        a = {{ fixtures.id + config.limit }}
`),
    ).toEqual([]);
  });

  it('refuse a name nothing gives, and give none to the script', async () => {
    expect(
      await diagnostics(`Suite
  Case(one)
    Workflow(@w)
      params
        a = {{ other.id }}
`),
    ).toEqual(["DSL_UNKNOWN_NAME: The name 'other' is not available here. Available: config, fixtures"]);
    const plain = await processWith({}, [], {
      script: script.replace('limit = 10', 'limit = 10\n    twice = {{ fixtures.id }}'),
    });
    expect(plain.diagnostics.map(({ code, message }) => `${code}: ${message}`)).toContain(
      "DSL_UNKNOWN_NAME: The name 'fixtures' is not available here. Available: config",
    );
  });
});
