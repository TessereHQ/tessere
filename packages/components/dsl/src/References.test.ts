import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, IResolver, ServiceModelNode } from '@tessere/core';
import type { Manifest, ManifestSchema, ManifestType } from '@tessere/manifest';
import { NodeKind } from './Node';
import { Parser } from './Parser';
import { ServiceModelBuilder } from './ServiceModelBuilder';
import { Validator } from './Validator';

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

const ofType = (type: string, more: ManifestSchema['x-tessere'] = {}): ManifestSchema => ({
  'x-tessere': { component: { type }, ...more },
});
const ofKind = (kind: string): ManifestSchema => ({ 'x-tessere': { component: { kind } } });
const list = (items: ManifestSchema): ManifestSchema => ({ type: 'array', items });

// Listeners shaped as the HTTP listener: reusable handlers, which routes run
// as aliases, and handlers that call a workflow by a reference id.
const handler: ManifestType = {
  kind: 'handler',
  id: 'optional',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['Workflow'],
    properties: {
      Workflow: ofType('Workflow'),
      Handlers: list(ofType('Handler')),
    },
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
            'x-tessere': { expression: 'runtime', keysOf: { reference: '$id', schema: 'Params.schema' } },
          },
        },
      },
    },
  },
};

const manifest: Manifest = {
  types: {
    Project: {
      kind: 'project',
      id: 'none',
      schema: {
        type: 'object',
        properties: {
          Listeners: list(ofKind('listener')),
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
        properties: { Params: { type: 'object', properties: { schema: { type: 'object' } } } },
      },
    },
    Connector: { kind: 'connector', id: 'required', schema: { type: 'object' } },
    Listener: {
      kind: 'listener',
      id: 'required',
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          Handler: ofType('Handler'),
          Handlers: list(ofType('Handler', { id: 'required' })),
          Routes: list(ofKind('route')),
        },
      },
      types: {
        Handler: handler,
        Route: {
          kind: 'route',
          id: 'required',
          schema: { type: 'object', properties: { Handlers: list(ofType('Handler')) } },
        },
        // A route with a Handler of its own, which hides the listener's.
        ShadowRoute: {
          kind: 'route',
          id: 'required',
          schema: { type: 'object', properties: { Handlers: list(ofKind('handler')) } },
          types: { Handler: { kind: 'handler', id: 'optional', schema: { type: 'object' } } },
        },
      },
    },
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

// A project with a workflow `w` taking `a`, a connector `conn`, and a listener
// with `listener` in its body.
function project(listener: string): string {
  return `Project {
  Workflows [
    Workflow(w) {
      Params {
        schema = {
          type = "object"
          properties = {
            a = { type = "string" }
          }
          required = ["a"]
        }
      }
    }
  ]
  Connectors [
    Connector(conn) {}
  ]
  Listeners [
    Listener(l) {
      ${listener}
    }
  ]
}`;
}

const check = 'Handler(check) {\n Workflow(@w) {\n params = {\n a = "x"\n }\n }\n }';

describe('parsing reference blocks', () => {
  it('reads an alias without a body, and a reference id with one', () => {
    const [root] = new Parser('Root {\n Items [\n Item(@a)\n Item(@b) {\n x = 1\n }\n ]\n}', engines).parse();
    const items = root?.children.find(({ kind }) => kind === NodeKind.Collection)?.children ?? [];
    expect(items.map(({ id, reference, hasBody }) => [id, reference, hasBody])).toEqual([
      ['a', true, false],
      ['b', true, true],
    ]);
    expect(items[1]?.attributes.map(({ name }) => name)).toEqual(['x']);
  });

  it('still needs a body after an id that is not a reference', () => {
    expect(() => new Parser('Root {\n Items [\n Item(a)\n ]\n}', engines).parse()).toThrow();
  });
});

describe('aliases', () => {
  it('stand for a definition of the same type in an enclosing collection, wherever it is written', () => {
    const routes =
      'Routes [\n Route(r) {\n Handlers [\n Handler(@check)\n Handler {\n Workflow(@w) {\n params = {\n a = "y"\n }\n }\n }\n ]\n }\n ]';
    expect(diagnostics(project(`Handlers [\n ${check}\n ]\n ${routes}`))).toEqual([]);
    expect(diagnostics(project(`${routes}\n Handlers [\n ${check}\n ]`))).toEqual([]);
  });

  it('must resolve, and list what they could stand for', () => {
    const source = project(
      `Handlers [\n ${check}\n ]\n Routes [\n Route(r) {\n Handlers [\n Handler(@nope)\n ]\n }\n ]`,
    );
    expect(diagnostics(source)).toEqual([
      "DSL_UNRESOLVED_REFERENCE: No Handler here has the id 'nope'. Available: check",
    ]);
  });

  it('must stand for a definition of the very same type, not one of the same name', () => {
    const source = project(
      `Handlers [\n ${check}\n ]\n Routes [\n ShadowRoute(r) {\n Handlers [\n Handler(@check)\n ]\n }\n ]`,
    );
    expect(diagnostics(source)).toEqual([
      "DSL_UNRESOLVED_REFERENCE: No Handler here has the id 'check'. Available: check",
    ]);
  });

  it('have no body of their own', () => {
    const source = project(
      `Handlers [\n ${check}\n ]\n Routes [\n Route(r) {\n Handlers [\n Handler(@check) {}\n ]\n }\n ]`,
    );
    expect(diagnostics(source)).toEqual([
      'DSL_NOT_ALLOWED: Handler(@check) stands for the definition it refers to, so it cannot have a body of its own',
    ]);
  });

  it('are only entries of a collection', () => {
    expect(diagnostics(project(`Handlers [\n ${check}\n ]\n Handler(@check)`))).toEqual([
      'DSL_NOT_ALLOWED: Handler(@check) stands for another definition, so it can only be an entry of a collection',
    ]);
  });

  it('are never inside the definition they stand for', () => {
    const source = project(
      'Handlers [\n Handler(check) {\n Workflow(@w) {\n params = {\n a = "x"\n }\n }\n Handlers [\n Handler(@check)\n ]\n }\n ]',
    );
    expect(diagnostics(source)).toEqual(['DSL_NOT_ALLOWED: Handler(@check) is inside the definition it stands for']);
  });

  it('count as their id in their collection', () => {
    const source = project(
      `Handlers [\n ${check}\n ]\n Routes [\n Route(r) {\n Handlers [\n Handler(@check)\n Handler(@check)\n ]\n }\n ]`,
    );
    expect(diagnostics(source)).toEqual(["DSL_DUPLICATE_ID: The id 'check' is already used by another definition"]);
  });
});

describe('ids a collection requires', () => {
  it('needs an id for a block the collection holds, whatever its type says', () => {
    expect(
      diagnostics(project('Handlers [\n Handler {\n Workflow(@w) {\n params = {\n a = "x"\n }\n }\n }\n ]')),
    ).toEqual(['DSL_ID_REQUIRED: Handler needs an id, as in Handler(my-id) { ... }']);
  });
});

describe('reference ids', () => {
  const routeWith = (call: string) =>
    project(`Routes [\n Route(r) {\n Handlers [\n Handler {\n ${call}\n }\n ]\n }\n ]`);

  it('refer to a definition of their kind, with or without a body', () => {
    expect(diagnostics(routeWith('Workflow(@w) {\n params = {\n a = "x"\n }\n }'))).toEqual([]);
  });

  it('check the keys of params against the schema of what they refer to', () => {
    expect(diagnostics(routeWith('Workflow(@w) {\n params = {\n b = "x"\n }\n }'))).toEqual([
      "DSL_INVALID_VALUE: 'b' is not one of the Params of @w. Available: a",
      "DSL_MISSING_REQUIRED: 'a' is required by the Params of @w",
    ]);
    expect(diagnostics(routeWith('Workflow(@w)'))).toEqual([
      "DSL_MISSING_REQUIRED: 'a' is required by the Params of @w",
    ]);
  });

  it('must be written as a reference', () => {
    expect(diagnostics(routeWith('Workflow(w) {}'))).toEqual([
      'DSL_ID_REQUIRED: Workflow refers to a workflow by its id, as in Workflow(@my-id) { ... }',
    ]);
    expect(diagnostics(routeWith('Workflow {}'))).toEqual([
      'DSL_ID_REQUIRED: Workflow refers to a workflow by its id, as in Workflow(@my-id) { ... }',
    ]);
  });

  it('must resolve to a definition of their kind', () => {
    expect(diagnostics(routeWith('Workflow(@nope) {}'))).toEqual([
      "DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'nope'. Available: w",
    ]);
    expect(diagnostics(routeWith('Workflow(@conn) {}'))).toEqual([
      "DSL_UNRESOLVED_REFERENCE: '@conn' is a connector, but a workflow is expected here",
    ]);
  });
});

describe('the service model of reference blocks', () => {
  function collection(node: ServiceModelNode | undefined, name: string): ServiceModelNode[] {
    return (node?.children[name] ?? []) as ServiceModelNode[];
  }

  it('points an alias at its definition, and a reference id at what it refers to', () => {
    const source = project(
      `Routes [\n Route(r) {\n Handlers [\n Handler(@check)\n ]\n }\n ]\n Handlers [\n ${check}\n ]`,
    );
    const model = new ServiceModelBuilder([manifest], 'js').build(parse(source));
    const [listener] = collection(model, 'Listeners');
    const [definition] = collection(listener, 'Handlers');
    const [alias] = collection(collection(listener, 'Routes')[0], 'Handlers');
    expect(alias).toMatchObject({ type: 'Listener/Handler', id: 'check', attributes: {}, children: {} });
    expect(alias?.alias?.target).toBe(definition);
    const call = definition?.children.Workflow as ServiceModelNode;
    expect(call).toMatchObject({ type: 'Listener/Handler/Workflow', kind: 'call', id: 'w' });
    expect(call.target?.target).toBe(collection(model, 'Workflows')[0]);
    expect(definition?.children.Handlers).toBeUndefined();
  });
});

describe('tools: partial keys, exactly one entry, and cycles', () => {
  // Workflows whose Tools call other workflows by a reference id, binding
  // some of their parameters, and handlers that call a workflow or a tool.
  const tool: ManifestType = {
    kind: 'call',
    id: { reference: 'workflow' },
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        params: {
          type: 'object',
          'x-tessere': {
            expression: 'runtime',
            keysOf: { reference: '$id', schema: 'Params.schema', partial: true },
          },
        },
      },
    },
  };
  const tools: Manifest = {
    types: {
      Project: {
        kind: 'project',
        id: 'none',
        schema: {
          type: 'object',
          properties: { Workflows: list(ofKind('workflow')), Callers: list(ofKind('caller')) },
        },
      },
      Workflow: {
        kind: 'workflow',
        id: 'required',
        schema: {
          type: 'object',
          properties: {
            Params: { type: 'object', properties: { schema: { type: 'object' } } },
            Tools: list(ofType('Tool')),
          },
        },
        types: { Tool: tool },
      },
      Caller: {
        kind: 'caller',
        id: 'required',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { first: { type: 'string' }, second: { type: 'string' } },
          'x-tessere': { exactlyOne: ['first', 'second'] },
        },
      },
      Optional: {
        kind: 'caller',
        id: 'required',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { first: { type: 'string' }, second: { type: 'string' } },
          'x-tessere': { atMostOne: ['first', 'second'] },
        },
      },
    },
  };
  const toolValidator = new Validator([tools], engines, 'Project');
  const params =
    'Params {\n schema = {\n type = "object"\n properties = {\n a = { type = "string" }\n b = { type = "string" }\n }\n required = ["a", "b"]\n }\n }';
  const run = (source: string) =>
    toolValidator.validate(parse(source)).map(({ code, message }) => `${code}: ${message}`);
  const workflows = (...bodies: string[]) => `Project {\n Workflows [\n ${bodies.join('\n')}\n ]\n}`;

  it('checks partial keys against the parameters, without the required ones', () => {
    const callee = `Workflow(callee) {\n ${params}\n }`;
    expect(
      run(workflows(callee, 'Workflow(w) {\n Tools [\n Tool(@callee) {\n params = {\n a = "x"\n }\n }\n ]\n }')),
    ).toEqual([]);
    expect(
      run(workflows(callee, 'Workflow(w) {\n Tools [\n Tool(@callee) {\n params = {\n c = "x"\n }\n }\n ]\n }')),
    ).toEqual(["DSL_INVALID_VALUE: 'c' is not one of the Params of @callee. Available: a, b"]);
  });

  it('reports definitions that refer to each other in a cycle, once', () => {
    expect(
      run(
        workflows(
          'Workflow(a) {\n Tools [\n Tool(@b)\n ]\n }',
          'Workflow(b) {\n Tools [\n Tool(@a)\n ]\n }',
          'Workflow(c) {\n Tools [\n Tool(@c)\n ]\n }',
          'Workflow(d) {\n Tools [\n Tool(@a)\n ]\n }',
        ),
      ),
    ).toEqual([
      'DSL_REFERENCE_CYCLE: These definitions refer to each other in a cycle: @a → @b → @a',
      'DSL_REFERENCE_CYCLE: These definitions refer to each other in a cycle: @c → @c',
    ]);
  });

  it('requires exactly one of the entries a type names', () => {
    const callers = (body: string) => `Project {\n Callers [\n Caller(x) {\n ${body}\n }\n ]\n}`;
    expect(run(callers('first = "1"'))).toEqual([]);
    expect(run(callers(''))).toEqual(['DSL_MISSING_REQUIRED: Caller needs one of: first, second']);
    expect(run(callers('first = "1"\n second = "2"'))).toEqual([
      'DSL_EXCLUSIVE: Caller takes only one of first, second, not first and second',
    ]);
  });

  it('takes none or one of the entries a type names in atMostOne, and reports several', () => {
    const optional = (body: string) => `Project {\n Callers [\n Optional(x) {\n ${body}\n }\n ]\n}`;
    expect(run(optional(''))).toEqual([]);
    expect(run(optional('first = "a"'))).toEqual([]);
    expect(run(optional('first = "a"\n second = "b"'))).toEqual([
      'DSL_EXCLUSIVE: Optional takes only one of first, second, not first and second',
    ]);
  });
});

describe('streams: event names and reserved ids', () => {
  const streams: Manifest = {
    types: {
      Project: {
        kind: 'project',
        id: 'none',
        schema: { type: 'object', properties: { Listeners: list(ofKind('listener')) } },
      },
      Listener: {
        kind: 'listener',
        id: 'required',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            events: { type: 'array', items: { type: 'string' }, 'x-tessere': { events: true } },
            Events: list(ofType('Event')),
          },
        },
        events: { 'request.completed': { level: 'info', message: 'Answered' } },
        types: {
          Event: {
            kind: 'stream-event',
            id: 'required',
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: { on: { type: 'string', 'x-tessere': { events: true } } },
              'x-tessere': { reservedIds: ['start', 'result'] },
            },
            events: { 'tool.started': { level: 'debug', message: 'A tool was called' } },
          },
        },
      },
    },
  };
  const validator = new Validator([streams], engines, 'Project');
  const run = (body: string) =>
    validator
      .validate(parse(`Project {\n Listeners [\n Listener(l) {\n ${body}\n }\n ]\n}`))
      .map(({ code, message }) => `${code}: ${message}`);

  it('accepts names that a type declares, nested types included, and patterns that match one', () => {
    expect(run('events = ["request.completed", "tool.*", "*.started"]')).toEqual([]);
    expect(run('Events [\n Event(status) {\n on = "tool.started"\n }\n ]')).toEqual([]);
  });

  it('reports names that no type declares', () => {
    expect(run('events = ["tool.strated", "tool.*.x"]')).toEqual([
      "DSL_UNKNOWN_EVENT: 'events' names 'tool.strated', which no type declares as an event",
      "DSL_UNKNOWN_EVENT: 'events' names 'tool.*.x', which no type declares as an event",
    ]);
    expect(run('Events [\n Event(status) {\n on = "step.*"\n }\n ]')).toEqual([
      "DSL_UNKNOWN_EVENT: 'on' names 'step.*', which no type declares as an event",
    ]);
  });

  it('reports a block with an id its type reserves', () => {
    expect(run('Events [\n Event(result) {\n on = "tool.started"\n }\n ]')).toEqual([
      "DSL_INVALID_VALUE: Event cannot have the id 'result', which is reserved: start, result",
    ]);
  });
});
