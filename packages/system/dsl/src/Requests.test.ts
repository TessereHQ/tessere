import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, IResolver, ServiceModelNode } from '@tessere/core';
import type { Manifest, ManifestSchema } from '@tessere/manifest';
import { Parser } from './Parser';
import { ServiceModelBuilder } from './ServiceModelBuilder';
import { Validator } from './Validator';

// Indents every line of a script's text by `by` spaces, so that it can be
// put at a depth of a script, in the indented syntax (DSL-032).
function indent(text: string, by: number): string {
  return text
    .split('\n')
    .map((line) => (line === '' ? line : ' '.repeat(by) + line))
    .join('\n');
}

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
    // A connector whose request needs at least one of its keys, and takes
    // both.
    Search: {
      kind: 'connector',
      id: 'required',
      schema: { type: 'object' },
      request: {
        type: 'object',
        properties: { text: { type: 'string' }, tag: { type: 'string' }, limit: { type: 'integer' } },
        additionalProperties: false,
        'x-tessere': { atLeastOne: ['text', 'tag'] },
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

const connectors = `Connectors
  Db(db)
    Queries
      Query(order-by-id)
        sql = "SELECT * FROM orders WHERE id = :id"
      Query(monthly)
        sql = "SELECT 1"
    Views
      View(totals)
  Db(reports)
    Queries
      Query(orphans)
        sql = "SELECT 2"
  Api(api)
  Search(search)
  Bare(bare)`;

// A project whose workflow has one step, written `step`.
function project(step: string, before = false): string {
  const workflows = `Workflows
  Workflow(w)
    Steps
${indent(step, 6)}`;
  return `Project
${indent(before ? `${workflows}\n${connectors}` : `${connectors}\n${workflows}`, 2)}`;
}

// A step that calls the connector, with its options: one expression, or the
// entries of an object, one on each line.
function call(connector: string, options?: string): string {
  let written = '';
  if (options !== undefined) {
    written = options.startsWith('{{') ? `\n  options = ${options}` : `\n  options\n${indent(options, 4)}`;
  }
  return `Call(c)\n  connector = @${connector}${written}`;
}

describe('options checked against the request of the connector (CONN-008)', () => {
  it('takes a query of the step connector, or its SQL, with params that may be expressions', () => {
    expect(diagnostics(project(call('db', 'query = @order-by-id\nparams\n  id = {{ params.id }}')))).toEqual([]);
    expect(diagnostics(project(call('db', 'sql = "SELECT 1"\nparams\n  id = {{ state.x }}')))).toEqual([]);
  });

  it('refuses an expression, a template or a placeholder where the request allows none', () => {
    expect(diagnostics(project(call('db', 'sql = {{ `SELECT ${params.id}` }}')))).toEqual([
      "DSL_NOT_ALLOWED: An expression is not allowed in 'options.sql'",
    ]);
    expect(diagnostics(project(call('db', 'sql = "SELECT {{ params.id }}"')))).toEqual([
      "DSL_NOT_ALLOWED: An expression is not allowed in 'options.sql'",
    ]);
    expect(diagnostics(project(call('db', 'sql = %env(SQL)%')))).toEqual([
      "DSL_NOT_ALLOWED: A placeholder is not allowed in 'options.sql'. Set it in Config and read it with {{ config.name }}",
    ]);
  });

  it('takes the SQL from a file of the project', () => {
    expect(diagnostics(project(call('db', 'sql = %file("orders.sql")%')))).toEqual([]);
  });

  it('refuses options written as one expression', () => {
    expect(diagnostics(project(call('db', '{{ ({ sql: params.sql }) }}')))).toEqual([
      "DSL_NOT_ALLOWED: An expression is not allowed in 'options'",
    ]);
  });

  it('checks the keys, the literal values and the entries the request requires', () => {
    expect(diagnostics(project(call('db', 'sql = "SELECT 1"\ntable = "orders"')))).toEqual([
      "DSL_INVALID_VALUE: 'options' has no 'table'. Available: query, sql, params, limit",
    ]);
    expect(diagnostics(project(call('db', 'sql = ""')))).toEqual([
      "DSL_INVALID_VALUE: 'options.sql' must be at least 1 characters long",
    ]);
    expect(diagnostics(project(call('api', 'method = "FETCH"\npath = "/a"')))).toEqual([
      'DSL_INVALID_VALUE: \'options.method\' must be one of "GET", "POST"',
    ]);
    expect(diagnostics(project(call('api', 'method = {{ params.method }}')))).toEqual([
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
    expect(diagnostics(project(call('db', 'params')))).toEqual([
      "DSL_MISSING_REQUIRED: 'options' needs one of: query, sql",
    ]);
    expect(diagnostics(project(call('db', 'query = @monthly\nsql = "SELECT 1"')))).toEqual([
      "DSL_EXCLUSIVE: 'options' takes only one of query, sql, not query and sql",
    ]);
  });

  it('takes at least one of the keys a request says, and several of them', () => {
    expect(diagnostics(project(call('search', 'text = "tea"')))).toEqual([]);
    expect(diagnostics(project(call('search', 'text = "tea"\ntag = "green"')))).toEqual([]);
    expect(diagnostics(project(call('search', 'limit = 5')))).toEqual([
      "DSL_MISSING_REQUIRED: 'options' needs at least one of: text, tag",
    ]);
  });

  it('reports only the reference, when the connector is not known', () => {
    expect(diagnostics(project(call('nope', 'query = @order-by-id\nextra = {{ x }}')))).toEqual([
      "DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'nope'. Available: db, reports, api, search, bare",
    ]);
  });

  it('leaves the options of a connector whose type declares no request to the connector', () => {
    expect(diagnostics(project(call('bare', 'anything = @order-by-id\nmore = {{ params.x }}')))).toEqual([]);
  });
});

describe('references within a definition', () => {
  it("resolve to a block of the kind expected in the step's connector, written before or after the step", () => {
    expect(diagnostics(project(call('db', 'query = @monthly'), true))).toEqual([]);
  });

  it("list the connector's blocks of that kind when the id isn't one", () => {
    expect(diagnostics(project(call('db', 'query = @nope')))).toEqual([
      "DSL_UNRESOLVED_REFERENCE: @db has no query 'nope'. Available: order-by-id, monthly",
    ]);
  });

  it("don't find a block of another connector, another kind, or a definition of the project", () => {
    expect(diagnostics(project(call('db', 'query = @orphans')))).toEqual([
      "DSL_UNRESOLVED_REFERENCE: @db has no query 'orphans'. Available: order-by-id, monthly",
    ]);
    expect(diagnostics(project(call('db', 'query = @totals')))).toEqual([
      "DSL_UNRESOLVED_REFERENCE: @db has no query 'totals'. Available: order-by-id, monthly",
    ]);
    expect(diagnostics(project(call('db', 'query = @w')))).toEqual([
      "DSL_UNRESOLVED_REFERENCE: @db has no query 'w'. Available: order-by-id, monthly",
    ]);
  });

  it('must be references, not names', () => {
    expect(diagnostics(project(call('db', 'query = "monthly"')))).toEqual([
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
      const model = build(project(call('db', 'query = @monthly\nparams\n  a = 1'), before));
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
