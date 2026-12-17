import { describe, expect, it } from '@jest/globals';
import type { Manifest } from '@tessere/manifest';
import { describeSchema, LanguageService } from './LanguageService';

// Hover documentation from manifests of the test's own (NFR-018), shaped as
// the standard listener's are: inline collections in the root, a data child,
// a collection of a nested type, a component child whose name resolves to a
// nested type before a top-level one, and a schema block.

const listener: Manifest = {
  types: {
    Service: {
      kind: 'service',
      id: 'none',
      description: 'The root of a script.',
      schema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The name of the service.' },
          authors: {
            type: 'array',
            items: {
              type: 'object',
              properties: { name: { type: 'string' }, email: { type: 'string', format: 'email' } },
            },
          },
          Listeners: {
            type: 'array',
            items: { 'x-tessere': { component: { kind: 'listener' } } },
            'x-tessere': { inline: true },
          },
          Workflows: {
            type: 'array',
            items: { 'x-tessere': { component: { kind: 'workflow' } } },
            'x-tessere': { inline: true },
          },
        },
        additionalProperties: false,
      },
    },
    HttpListener: {
      kind: 'listener',
      id: 'required',
      description: 'Receives HTTP requests and routes them to workflows.',
      schema: {
        type: 'object',
        properties: {
          description: { type: 'string' },
          Config: {
            type: 'object',
            properties: {
              port: { type: 'integer', minimum: 1, maximum: 65535, 'x-tessere': { expression: 'instantiation' } },
              host: { type: 'string', default: '0.0.0.0' },
              drainTimeout: {
                type: 'integer',
                minimum: 0,
                default: 10000,
                description: 'Milliseconds to let requests in flight finish when the service stops.',
              },
            },
            required: ['port'],
            additionalProperties: false,
          },
          Routes: { type: 'array', minItems: 1, items: { 'x-tessere': { component: { type: 'Route' } } } },
          Handlers: { type: 'array', items: { 'x-tessere': { component: { type: 'Handler' }, id: 'required' } } },
          Session: { type: 'object', 'x-tessere': { expression: 'runtime' } },
        },
        required: ['Config', 'Routes'],
        additionalProperties: false,
      },
      types: {
        Route: {
          kind: 'route',
          id: 'required',
          description: 'Which requests it matches, and the handler that answers them.',
          schema: {
            type: 'object',
            properties: {
              method: { enum: ['GET', 'POST'] },
              path: { type: 'string', pattern: '^/' },
              Handler: { 'x-tessere': { component: { type: 'Handler' } } },
            },
            required: ['method', 'path'],
          },
        },
        Handler: {
          kind: 'handler',
          id: 'optional',
          schema: { type: 'object', properties: { Workflow: { 'x-tessere': { component: { type: 'Workflow' } } } } },
          types: {
            Workflow: {
              kind: 'call',
              id: { reference: 'workflow' },
              description: 'Calls a workflow.',
              schema: { type: 'object', properties: { params: { type: 'object' } } },
            },
          },
        },
      },
    },
    KafkaListener: { kind: 'listener', id: 'required', schema: { type: 'object' } },
  },
};

const workflows: Manifest = {
  types: {
    Workflow: {
      kind: 'workflow',
      id: 'required',
      description: 'Runs steps.',
      schema: {
        type: 'object',
        properties: {
          resolver: { 'x-tessere': { expression: 'runtime' } },
          connector: { type: 'string', 'x-tessere': { reference: 'connector' } },
          Params: { type: 'object', description: 'What it is called with.', 'x-tessere': { schema: true } },
        },
      },
    },
  },
};

const service = new LanguageService({
  components: [
    { package: '@acme/listener-http', manifest: listener },
    { package: '@acme/workflow', manifest: workflows },
  ],
});

// The hover at the `|` of a script, which the script doesn't hold.
function hoverAt(script: string): string | undefined {
  const lines = script.split('\n');
  const line = lines.findIndex((text) => text.includes('|'));
  const column = lines[line]?.indexOf('|') ?? -1;
  const offset = script.indexOf('|');
  const source = script.slice(0, offset) + script.slice(offset + 1);
  return service.hover(source, { line, column })?.contents;
}

const SCRIPT = `Service
  name = "Shop"

  HttpListener(api)
    Config
      port = 8080
      drainTimeout = 500

    Routes
      Route(root)
        method = "GET"
        path = "/"
        Handler
          Workflow(@greet)

  Workflow(greet)
    Params
      name: string
`;

// The script with a | before the first `word` of line `line` (from 0).
function at(line: number, word: string): string {
  const lines = SCRIPT.split('\n');
  lines[line] = (lines[line] ?? '').replace(word, `|${word}`);
  return lines.join('\n');
}

describe('LanguageService.hover', () => {
  it("describes a block's type: what it is, its id, where it is written, and its entries", () => {
    const hover = hoverAt(at(3, 'HttpListener'));
    expect(hover).toContain('**HttpListener** · listener · `@acme/listener-http`');
    expect(hover).toContain('Receives HTTP requests and routes them to workflows.');
    expect(hover).toContain(
      '| Parameters | Description |\n| :--- | :--- |\n| **`id!`** | Its id, as in `HttpListener(id)` |',
    );
    expect(hover).toContain('Written in `Service`, as one of its `Listeners`.');
    expect(hover).toContain('| Children | Form | Description |');
    expect(hover).toContain('| Attributes | Description |');
    expect(hover).toContain('| **`Config!`** | child | `port!`, `host?`, `drainTimeout?` |');
    expect(hover).toContain('| **`Routes!`** | collection | `Route`, at least 1 |');
    expect(hover).toContain('| **`description?`** | string |');
    expect(hover).toContain('| **`Handlers?`** | collection | `Handler`, each with an id |');
    expect(hover).toContain('| **`Session?`** | child | any attributes, may be an expression, evaluated as it runs |');
  });

  it("escapes a description's bars in a table, and the backslashes just before them, but no other backslash", () => {
    const own = new LanguageService({
      components: [
        {
          manifest: {
            types: {
              Service: {
                kind: 'service',
                id: 'none',
                schema: {
                  type: 'object',
                  properties: { separator: { type: 'string', description: 'Splits on \\| or |, as \\d does' } },
                },
              },
            },
          },
        },
      ],
    });
    expect(own.hover('Service', { line: 0, column: 1 })?.contents).toContain(
      '| **`separator?`** | string — Splits on \\\\\\| or \\|, as \\d does |',
    );
  });

  it('says when an attribute may be given, or must be, as onlyWhen and requiredWhen say (DSL-138)', () => {
    const rules = {
      onlyWhen: { retryCount: { onFailure: ['skip', 'dead-letter'] } },
      requiredWhen: { deadLetter: { onFailure: ['dead-letter'] } },
    };
    const properties = {
      onFailure: { enum: ['retry', 'skip', 'dead-letter'], default: 'retry' },
      retryCount: { type: 'integer' },
      deadLetter: { type: 'string', description: 'The topic.' },
    };
    const own = new LanguageService({
      components: [
        {
          manifest: {
            types: {
              Route: {
                kind: 'route',
                id: 'none',
                schema: { type: 'object', properties, 'x-tessere': rules },
              },
              Queue: {
                kind: 'connector',
                id: 'required',
                schema: { type: 'object' },
                request: { type: 'object', properties, 'x-tessere': rules },
              },
            },
          },
        },
      ],
    });
    const hover = own.hover('Route\n  retryCount = 1\n', { line: 0, column: 1 })?.contents;
    expect(hover).toContain('| **`retryCount?`** | integer, only when `onFailure` is `"skip"` or `"dead-letter"` |');
    expect(hover).toContain(
      '| **`deadLetter?`** | string, required when `onFailure` is `"dead-letter"` — The topic. |',
    );
    expect(own.hover('Route\n  retryCount = 1\n', { line: 1, column: 3 })?.contents).toBe(
      '**retryCount?** · attribute of `Route`\n\ninteger, only when `onFailure` is `"skip"` or `"dead-letter"`',
    );
    const document = own.document('Queue') ?? '';
    expect(document).toContain('| **`retryCount?`** | integer, only when `onFailure` is `"skip"` or `"dead-letter"` |');
    expect(document).toContain(
      '| **`deadLetter?`** | string, required when `onFailure` is `"dead-letter"` — The topic. |',
    );
  });

  it('describes a child that declares no attributes by what it takes', () => {
    expect(hoverAt('Service\n  HttpListener(api)\n    |Session\n')).toBe(
      '**Session?** · child of `HttpListener`\n\nany attributes, may be an expression, evaluated as it runs',
    );
  });

  it('lists the children first, then the attributes, each with the required ones first', () => {
    const hover = hoverAt(at(3, 'HttpListener')) ?? '';
    const tables = hover.slice(hover.indexOf('| Child'));
    expect(tables).toBe(
      [
        '| Children | Form | Description |',
        '| :--- | :--- | :--- |',
        '| **`Config!`** | child | `port!`, `host?`, `drainTimeout?` |',
        '| **`Routes!`** | collection | `Route`, at least 1 |',
        '| **`Handlers?`** | collection | `Handler`, each with an id |',
        '| **`Session?`** | child | any attributes, may be an expression, evaluated as it runs |',
        '',
        '---',
        '',
        '&nbsp;',
        '',
        '| Attributes | Description |',
        '| :--- | :--- |',
        '| **`description?`** | string |',
      ].join('\n'),
    );
  });

  it('describes the root block, with the types its inline collections take', () => {
    const hover = hoverAt(at(0, 'Service'));
    expect(hover).toContain('**Service** · service · `@acme/listener-http`');
    expect(hover).not.toContain('| Parameters');
    expect(hover).toContain('| **`name?`** | string — The name of the service. |');
    expect(hover).toContain('| **`Listeners?`** | blocks in its body | `HttpListener`, `KafkaListener` |');
    expect(hover).toContain('| **`Workflows?`** | blocks in its body | `Workflow` |');
  });

  it('describes a data child and its attributes', () => {
    const hover = hoverAt(at(4, 'Config'));
    expect(hover).toContain('**Config!** · child of `HttpListener`');
    expect(hover).toContain(
      '| **`port!`** | integer, 1 to 65535, may be an expression, evaluated when the service starts |',
    );
    expect(hover).toContain(
      '| **`drainTimeout?`** | integer, from 0, default `10000` — Milliseconds to let requests in flight finish when the service stops. |',
    );
  });

  it('describes an attribute', () => {
    expect(hoverAt(at(5, 'port'))).toBe(
      '**port!** · attribute of `Config`\n\ninteger, 1 to 65535, may be an expression, evaluated when the service starts',
    );
    expect(hoverAt(at(6, 'drainTimeout'))).toContain('Milliseconds to let requests in flight finish');
    expect(hoverAt(at(10, 'method'))).toContain('**method!** · attribute of `Route`\n\none of `"GET"`, `"POST"`');
  });

  it('describes a collection, and the one type it holds', () => {
    const hover = hoverAt(at(8, 'Routes'));
    expect(hover).toContain('**Routes!** · collection of `HttpListener`');
    expect(hover).toContain('Holds `Route`, at least 1.');
    expect(hover).toContain('**Route** · route · `@acme/listener-http`');
  });

  it('lists what the parentheses take, the id that a collection requires included (DSL-109)', () => {
    const route = hoverAt(at(9, 'Route'));
    expect(route).toContain('| **`id!`** | Its id, as in `Route(id)` |');
    // Only a block written directly in a body says where it is written.
    expect(route).not.toContain('Written in');
    const inRoute = hoverAt(at(12, 'Handler'));
    expect(inRoute).toContain('| **`id?`** | Its id, as in `Handler(id)` |');
    const inHandlers = hoverAt('Service\n  HttpListener(api)\n    Handlers\n      |Handler(check)\n');
    expect(inHandlers).toContain('| **`id!`** | Its id, as in `Handler(id)`, which `Handlers` requires |');
    expect(hoverAt('Service\n  HttpListener(api)\n    |Handlers\n')).toContain(
      '| **`id!`** | Its id, as in `Handler(id)`, which `Handlers` requires |',
    );
  });

  it("resolves a block's name among the nested types of the blocks around it first (DSL-070)", () => {
    expect(hoverAt(at(9, 'Route'))).toContain('Which requests it matches');
    const call = hoverAt(at(13, 'Workflow'));
    expect(call).toContain('**Workflow** · call · `@acme/listener-http`');
    expect(call).toContain('| **`@id!`** | The id of the workflow it refers to, as in `Workflow(@id)` |');
    const definition = hoverAt(at(15, 'Workflow'));
    expect(definition).toContain('**Workflow** · workflow · `@acme/workflow`');
    expect(definition).toContain('| **`connector?`** | a reference to a connector, as `@id` |');
    expect(definition).toContain('| **`Params?`** | schema block | What it is called with. |');
  });

  it('describes a schema block, but not the properties it declares', () => {
    expect(hoverAt(at(16, 'Params'))).toContain('**Params** · schema block of `Workflow`\n\nWhat it is called with.');
    expect(hoverAt(at(17, 'name'))).toBeUndefined();
  });

  it('describes the keys of the items of a list', () => {
    const script = 'Service\n  authors\n    - name = "Ada"\n      |email = "ada@example.com"\n';
    expect(hoverAt(script)).toBe('**email?** · attribute of `authors`\n\nstring, format email');
  });

  it('works in a script that has mistakes, and says nothing of what the manifests do not declare', () => {
    const script = 'Service\n  name = "unclosed\n  HttpListener(api)\n    Confi\n    |Config\n';
    expect(hoverAt(script)).toContain('**Config!** · child of `HttpListener`');
    expect(hoverAt('Service\n  HttpListener(api)\n    |Confi\n')).toBeUndefined();
    expect(hoverAt('Service\n  |Nonsense(x)\n')).toBeUndefined();
  });

  it('reads past comments and expressions that span lines', () => {
    const script = `Service
  Workflow(a)
    resolver = {{
  weird = 1
    }}
    /*
  name = "no"
    */
    |connector = @c
`;
    expect(hoverAt(script)).toBe('**connector?** · attribute of `Workflow`\n\na reference to a connector, as `@id`');
  });

  it('describes the blocks of an imported file, by their names among the top-level types', () => {
    expect(hoverAt('|Workflow(quote)\n  Params\n')).toContain('**Workflow** · workflow');
  });

  it('says nothing of a value, an id, or a word that does not start its line', () => {
    expect(hoverAt('Service\n  name = "|Shop"\n')).toBeUndefined();
    expect(hoverAt('Service\n  HttpListener(|api)\n')).toBeUndefined();
    expect(hoverAt('Service\n\n|\n')).toBeUndefined();
  });

  it('can be made from an export', () => {
    const fromExport = LanguageService.fromExport({
      format: 1,
      distribution: { name: '@acme/tessere', version: '1.0.0' },
      dsl: '1.0.0',
      root: 'Service',
      components: [{ package: '@acme/workflow', manifest: workflows }],
      expressions: { default: 'js', engines: { js: { package: '@acme/js', scan: 'code' } } },
    });
    expect(fromExport.hover('Workflow(a)\n', { line: 0, column: 2 })).toMatchObject({ line: 0, start: 0, end: 8 });
  });
});

describe('describeSchema', () => {
  it('says what a value may be, in a few words', () => {
    expect(describeSchema({ type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 })).toBe(
      'a list of string, at least 1, at most 3',
    );
    expect(describeSchema({ type: 'string', minLength: 1, maxLength: 64 })).toBe('string, 1 to 64 characters');
    expect(describeSchema({ type: 'string', minLength: 2 })).toBe('string, at least 2 characters');
    expect(describeSchema({ type: 'string', maxLength: 9 })).toBe('string, at most 9 characters');
    expect(describeSchema({ type: ['string', 'null'] })).toBe('string or null');
    expect(describeSchema({ const: 'v1' })).toBe('`"v1"`');
    expect(describeSchema({ type: 'integer', maximum: 10 })).toBe('integer, up to 10');
    expect(describeSchema({ properties: { a: {} } })).toBe('object');
    expect(describeSchema({ 'x-tessere': { placeholders: true, events: true } })).toBe(
      'may be a placeholder, such as `%env(NAME)%`, names events',
    );
    expect(describeSchema({ 'x-tessere': { expression: 'runtime' } })).toBe(
      'may be an expression, evaluated as it runs',
    );
    expect(describeSchema({ enum: [1, 2, 3, 4, 5, 6, 7, 8, 9] })).toBe(
      'one of `1`, `2`, `3`, `4`, `5`, `6`, `7`, `8`, …',
    );
  });

  // As the brokers of a KafkaConnector, which take a list or one text.
  const brokers = { minItems: 1, minLength: 1, items: { type: 'string', minLength: 1 } };

  it.each([[['array', 'string']], [['string', 'array']]])(
    'names each type of a value that is a text or a list, %j, with the limits beside what they limit',
    (type) => {
      expect(describeSchema({ type, ...brokers, 'x-tessere': { expression: 'instantiation' } })).toBe(
        'string, at least 1 characters, or a list of (string, at least 1 characters), at least 1, ' +
          'may be an expression, evaluated when the service starts',
      );
    },
  );

  it('gives each type of a value its own limits', () => {
    expect(describeSchema({ type: ['string', 'array'], items: { type: 'string' } })).toBe('string or a list of string');
    expect(describeSchema({ type: ['string', 'array'], items: { type: ['string', 'number'] } })).toBe(
      'string or a list of (string or number)',
    );
    expect(describeSchema({ type: ['array', 'null'], maxItems: 3, items: { type: 'string' } })).toBe(
      'null or a list of string, at most 3',
    );
    expect(
      describeSchema({ type: ['integer', 'string'], minimum: 1, maximum: 9, maxLength: 2, pattern: '^\\d+$' }),
    ).toBe('integer, 1 to 9, or string, at most 2 characters, matching `^\\d+$`');
    expect(describeSchema({ type: ['string', 'array'], format: 'uri' })).toBe('string, format uri, or a list');
  });
});
