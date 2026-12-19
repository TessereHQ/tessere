import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, IResolver, ServiceModelNode } from '@tessere/core';
import type { Manifest, ManifestSchema, ManifestType } from '@tessere/manifest';
import type { Fix } from './Diagnostics';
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
            'x-tessere': { expression: 'runtime', keysOf: { reference: '$id', schema: 'Params' } },
          },
        },
      },
    },
  },
};

const manifest: Manifest = {
  types: {
    Service: {
      kind: 'service',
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
        properties: { Params: { 'x-tessere': { schema: true } } },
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

const validator = new Validator([manifest], engines, 'Service');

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

// A service with a workflow `w` taking `a`, a connector `conn`, and a listener
// with `listener` in its body.
function project(listener: string): string {
  return `Service
  Workflows
    Workflow(w)
      Params
        a: string
  Connectors
    Connector(conn)
  Listeners
    Listener(l)
${indent(listener, 6)}`;
}

const check = 'Handler(check)\n  Workflow(@w)\n    params\n      a = "x"';

describe('parsing reference blocks', () => {
  it('reads an alias without a body, and a reference id with one', () => {
    const [root] = new Parser('Root\n  Items\n    Item(@a)\n    Item(@b)\n      x = 1', engines).parse();
    const items = root?.children.find(({ name }) => name === 'Items')?.children ?? [];
    expect(items.map(({ id, reference, hasBody }) => [id, reference, hasBody])).toEqual([
      ['a', true, false],
      ['b', true, true],
    ]);
    expect(items[1]?.attributes.map(({ name }) => name)).toEqual(['x']);
  });

  it('reads a block without entries, whose id is not a reference, as an empty block', () => {
    const [root] = new Parser('Root\n  Items\n    Item(a)', engines).parse();
    expect(root?.children[0]?.children[0]).toMatchObject({ id: 'a', reference: false, hasBody: true, children: [] });
  });
});

describe('aliases', () => {
  it('stand for a definition of the same type in an enclosing collection, wherever it is written', () => {
    const routes =
      'Routes\n  Route(r)\n    Handlers\n      Handler(@check)\n      Handler\n        Workflow(@w)\n          params\n            a = "y"';
    expect(
      diagnostics(
        project(`Handlers
${indent(check, 2)}
${routes}`),
      ),
    ).toEqual([]);
    expect(
      diagnostics(
        project(`${routes}
Handlers
${indent(check, 2)}`),
      ),
    ).toEqual([]);
  });

  it('must resolve, and list what they could stand for', () => {
    const source = project(
      `Handlers
${indent(check, 2)}
Routes
  Route(r)
    Handlers
      Handler(@nope)`,
    );
    expect(diagnostics(source)).toEqual([
      "DSL_UNRESOLVED_REFERENCE: No Handler here has the id 'nope'. Available: check",
    ]);
  });

  it('must stand for a definition of the very same type, not one of the same name', () => {
    const source = project(
      `Handlers
${indent(check, 2)}
Routes
  ShadowRoute(r)
    Handlers
      Handler(@check)`,
    );
    expect(diagnostics(source)).toEqual([
      "DSL_UNRESOLVED_REFERENCE: No Handler here has the id 'check'. Available: check",
    ]);
  });

  it('have no body of their own', () => {
    const source = project(
      `Handlers
${indent(check, 2)}
Routes
  Route(r)
    Handlers
      Handler(@check)
        Workflow(@w)`,
    );
    expect(diagnostics(source)).toEqual([
      'DSL_NOT_ALLOWED: Handler(@check) stands for the definition it refers to, so it cannot have a body of its own',
    ]);
  });

  it('are only entries of a collection', () => {
    expect(
      diagnostics(
        project(`Handlers
${indent(check, 2)}
Handler(@check)`),
      ),
    ).toEqual([
      'DSL_NOT_ALLOWED: Handler(@check) stands for another definition, so it can only be an entry of a collection',
    ]);
  });

  it('are never inside the definition they stand for', () => {
    const source = project(
      'Handlers\n  Handler(check)\n    Workflow(@w)\n      params\n        a = "x"\n    Handlers\n      Handler(@check)',
    );
    expect(diagnostics(source)).toEqual(['DSL_NOT_ALLOWED: Handler(@check) is inside the definition it stands for']);
  });

  it('count as their id in their collection', () => {
    const source = project(
      `Handlers
${indent(check, 2)}
Routes
  Route(r)
    Handlers
      Handler(@check)
      Handler(@check)`,
    );
    expect(diagnostics(source)).toEqual(["DSL_DUPLICATE_ID: The id 'check' is already used by another definition"]);
  });
});

describe('ids a collection requires', () => {
  it('needs an id for a block the collection holds, whatever its type says', () => {
    expect(diagnostics(project('Handlers\n  Handler\n    Workflow(@w)\n      params\n        a = "x"'))).toEqual([
      'DSL_ID_REQUIRED: Handler needs an id, as in Handler(my-id)',
    ]);
  });
});

// The script with the edits of a fix made, each within one line.
function applied(source: string, { edits }: Fix): string {
  const lines = source.split('\n');
  for (const { location, text } of [...edits].reverse()) {
    const line = lines[location.line] ?? '';
    lines[location.line] = line.slice(0, location.column) + text + line.slice(location.end?.column ?? location.column);
  }
  return lines.join('\n');
}

describe('blocks with the id of a definition they could stand for (DSL-135)', () => {
  // A route whose handlers are `handlers`, in a listener with the handler `check`.
  const routeWith = (handlers: string) =>
    project(`Handlers
${indent(check, 2)}
Routes
  Route(r)
    Handlers
${indent(handlers, 6)}`);

  it('are reported, and one without entries gets the alias as its fix', () => {
    const source = routeWith('Handler(check)');
    const found = validator.validate(parse(source));
    expect(found.map(({ severity, code, message }) => `${severity} ${code}: ${message}`)).toEqual([
      "warning DSL_SHADOWED_ID: Handler(check) is a new Handler, which holds nothing, not Listener(l)'s Handler 'check': did you mean Handler(@check)?",
      "error DSL_MISSING_REQUIRED: Handler is missing 'Workflow'",
    ]);
    const fix = found.find(({ code }) => code === 'DSL_SHADOWED_ID')?.fixes?.[0];
    if (fix === undefined) {
      throw new Error('Expected a fix');
    }
    expect(fix.title).toBe('Change to Handler(@check)');
    expect(diagnostics(applied(source, fix))).toEqual([]);
  });

  it('are reported without a fix when they have entries, which an alias cannot', () => {
    const found = validator.validate(parse(routeWith(check)));
    expect(found.map(({ severity, code, message }) => `${severity} ${code}: ${message}`)).toEqual([
      "warning DSL_SHADOWED_ID: Handler(check) is a new Handler, not Listener(l)'s Handler 'check': write Handler(@check) to use that one, or give this one another id",
    ]);
    expect(found[0]?.fixes).toBeUndefined();
  });

  it('are not the alias itself, a block with another id, or the definition itself', () => {
    expect(diagnostics(routeWith('Handler(@check)'))).toEqual([]);
    expect(diagnostics(routeWith('Handler(other)\n  Workflow(@w)\n    params\n      a = "y"'))).toEqual([]);
    expect(
      diagnostics(project(`Handlers\n${indent(check, 2)}\nRoutes\n  Route(r)\n    Handlers\n      Handler(@check)`)),
    ).toEqual([]);
  });

  it('are not of another type with the same name', () => {
    expect(
      diagnostics(
        project(`Handlers\n${indent(check, 2)}\nRoutes\n  ShadowRoute(r)\n    Handlers\n      Handler(check)`),
      ),
    ).toEqual([]);
  });

  it('only count a definition in a collection that requires ids, which is there to be reused', () => {
    const calls = '  Workflow(@w)\n    params\n      a = "x"';
    const source = project(`Routes
  Route(r)
    Handlers
      Handler(a)
${indent(calls, 6)}
      Handler(b)
${indent(calls, 6)}
        Handlers
          Handler(a)
${indent(calls, 10)}`);
    expect(diagnostics(source)).toEqual([]);
  });

  it('are not inside the definition whose id they have, which an alias cannot be', () => {
    const source = project(`Handlers
${indent(check, 2)}
    Handlers
${indent(check, 6)}
Routes
  Route(r)
    Handlers
      Handler(@check)`);
    expect(diagnostics(source)).toEqual([]);
  });
});

describe('reference ids', () => {
  const routeWith = (call: string) =>
    project(`Routes
  Route(r)
    Handlers
      Handler
${indent(call, 8)}`);

  it('refer to a definition of their kind, with or without a body', () => {
    expect(diagnostics(routeWith('Workflow(@w)\n  params\n    a = "x"'))).toEqual([]);
  });

  it('check the keys of params against the schema of what they refer to', () => {
    expect(diagnostics(routeWith('Workflow(@w)\n  params\n    b = "x"'))).toEqual([
      "DSL_INVALID_VALUE: 'b' is not one of the Params of @w. Available: a",
      "DSL_MISSING_REQUIRED: 'a' is required by the Params of @w",
    ]);
    expect(diagnostics(routeWith('Workflow(@w)'))).toEqual([
      "DSL_MISSING_REQUIRED: 'a' is required by the Params of @w",
    ]);
  });

  it('must be written as a reference', () => {
    expect(diagnostics(routeWith('Workflow(w)'))).toEqual([
      'DSL_ID_REQUIRED: Workflow refers to a workflow by its id, as in Workflow(@my-id)',
    ]);
    expect(diagnostics(routeWith('Workflow'))).toEqual([
      'DSL_ID_REQUIRED: Workflow refers to a workflow by its id, as in Workflow(@my-id)',
    ]);
  });

  it('must resolve to a definition of their kind', () => {
    expect(diagnostics(routeWith('Workflow(@nope)'))).toEqual([
      "DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'nope'. Available: w",
    ]);
    expect(diagnostics(routeWith('Workflow(@conn)'))).toEqual([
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
      `Routes
  Route(r)
    Handlers
      Handler(@check)
Handlers
${indent(check, 2)}`,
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
            keysOf: { reference: '$id', schema: 'Params', partial: true },
          },
        },
      },
    },
  };
  const tools: Manifest = {
    types: {
      Service: {
        kind: 'service',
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
            Params: { 'x-tessere': { schema: true } },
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
      // A block that gives an attribute, a schema block, or both.
      Some: {
        kind: 'caller',
        id: 'required',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            first: { type: 'string' },
            Shape: { 'x-tessere': { schema: true } },
            other: { type: 'string' },
          },
          'x-tessere': { atLeastOne: ['first', 'Shape'] },
        },
      },
    },
  };
  const toolValidator = new Validator([tools], engines, 'Service');
  const params = 'Params\n  a: string\n  b: string';
  const run = (source: string) =>
    toolValidator.validate(parse(source)).map(({ code, message }) => `${code}: ${message}`);
  const workflows = (...bodies: string[]) => `Service
  Workflows
${indent(bodies.join('\n'), 4)}`;

  it('checks partial keys against the parameters, without the required ones', () => {
    const callee = `Workflow(callee)
${indent(params, 2)}`;
    expect(run(workflows(callee, 'Workflow(w)\n  Tools\n    Tool(@callee)\n      params\n        a = "x"'))).toEqual(
      [],
    );
    expect(run(workflows(callee, 'Workflow(w)\n  Tools\n    Tool(@callee)\n      params\n        c = "x"'))).toEqual([
      "DSL_INVALID_VALUE: 'c' is not one of the Params of @callee. Available: a, b",
    ]);
  });

  it('reports definitions that refer to each other in a cycle, once', () => {
    expect(
      run(
        workflows(
          'Workflow(a)\n  Tools\n    Tool(@b)',
          'Workflow(b)\n  Tools\n    Tool(@a)',
          'Workflow(c)\n  Tools\n    Tool(@c)',
          'Workflow(d)\n  Tools\n    Tool(@a)',
        ),
      ),
    ).toEqual([
      'DSL_REFERENCE_CYCLE: These definitions refer to each other in a cycle: @a → @b → @a',
      'DSL_REFERENCE_CYCLE: These definitions refer to each other in a cycle: @c → @c',
    ]);
  });

  it('requires exactly one of the entries a type names', () => {
    const callers = (body: string) => `Service
  Callers
    Caller(x)
${indent(body, 6)}`;
    expect(run(callers('first = "1"'))).toEqual([]);
    expect(run(callers(''))).toEqual(['DSL_MISSING_REQUIRED: Caller needs one of: first, second']);
    expect(run(callers('first = "1"\nsecond = "2"'))).toEqual([
      'DSL_EXCLUSIVE: Caller takes only one of first, second, not first and second',
    ]);
  });

  it('takes none or one of the entries a type names in atMostOne, and reports several', () => {
    const optional = (body: string) => `Service
  Callers
    Optional(x)
${indent(body, 6)}`;
    expect(run(optional(''))).toEqual([]);
    expect(run(optional('first = "a"'))).toEqual([]);
    expect(run(optional('first = "a"\nsecond = "b"'))).toEqual([
      'DSL_EXCLUSIVE: Optional takes only one of first, second, not first and second',
    ]);
  });

  it('requires at least one of the entries a type names in atLeastOne, and takes several', () => {
    const some = (body: string) => `Service
  Callers
    Some(x)
${indent(body, 6)}`;
    expect(run(some('first = "a"'))).toEqual([]);
    expect(run(some('Shape\n  name: string'))).toEqual([]);
    expect(run(some('first = "a"\nShape\n  name: string'))).toEqual([]);
    expect(run(some('other = "b"'))).toEqual(['DSL_MISSING_REQUIRED: Some needs at least one of: first, Shape']);
  });
});

describe('streams: event names and reserved ids', () => {
  const streams: Manifest = {
    types: {
      Service: {
        kind: 'service',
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
  const validator = new Validator([streams], engines, 'Service');
  const run = (body: string) =>
    validator
      .validate(
        parse(`Service
  Listeners
    Listener(l)
${indent(body, 6)}`),
      )
      .map(({ code, message }) => `${code}: ${message}`);

  it('accepts names that a type declares, nested types included, and patterns that match one', () => {
    expect(run('events = ["request.completed", "tool.*", "*.started"]')).toEqual([]);
    expect(run('Events\n  Event(status)\n    on = "tool.started"')).toEqual([]);
  });

  it('reports names that no type declares', () => {
    expect(run('events = ["tool.strated", "tool.*.x"]')).toEqual([
      "DSL_UNKNOWN_EVENT: 'events' names 'tool.strated', which no type declares as an event",
      "DSL_UNKNOWN_EVENT: 'events' names 'tool.*.x', which no type declares as an event",
    ]);
    expect(run('Events\n  Event(status)\n    on = "step.*"')).toEqual([
      "DSL_UNKNOWN_EVENT: 'on' names 'step.*', which no type declares as an event",
    ]);
  });

  it('reports a block with an id its type reserves', () => {
    expect(run('Events\n  Event(result)\n    on = "tool.started"')).toEqual([
      "DSL_INVALID_VALUE: Event cannot have the id 'result', which is reserved: start, result",
    ]);
  });
});

describe('keys only the runtime sets (DSL-139)', () => {
  // Shaped as a listener's Session, whose id only the runtime sets
  // (EXC-004), beside an attribute whose object reserves keys too.
  const reserved: Manifest = {
    types: {
      Service: {
        kind: 'service',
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
            Session: { type: 'object', 'x-tessere': { expression: 'runtime', reservedKeys: ['id'] } },
            data: { type: 'object', 'x-tessere': { expression: 'runtime', reservedKeys: ['id', 'kind'] } },
          },
        },
      },
    },
  };
  const validator = new Validator([reserved], engines, 'Service');
  // Each diagnostic with the line it is reported at, counted from 0: the
  // listener's body starts at line 3.
  const run = (body: string) =>
    validator
      .validate(
        parse(`Service
  Listeners
    Listener(l)
${indent(body, 6)}`),
      )
      .map(({ code, message, location }) => `${String(location?.line)}: ${code}: ${message}`);

  it('reports a key of a block that its schema reserves, where it is written', () => {
    expect(run('Session\n  tenant = {{ request }}\n  id = {{ request }}')).toEqual([
      "5: DSL_INVALID_VALUE: Session cannot have 'id', which only the runtime sets",
    ]);
  });

  it('reports a key of an object written as a literal that its schema reserves', () => {
    expect(run('data\n  name = "a"\n  kind = "b"\n  id = "c"')).toEqual([
      "5: DSL_INVALID_VALUE: 'data' cannot have 'kind', which only the runtime sets",
      "6: DSL_INVALID_VALUE: 'data' cannot have 'id', which only the runtime sets",
    ]);
  });

  it("takes keys that aren't reserved, and the reserved keys of an object inside the value", () => {
    expect(run('Session\n  tenant = {{ request }}\n  user\n    id = {{ request }}')).toEqual([]);
    expect(run('data\n  name = "a"\n  nested\n    kind = "b"')).toEqual([]);
  });

  it('leaves an object given as an expression to the runtime, since its keys are known only then', () => {
    expect(run('data = {{ ({ id: "c" }) }}')).toEqual([]);
  });
});

describe('first match: blocks that are never reached', () => {
  const condition: ManifestSchema = { 'x-tessere': { expression: 'runtime' } };
  const firstMatch = (items: ManifestSchema, options: { attribute: string; per?: string }): ManifestSchema => ({
    ...list(items),
    'x-tessere': { firstMatch: options },
  });
  const call: ManifestType = { kind: 'call', id: 'optional', schema: { type: 'object', additionalProperties: false } };
  const matching: Manifest = {
    types: {
      Service: {
        kind: 'service',
        id: 'none',
        schema: { type: 'object', properties: { Listeners: list(ofKind('listener')) } },
      },
      // Shaped as the HTTP listener: reusable responders, which a handler's
      // responders can stand for, and the first of those that matches answers.
      Listener: {
        kind: 'listener',
        id: 'required',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            Responders: list(ofType('Responder', { id: 'required' })),
            Handlers: list(ofType('Handler')),
            Routes: list(ofType('Route')),
            Events: firstMatch(ofType('Event'), { attribute: 'condition', per: 'on' }),
            Matchers: firstMatch(ofType('Matcher'), { attribute: 'condition', per: 'kind' }),
          },
        },
        events: {
          'tool.started': { level: 'debug', message: 'A tool was called' },
          'tool.completed': { level: 'debug', message: 'A tool answered' },
          'call.started': { level: 'debug', message: 'A call started' },
        },
        types: {
          // A handler that calls something answers, so no handler after it
          // runs: an older DSL, which doesn't know stopsAt, ignores it.
          Route: {
            kind: 'route',
            id: 'optional',
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: {
                Handlers: { ...list(ofType('Handler')), 'x-tessere': { stopsAt: ['Workflow', 'Agent'] } },
              },
            },
          },
          Handler: {
            kind: 'handler',
            id: 'optional',
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: {
                Workflow: ofType('Workflow'),
                Agent: ofType('Agent'),
                Responders: firstMatch(ofType('Responder'), { attribute: 'condition' }),
              },
            },
          },
          Workflow: call,
          Agent: call,
          Responder: {
            kind: 'responder',
            id: 'optional',
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: { condition, statusCode: { type: 'integer' } },
            },
          },
          Event: {
            kind: 'stream-event',
            id: 'required',
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: { on: { type: 'string', 'x-tessere': { events: true } }, condition },
            },
          },
          Matcher: {
            kind: 'matcher',
            id: 'required',
            schema: { type: 'object', additionalProperties: false, properties: { kind: {}, condition } },
          },
        },
      },
    },
  };
  const matchValidator = new Validator([matching], engines, 'Service');
  const run = (body: string) =>
    matchValidator
      .validate(
        parse(`Service
  Listeners
    Listener(l)
${indent(body, 6)}`),
      )
      .map(({ severity, code, message }) => `${severity} ${code}: ${message}`);
  const handler = (...responders: string[]) =>
    `Handlers
  Handler
    Responders
${indent(responders.join('\n'), 6)}`;

  it('takes conditions in order, and a last responder without one', () => {
    expect(
      run(
        handler(
          'Responder(found)\n  condition = {{ workflow.found }}',
          'Responder(gone)\n  condition = {{ workflow.gone }}',
          'Responder(missing)\n  statusCode = 404',
        ),
      ),
    ).toEqual([]);
  });

  it('warns about each responder after one without a condition', () => {
    expect(
      run(
        handler(
          'Responder(greeting)\n  statusCode = 200',
          'Responder(missing)\n  condition = {{ !workflow }}',
          'Responder\n  statusCode = 500',
        ),
      ),
    ).toEqual([
      'warning DSL_NO_EFFECT: Responder(missing) is never reached: Responder(greeting) above it has no condition, so it always matches first',
      'warning DSL_NO_EFFECT: This Responder is never reached: Responder(greeting) above it has no condition, so it always matches first',
    ]);
  });

  it('takes a condition that is true as always holding, and names a block without an id', () => {
    expect(run(handler('Responder\n  condition = true', 'Responder(late)\n  statusCode = 200'))).toEqual([
      'warning DSL_NO_EFFECT: Responder(late) is never reached: a Responder above it has a condition that is always true, so it always matches first',
    ]);
  });

  it('judges an alias by the definition it stands for', () => {
    const library =
      'Responders\n  Responder(fallback)\n    statusCode = 500\n  Responder(guard)\n    condition = {{ !workflow }}';
    expect(run(`${library}\n${handler('Responder(@guard)', 'Responder(@fallback)')}`)).toEqual([]);
    expect(run(`${library}\n${handler('Responder(@fallback)', 'Responder(late)\n  statusCode = 200')}`)).toEqual([
      'warning DSL_NO_EFFECT: Responder(late) is never reached: Responder(@fallback) above it has no condition, so it always matches first',
    ]);
    // An alias that stands for nothing may or may not match, so it hides nothing.
    expect(run(`${library}\n${handler('Responder(@nothing)', 'Responder(late)\n  statusCode = 200')}`)).toEqual([
      "error DSL_UNRESOLVED_REFERENCE: No Responder here has the id 'nothing'. Available: fallback, guard, late",
    ]);
  });

  it('lets blocks compete only for the events their on takes', () => {
    const events = (...blocks: string[]) => `Events
${indent(blocks.join('\n'), 2)}`;
    expect(run(events('Event(started)\n  on = "tool.started"', 'Event(completed)\n  on = "tool.completed"'))).toEqual(
      [],
    );
    expect(
      run(
        events(
          'Event(guarded)\n  on = "tool.*"\n  condition = {{ event.data.tool }}',
          'Event(started)\n  on = "tool.started"',
        ),
      ),
    ).toEqual([]);
    expect(run(events('Event(started)\n  on = "*.started"', 'Event(tool)\n  on = "tool.started"'))).toEqual([
      'warning DSL_NO_EFFECT: Event(tool) is never reached: Event(started) above it has no condition, and takes every event that Event(tool) takes',
    ]);
    expect(
      run(
        events(
          'Event(started)\n  on = "tool.started"',
          'Event(completed)\n  on = "tool.completed"',
          'Event(any)\n  on = "tool.*"',
        ),
      ),
    ).toEqual([
      'warning DSL_NO_EFFECT: Event(any) is never reached: Event(started) and Event(completed) above it have no condition, and between them take every event that Event(any) takes',
    ]);
  });

  it('leaves a block that takes no known event to the check of event names', () => {
    expect(
      run(`Events
  Event(any)
    on = "tool.*"
  Event(typo)
    on = "tool.strated"`),
    ).toEqual(["error DSL_UNKNOWN_EVENT: 'on' names 'tool.strated', which no type declares as an event"]);
  });

  it('warns about each block after one that gives an entry of stopsAt (DSL-136)', () => {
    const route = (...handlers: string[]) => `Routes
  Route
    Handlers
${indent(handlers.join('\n'), 6)}`;
    const answers = 'Responders\n  Responder\n    statusCode = 200';
    const guard = `Handler(guard)\n${indent('Responders\n  Responder\n    condition = {{ !workflow }}', 2)}`;
    expect(run(route(guard, `Handler(main)\n  Workflow\n${indent(answers, 2)}`))).toEqual([]);
    expect(
      run(
        route(
          guard,
          `Handler(main)\n  Workflow\n${indent(answers, 2)}`,
          `Handler(late)\n${indent(answers, 2)}`,
          `Handler\n  Agent\n${indent(answers, 2)}`,
        ),
      ),
    ).toEqual([
      'warning DSL_NO_EFFECT: Handler(late) is never reached: Handler(main) above it has a Workflow, so no Handler after it runs',
      'warning DSL_NO_EFFECT: This Handler is never reached: Handler(main) above it has a Workflow, so no Handler after it runs',
    ]);
    expect(run(route(`Handler\n  Agent\n${indent(answers, 2)}`, `Handler(late)\n${indent(answers, 2)}`))).toEqual([
      'warning DSL_NO_EFFECT: Handler(late) is never reached: a Handler above it has an Agent, so no Handler after it runs',
    ]);
    // A block that gives none of the entries may or may not answer, whatever
    // it holds, so the blocks after it run.
    expect(
      run(route(`Handler(open)\n${indent(answers, 2)}`, `Handler(main)\n  Workflow\n${indent(answers, 2)}`)),
    ).toEqual([]);
  });

  it('judges an alias by the definition it stands for, for stopsAt too', () => {
    const answers = 'Responders\n  Responder\n    statusCode = 200';
    const refuses = 'Responders\n  Responder\n    condition = {{ !workflow }}\n    statusCode = 400';
    const library = `Handlers
  Handler(check)
    Workflow
${indent(answers, 4)}
  Handler(request-id)
${indent(refuses, 4)}
  Handler(bearer-token)
${indent(refuses, 4)}`;
    expect(
      run(`${library}
Routes
  Route
    Handlers
      Handler(@check)
      Handler(late)
${indent(answers, 8)}`),
    ).toEqual([
      'warning DSL_NO_EFFECT: Handler(late) is never reached: Handler(@check) above it has a Workflow, so no Handler after it runs',
    ]);
    // Checks that call nothing, before the handler that calls, as the
    // petstore example's routes have them.
    expect(
      run(`${library}
Routes
  Route
    Handlers
      Handler(@request-id)
      Handler(@bearer-token)
      Handler(main)
        Workflow
${indent(answers, 8)}`),
    ).toEqual([]);
  });

  it('compares the values of another attribute, as given', () => {
    const matchers = (...blocks: string[]) => `Matchers
${indent(blocks.join('\n'), 2)}`;
    expect(run(matchers('Matcher(a)\n  kind = "x"', 'Matcher(b)\n  kind = "y"'))).toEqual([]);
    expect(
      run(
        matchers(
          'Matcher(a)\n  kind = "x"',
          'Matcher(b)\n  kind = "y"\n  condition = true',
          'Matcher(c)\n  kind = ["x", "y"]',
        ),
      ),
    ).toEqual([
      'warning DSL_NO_EFFECT: Matcher(c) is never reached: Matcher(a) and Matcher(b) above it have no condition, or one that is always true, and between them have every kind that Matcher(c) has',
    ]);
    expect(
      run(
        matchers(
          'Matcher(a)\n  kind = "x"\n  condition = true',
          'Matcher(b)\n  kind = "y"\n  condition = true',
          'Matcher(c)\n  kind = ["x", "y"]',
          'Matcher(d)\n  kind = "x"',
        ),
      ),
    ).toEqual([
      'warning DSL_NO_EFFECT: Matcher(c) is never reached: Matcher(a) and Matcher(b) above it each have a condition that is always true, and between them have every kind that Matcher(c) has',
      'warning DSL_NO_EFFECT: Matcher(d) is never reached: Matcher(a) above it has a condition that is always true, and has every kind that Matcher(d) has',
    ]);
  });
});

describe('blocks that match by values, and blocks that take no id', () => {
  // Shaped as a switch: cases tried in order, each matching the values of
  // its equals or its oneOf, and running one step, written without an id.
  const switching: Manifest = {
    types: {
      Service: {
        kind: 'service',
        id: 'none',
        schema: { type: 'object', properties: { Switches: list(ofType('Switch')) } },
      },
      Switch: {
        kind: 'step',
        id: 'required',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            value: { 'x-tessere': { expression: 'runtime' } },
            Cases: { ...list(ofType('Case')), 'x-tessere': { matchesValues: ['equals', 'oneOf'] } },
          },
        },
        types: {
          Case: {
            kind: 'case',
            id: 'optional',
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: {
                // An expression here can't be judged.
                equals: { 'x-tessere': { expression: 'runtime' } },
                oneOf: { type: 'array' },
                Step: {
                  type: 'array',
                  maxItems: 1,
                  items: { 'x-tessere': { component: { kind: 'step' }, noId: true } },
                  'x-tessere': { inline: true },
                },
              },
            },
          },
        },
      },
      // A step type that needs an id wherever a collection doesn't refuse one.
      Data: {
        kind: 'step',
        id: 'required',
        schema: { type: 'object', additionalProperties: false, properties: { resolver: {} } },
      },
    },
  };
  const validator = new Validator([switching], engines, 'Service');
  const run = (cases: string) =>
    validator
      .validate(
        parse(`Service
  Switches
    Switch(pick)
      value = {{ 1 }}
      Cases
${indent(cases, 8)}`),
      )
      .map(({ severity, code, message }) => `${severity} ${code}: ${message}`);

  it('takes a block without an id where the collection refuses one, whatever its type says, and refuses one with an id', () => {
    expect(run('Case(a)\n  equals = 1\n  Data\n    resolver = 1')).toEqual([]);
    expect(run('Case(a)\n  equals = 1\n  Data(one)\n    resolver = 1')).toEqual([
      "error DSL_ID_REQUIRED: Data takes no id in Case: its value isn't stored under an id of its own",
    ]);
  });

  it('warns about a value that a block above takes first, about a block that is never reached, and about a value given twice', () => {
    expect(
      run(
        [
          'Case(premium)',
          '  oneOf = ["gold", "platinum"]',
          'Case',
          '  oneOf = ["silver", "gold"]',
          'Case(again)',
          '  oneOf = ["silver", "platinum"]',
          'Case(twice)',
          '  oneOf = ["bronze", "bronze"]',
        ].join('\n'),
      ),
    ).toEqual([
      'warning DSL_NO_EFFECT: "gold" never matches this Case: Case(premium) above it takes it first',
      'warning DSL_NO_EFFECT: Case(again) is never reached: Case(premium) and a Case above it between them take every value that Case(again) matches',
      'warning DSL_NO_EFFECT: Case(twice) gives "bronze" twice',
    ]);
  });

  it('tells values apart as === does, and judges no block whose values are not all literals', () => {
    expect(run('Case(one)\n  equals = 1\nCase(text)\n  equals = "1"\nCase(none)\n  equals = null')).toEqual([]);
    expect(run('Case(any)\n  equals = {{ 1 }}\nCase(one)\n  equals = 1\nCase(again)\n  equals = 1')).toEqual([
      'warning DSL_NO_EFFECT: Case(again) is never reached: Case(one) above it takes every value that Case(again) matches',
    ]);
  });
});
