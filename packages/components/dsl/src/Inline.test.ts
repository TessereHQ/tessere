import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, IResolver, ServiceModelNode } from '@tessere/core';
import { linkManifests } from '@tessere/manifest';
import type { Manifest, ManifestSchema } from '@tessere/manifest';
import { Dsl } from './Dsl';
import { groupInline } from './Inline';
import { NodeKind } from './Node';
import type { Node } from './Node';
import { Parser } from './Parser';
import { ServiceModelBuilder } from './ServiceModelBuilder';
import { Validator } from './Validator';
import type { Diagnostic } from './Diagnostics';

// Indents every line of a script's text by `by` spaces, so that it can be
// put at a depth of a script, in the indented syntax (DSL-032).
function indent(text: string, by: number): string {
  return text
    .split('\n')
    .map((line) => (line === '' ? line : ' '.repeat(by) + line))
    .join('\n');
}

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

const component = (selector: { kind: string } | { type: string }): ManifestSchema => ({
  'x-tessere': { component: selector },
});

const inline = { 'x-tessere': { inline: true } } as const;

// A project whose definitions are written directly in it, and a listener
// whose routes are written directly in it, to show that any type can have
// inline collections.
const manifest: Manifest = {
  types: {
    Project: {
      kind: 'project',
      id: 'none',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'Listeners'],
        properties: {
          title: { type: 'string' },
          Config: component({ kind: 'config' }),
          Connectors: { type: 'array', items: component({ kind: 'connector' }), ...inline },
          Listeners: { type: 'array', minItems: 1, maxItems: 3, items: component({ kind: 'listener' }), ...inline },
          Workflows: { type: 'array', items: component({ kind: 'workflow' }), ...inline },
          Schemas: { type: 'array', items: { 'x-tessere': { schema: true, id: 'required' } }, ...inline },
        },
      },
    },
    Config: { kind: 'config', id: 'none', schema: { type: 'object' } },
    Connector: {
      kind: 'connector',
      id: 'required',
      schema: { type: 'object', additionalProperties: false, properties: { url: { type: 'string' } } },
    },
    Listener: {
      kind: 'listener',
      id: 'required',
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          Routes: { type: 'array', items: component({ type: 'Route' }), ...inline },
          Handlers: {
            type: 'array',
            items: { 'x-tessere': { component: { type: 'Handler' }, id: 'required' } },
          },
        },
      },
      types: {
        Route: {
          kind: 'route',
          id: 'required',
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              path: { type: 'string' },
              Handlers: { type: 'array', items: component({ type: 'Handler' }) },
            },
          },
        },
        Handler: {
          kind: 'handler',
          id: 'optional',
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: { workflow: { 'x-tessere': { reference: 'workflow' } } },
          },
        },
      },
    },
    Workflow: {
      kind: 'workflow',
      id: 'required',
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          connector: { 'x-tessere': { reference: 'connector' } },
          Params: { 'x-tessere': { schema: true } },
        },
      },
    },
    Stray: { kind: 'stray', id: 'none', schema: { type: 'object' } },
  },
};

// The same types, with every collection written under its name.
const collections = JSON.parse(JSON.stringify(manifest).replaceAll('"inline":true', '"inline":false')) as Manifest;

function parse(source: string): Node {
  const root = new Parser(source, engines).parse()[0];
  if (root === undefined) {
    throw new Error('Expected a block');
  }
  return root;
}

function summary({ severity, code, message }: Diagnostic): string {
  return `${severity} ${code}: ${message}`;
}

function validate(source: string, manifests: Manifest[] = [manifest]): string[] {
  return new Validator(manifests, engines, 'Project').validate(parse(source)).map(summary);
}

function build(source: string, manifests: Manifest[] = [manifest]): ServiceModelNode {
  return new ServiceModelBuilder(manifests, 'js').build(parse(source));
}

// A model without its source locations, which differ between the forms.
function shape(model: ServiceModelNode): unknown {
  return JSON.parse(JSON.stringify(model, (key, value: unknown) => (key === 'source' ? undefined : value)));
}

function ids(model: ServiceModelNode, name: string): (string | undefined)[] {
  return (model.children[name] as ServiceModelNode[]).map(({ id }) => id);
}

const direct = `Project
  title = "t"
  Workflow(first)
    connector = @api
  Listener(web)
    Route(home)
      path = "/"
      Handlers
        Handler
          workflow = @first
    Route(about)
      path = "/about"
  Connector(api)
    url = "http://example.com"
  Schema(code): string
  Workflow(second)
    Params: @code`;

const wrapped = `Project
  title = "t"
  Workflows
    Workflow(first)
      connector = @api
    Workflow(second)
      Params: @code
  Listeners
    Listener(web)
      Routes
        Route(home)
          path = "/"
          Handlers
            Handler
              workflow = @first
        Route(about)
          path = "/about"
  Connectors
    Connector(api)
      url = "http://example.com"
  Schemas
    Schema(code): string`;

describe('groupInline', () => {
  it('gathers the blocks of each inline collection where its first block is, in the order written', () => {
    const root = parse(direct);
    groupInline(root, linkManifests([manifest]));
    expect(root.children.map(({ kind, name, inline }) => ({ kind, name, inline }))).toEqual([
      { kind: NodeKind.Collection, name: 'Workflows', inline: true },
      { kind: NodeKind.Collection, name: 'Listeners', inline: true },
      { kind: NodeKind.Collection, name: 'Connectors', inline: true },
      { kind: NodeKind.Collection, name: 'Schemas', inline: true },
    ]);
    expect(root.children[0]?.children.map(({ id }) => id)).toEqual(['first', 'second']);
    expect(root.children[0]?.location).toMatchObject({ line: 2 });
    // Inside the listener too, whose Route is a nested type.
    const listener = root.children[1]?.children[0];
    expect(listener?.children.map(({ name, inline }) => ({ name, inline }))).toEqual([
      { name: 'Routes', inline: true },
    ]);
  });

  it('changes nothing in a tree it has gathered', () => {
    const root = parse(direct);
    const topLevel = linkManifests([manifest]);
    groupInline(root, topLevel);
    const once = JSON.stringify(root);
    groupInline(root, topLevel);
    expect(JSON.stringify(root)).toBe(once);
  });

  it('leaves the blocks that no collection accepts, and the children the schema names', () => {
    const root = parse('Project\n  Config\n  Stray\n  Nope(x)\n  Connector(a)');
    groupInline(root, linkManifests([manifest]));
    expect(root.children.map(({ name }) => name)).toEqual(['Config', 'Stray', 'Nope', 'Connectors']);
  });

  it('does nothing to a root whose type is unknown', () => {
    const root = parse('Other\n  Connector(a)');
    groupInline(root, linkManifests([manifest]));
    expect(root.children.map(({ kind }) => kind)).toEqual([NodeKind.Instance]);
  });
});

describe('inline collections', () => {
  it('accept blocks written directly in the body, with references to them and between them', () => {
    expect(validate(direct)).toEqual([]);
  });

  it('give the model the collection form gives', () => {
    expect(shape(build(direct))).toEqual(shape(build(wrapped, [collections])));
    expect(ids(build(direct), 'Workflows')).toEqual(['first', 'second']);
  });

  it('take several blocks of the same type, told apart by their ids', () => {
    expect(validate('Project\n  title = "t"\n  Listener(a)\n  Listener(b)')).toEqual([]);
    expect(validate('Project\n  title = "t"\n  Listener(a)\n  Connector(a)')).toEqual([
      "error DSL_DUPLICATE_ID: The id 'a' is already used by another definition",
    ]);
  });

  it('reject the collection form, and still check its blocks', () => {
    expect(validate('Project\n  title = "t"\n  Listeners\n    Listener(web)\n    Connector(x)')).toEqual([
      'error DSL_UNKNOWN_ATTRIBUTE: The blocks of Listeners are written directly in Project, as Listener(web), not under Listeners',
      'error DSL_TYPE_NOT_ACCEPTED: Connector is not accepted here. Accepted here: Listener',
    ]);
    expect(validate('Project\n  title = "t"\n  Listener(a)\n  Schemas')).toEqual([
      'error DSL_UNKNOWN_ATTRIBUTE: The blocks of Schemas are written directly in Project, as Schema(my-id), not under Schemas',
    ]);
    expect(validate('Project\n  title = "t"\n  Listener(a)\n  Connectors')).toEqual([
      'error DSL_UNKNOWN_ATTRIBUTE: The blocks of Connectors are written directly in Project, as Connector(my-id), not under Connectors',
    ]);
  });

  it('report a block of no type they accept, listing what can be written here', () => {
    const accepted = 'Accepted here: Config, Connector, Listener, Workflow, Schema';
    expect(validate('Project\n  title = "t"\n  Listener(a)\n  Listenr(b)')).toEqual([
      `error DSL_UNKNOWN_TYPE: Unknown type 'Listenr'. ${accepted}`,
    ]);
    expect(validate('Project\n  title = "t"\n  Listener(a)\n  Stray')).toEqual([
      `error DSL_TYPE_NOT_ACCEPTED: Stray is not accepted here. ${accepted}`,
    ]);
  });

  it('suggest that a block their block takes may be indented one level too deep', () => {
    expect(validate('Project\n  title = "t"\n  Listener(a)\n    Route(r)\n      Route(s)')).toEqual([
      "error DSL_UNKNOWN_ATTRIBUTE: Route has no 'Route'. Available: path, Handlers. Listener(a) takes Route: is it indented one level too deep?",
    ]);
    expect(validate('Project\n  title = "t"\n  Listener(a)\n    Workflow(w)')).toEqual([
      'error DSL_TYPE_NOT_ACCEPTED: Workflow is not accepted here. Accepted here: Route. Project takes Workflow: is it indented one level too deep?',
    ]);
  });

  it('leave themselves out of the entries listed for an unknown attribute', () => {
    expect(validate('Project\n  title = "t"\n  Listener(a)\n  nope = 1')).toEqual([
      "error DSL_UNKNOWN_ATTRIBUTE: Project has no 'nope'. Available: title, Config",
    ]);
  });

  it('count their blocks for required, minItems and maxItems, naming the types', () => {
    expect(validate('Project\n  title = "t"')).toEqual([
      'error DSL_MISSING_REQUIRED: Project needs at least one of: Listener',
    ]);
    const four = 'Listener(a)\nListener(b)\nListener(c)\nListener(d)';
    const diagnostics = new Validator([manifest], engines, 'Project').validate(
      parse(`Project
  title = "t"
${indent(four, 2)}`),
    );
    expect(diagnostics.map(summary)).toEqual(['error DSL_INVALID_VALUE: Project can have at most 3 of: Listener']);
    expect(diagnostics[0]?.location).toMatchObject({ line: 5 });
  });

  it('report a missing minimum at the block that holds them', () => {
    const atLeastTwo = JSON.parse(JSON.stringify(manifest).replace('"minItems":1', '"minItems":2')) as Manifest;
    const diagnostics = new Validator([atLeastTwo], engines, 'Project').validate(
      parse('Project\n  title = "t"\n  Listener(a)'),
    );
    expect(diagnostics.map(summary)).toEqual(['error DSL_INVALID_VALUE: Project needs at least 2 of: Listener']);
    expect(diagnostics[0]?.location).toMatchObject({ line: 0 });
  });

  it('do not clash with a collection of the same name written under its name', () => {
    expect(validate('Project\n  title = "t"\n  Listeners\n    Listener(a)\n  Listener(b)')).toEqual([
      'error DSL_UNKNOWN_ATTRIBUTE: The blocks of Listeners are written directly in Project, as Listener(a), not under Listeners',
    ]);
  });

  it('take imported blocks, at the position of the import', async () => {
    const files: Record<string, string> = {
      'main.tess': 'Project\n  title = "t"\n  Listener(web)\n  import "./more.tess"',
      'more.tess': 'Connector(api)\n\nWorkflow(run)\n  connector = @api\n',
    };
    const dsl = new Dsl({
      read: (path) => {
        const source = files[path];
        return source === undefined ? Promise.reject(new Error(`missing ${path}`)) : Promise.resolve(source);
      },
      manifests: [manifest],
      engines,
      rootType: 'Project',
    });
    const { diagnostics, model } = await dsl.process('main.tess');
    expect(diagnostics).toEqual([]);
    expect(model === null ? [] : [ids(model, 'Connectors'), ids(model, 'Workflows')]).toEqual([['api'], ['run']]);

    const { bundle } = await dsl.bundle('main.tess');
    expect(bundle?.source).toContain(
      'Project\n  title = "t"\n  Listener(web)\n  // more.tess\n  Connector(api)\n\n  Workflow(run)\n    connector = @api',
    );
  });
});
