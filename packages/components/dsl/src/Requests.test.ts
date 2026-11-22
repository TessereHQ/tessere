import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, IResolver, ServiceModelNode } from '@tessere/core';
import type { Manifest, ManifestSchema } from '@tessere/manifest';
import { Parser } from './Parser';
import { ServiceModelBuilder } from './ServiceModelBuilder';
import { Validator } from './Validator';

// Requests that a connector type declares, which a step's options are
// checked against (CONN-008), and references to blocks nested in the
// connector a step refers to.

const engines: ExpressionEngines = {
  default: 'js',
  engines: {
    js: {
      scan: 'code',
      check(): ExpressionCheck {
        return { errors: [], warnings: [], reads: [], readsComplete: true, deterministic: true };
      },
      compile(): IResolver {
        throw new Error('not used');
      },
    },
  },
};

const ofKind = (kind: string): ManifestSchema => ({ 'x-tessere': { component: { kind } } });
const ofType = (type: string): ManifestSchema => ({ 'x-tessere': { component: { type } } });
const list = (items: ManifestSchema): ManifestSchema => ({ type: 'array', items });

const manifest: Manifest = {
  types: {
    Project: {
      kind: 'project',
      id: 'none',
      schema: {
        type: 'object',
        properties: {
          Workflows: list(ofKind('workflow')),
          Connectors: list(ofKind('connector')),
        },
      },
    },
    Workflow: {
      kind: 'workflow',
      id: 'required',
      schema: {
        type: 'object',
        properties: {
          Steps: { ...list(ofKind('step')), 'x-tessere': { scope: ['params', 'state'] } },
        },
      },
    },
    Call: {
      kind: 'step',
      id: 'required',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['connector'],
        properties: {
          connector: { 'x-tessere': { reference: 'connector' } },
          options: { type: 'object', 'x-tessere': { requestOf: 'connector' } },
        },
      },
    },
    // A connector with queries, as the Postgres connector has, and views,
    // nested blocks of another kind.
    Db: {
      kind: 'connector',
      id: 'required',
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          Queries: list(ofType('Query')),
          Views: list(ofType('View')),
        },
      },
      request: {
        type: 'object',
        properties: {
          query: { 'x-tessere': { reference: 'query', within: 'connector' } },
          sql: { type: 'string', minLength: 1 },
          params: { type: 'object', 'x-tessere': { expression: 'runtime' } },
          limit: { type: 'integer', default: 10 },
        },
        additionalProperties: false,
        'x-tessere': { exactlyOne: ['query', 'sql'] },
      },
      types: {
        Query: {
          kind: 'query',
          id: 'required',
          schema: { type: 'object', properties: { sql: { type: 'string' } } },
        },
        View: { kind: 'view', id: 'required', schema: { type: 'object' } },
      },
    },
    Api: {
      kind: 'connector',
      id: 'required',
      schema: { type: 'object' },
      request: {
        type: 'object',
        properties: {
          method: { enum: ['GET', 'POST'], 'x-tessere': { expression: 'runtime' } },
          path: { type: 'string', 'x-tessere': { expression: 'runtime' } },
        },
        required: ['method', 'path'],
        additionalProperties: false,
      },
    },
    // A connector whose type declares no request, which a distribution
    // refuses when it is loaded.
    Bare: { kind: 'connector', id: 'required', schema: { type: 'object' } },
  },
};

const validator = new Validator([manifest], engines, 'Project');

function parse(source: string) {
  const [root] = new Parser(source, engines).parse();
  if (root === undefined) {
    throw new Error('Expected a root block');
  }
  return root;
}

function diagnostics(source: string): string[] {
  return validator.validate(parse(source)).map(({ code, message }) => `${code}: ${message}`);
}

const connectors = `Connectors [
    Db(db) {
      Queries [
        Query(order-by-id) {
          sql = "SELECT * FROM orders WHERE id = :id"
        }
        Query(monthly) {
          sql = "SELECT 1"
        }
      ]
      Views [
        View(totals) {}
      ]
    }
    Db(reports) {
      Queries [
        Query(orphans) {
          sql = "SELECT 2"
        }
      ]
    }
    Api(api) {}
    Bare(bare) {}
  ]`;

// A project whose workflow has one step, written `step`.
function project(step: string, before = false): string {
  const workflows = `Workflows [
    Workflow(w) {
      Steps [
        ${step}
      ]
    }
  ]`;
  return `Project {\n  ${before ? `${workflows}\n  ${connectors}` : `${connectors}\n  ${workflows}`}\n}`;
}

function call(connector: string, options?: string): string {
  return `Call(c) {\n connector = @${connector}\n${options === undefined ? '' : ` options = ${options}\n`} }`;
}

describe('options checked against the request of the connector (CONN-008)', () => {
  it('takes a query of the step connector, or its SQL, with params that may be expressions', () => {
    expect(
      diagnostics(project(call('db', '{\n query = @order-by-id\n params = { id = {{ params.id }} }\n }'))),
    ).toEqual([]);
    expect(diagnostics(project(call('db', '{\n sql = "SELECT 1"\n params = { id = {{ state.x }} }\n }')))).toEqual([]);
  });

  it('refuses an expression, a template or a placeholder where the request allows none', () => {
    expect(diagnostics(project(call('db', '{\n sql = {{ `SELECT ${params.id}` }}\n }')))).toEqual([
      "DSL_NOT_ALLOWED: An expression is not allowed in 'options.sql'",
    ]);
    expect(diagnostics(project(call('db', '{\n sql = "SELECT {{ params.id }}"\n }')))).toEqual([
      "DSL_NOT_ALLOWED: An expression is not allowed in 'options.sql'",
    ]);
    expect(diagnostics(project(call('db', '{\n sql = %env(SQL)%\n }')))).toEqual([
      "DSL_NOT_ALLOWED: A placeholder is not allowed in 'options.sql'. Set it in Config and read it with {{ config.name }}",
    ]);
  });

  it('takes the SQL from a file of the project', () => {
    expect(diagnostics(project(call('db', '{\n sql = %file("orders.sql")%\n }')))).toEqual([]);
  });

  it('refuses options written as one expression', () => {
    expect(diagnostics(project(call('db', '{{ ({ sql: params.sql }) }}')))).toEqual([
      "DSL_NOT_ALLOWED: An expression is not allowed in 'options'",
    ]);
  });

  it('checks the keys, the literal values and the entries the request requires', () => {
    expect(diagnostics(project(call('db', '{\n sql = "SELECT 1"\n table = "orders"\n }')))).toEqual([
      "DSL_INVALID_VALUE: 'options' has no 'table'. Available: query, sql, params, limit",
    ]);
    expect(diagnostics(project(call('db', '{\n sql = ""\n }')))).toEqual([
      "DSL_INVALID_VALUE: 'options.sql' must be at least 1 characters long",
    ]);
    expect(diagnostics(project(call('api', '{\n method = "FETCH"\n path = "/a"\n }')))).toEqual([
      'DSL_INVALID_VALUE: \'options.method\' must be one of "GET", "POST"',
    ]);
    expect(diagnostics(project(call('api', '{\n method = {{ params.method }}\n }')))).toEqual([
      "DSL_MISSING_REQUIRED: 'options' is missing 'path'",
    ]);
  });

  it('checks options that are left out as empty', () => {
    expect(diagnostics(project(call('api')))).toEqual([
      "DSL_MISSING_REQUIRED: 'options' is missing 'method'",
      "DSL_MISSING_REQUIRED: 'options' is missing 'path'",
    ]);
    expect(diagnostics(project(call('db')))).toEqual(["DSL_MISSING_REQUIRED: 'options' needs one of: query, sql"]);
  });

  it('takes exactly one of the keys a request says, as a block takes one of its entries', () => {
    expect(diagnostics(project(call('db', '{\n params = {}\n }')))).toEqual([
      "DSL_MISSING_REQUIRED: 'options' needs one of: query, sql",
    ]);
    expect(diagnostics(project(call('db', '{\n query = @monthly\n sql = "SELECT 1"\n }')))).toEqual([
      "DSL_EXCLUSIVE: 'options' takes only one of query, sql, not query and sql",
    ]);
  });

  it('reports only the reference, when the connector is not known', () => {
    expect(diagnostics(project(call('nope', '{\n query = @order-by-id\n extra = {{ x }}\n }')))).toEqual([
      "DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'nope'. Available: db, reports, api, bare",
    ]);
  });

  it('leaves the options of a connector whose type declares no request to the connector', () => {
    expect(diagnostics(project(call('bare', '{\n anything = @order-by-id\n more = {{ params.x }}\n }')))).toEqual([]);
  });
});

describe('references within a definition', () => {
  it("resolve to a block of the kind expected in the step's connector, written before or after the step", () => {
    expect(diagnostics(project(call('db', '{\n query = @monthly\n }'), true))).toEqual([]);
  });

  it("list the connector's blocks of that kind when the id isn't one", () => {
    expect(diagnostics(project(call('db', '{\n query = @nope\n }')))).toEqual([
      "DSL_UNRESOLVED_REFERENCE: @db has no query 'nope'. Available: order-by-id, monthly",
    ]);
  });

  it("don't find a block of another connector, another kind, or a definition of the project", () => {
    expect(diagnostics(project(call('db', '{\n query = @orphans\n }')))).toEqual([
      "DSL_UNRESOLVED_REFERENCE: @db has no query 'orphans'. Available: order-by-id, monthly",
    ]);
    expect(diagnostics(project(call('db', '{\n query = @totals\n }')))).toEqual([
      "DSL_UNRESOLVED_REFERENCE: @db has no query 'totals'. Available: order-by-id, monthly",
    ]);
    expect(diagnostics(project(call('db', '{\n query = @w\n }')))).toEqual([
      "DSL_UNRESOLVED_REFERENCE: @db has no query 'w'. Available: order-by-id, monthly",
    ]);
  });

  it('must be references, not names', () => {
    expect(diagnostics(project(call('db', '{\n query = "monthly"\n }')))).toEqual([
      "DSL_INVALID_VALUE: 'options.query' must be a reference, as in @my-id",
    ]);
  });
});

describe('the service model of a request', () => {
  function build(source: string): ServiceModelNode {
    const root = parse(source);
    expect(validator.validate(root).map(String)).toEqual([]);
    return new ServiceModelBuilder([manifest], 'js').build(root);
  }

  function children(node: ServiceModelNode | undefined, name: string): ServiceModelNode[] {
    return (node?.children[name] ?? []) as ServiceModelNode[];
  }

  it("refers to the query's own node, which the connector holds, and applies the request's defaults", () => {
    for (const before of [false, true]) {
      const model = build(project(call('db', '{\n query = @monthly\n params = { a = 1 }\n }'), before));
      const db = children(model, 'Connectors')[0];
      const monthly = children(db, 'Queries')[1];
      const step = children(children(model, 'Workflows')[0], 'Steps')[0];
      const options = step?.attributes.options as Record<string, unknown>;
      expect(options).toEqual({
        query: { $__value__: 'reference', id: 'monthly', target: monthly },
        params: { a: 1 },
        limit: 10,
      });
      expect((options.query as { target: unknown }).target).toBe(monthly);
      expect(monthly).toMatchObject({
        type: 'Db/Query',
        kind: 'query',
        id: 'monthly',
        attributes: { sql: 'SELECT 1' },
      });
    }
  });
});
