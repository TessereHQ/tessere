import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from '@jest/globals';
import type { Manifest } from '@tessere/manifest';
import type { ScriptDefinition } from './Definitions';
import { LanguageService } from './LanguageService';
import type { Completion, CompletionContext } from './LanguageService';

// Completion from the manifests of a distribution of the test's own, in
// scripts where `|` marks the cursor.

const manifest: Manifest = {
  types: {
    Project: {
      kind: 'project',
      id: 'none',
      description: 'A service.',
      schema: {
        additionalProperties: false,
        required: ['title'],
        properties: {
          title: { type: 'string', description: 'Its name.' },
          Config: { type: 'object', 'x-tessere': { placeholders: true, expression: 'instantiation' } },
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
      },
    },
    Workflow: {
      kind: 'workflow',
      id: 'required',
      description: 'Steps that run in order.',
      schema: { additionalProperties: false, properties: { description: { type: 'string' } } },
    },
    HttpListener: {
      kind: 'listener',
      id: 'required',
      description: 'Receives HTTP requests.',
      schema: {
        additionalProperties: false,
        required: ['Config', 'Routes'],
        properties: {
          Config: {
            type: 'object',
            additionalProperties: false,
            required: ['port'],
            properties: {
              port: { type: 'integer', minimum: 1, maximum: 65535, 'x-tessere': { expression: 'instantiation' } },
              host: { type: 'string', default: '0.0.0.0' },
              tls: { type: 'boolean' },
            },
          },
          Routes: { type: 'array', minItems: 1, items: { 'x-tessere': { component: { type: 'Route' } } } },
          Handlers: { type: 'array', items: { 'x-tessere': { component: { type: 'Handler' }, id: 'required' } } },
          events: { type: 'array', items: { type: 'string' }, 'x-tessere': { events: true } },
        },
      },
      events: { 'request.received': { level: 'info', message: 'Received a request' } },
      types: {
        Route: {
          kind: 'route',
          id: 'optional',
          schema: {
            additionalProperties: false,
            required: ['method', 'path', 'Handlers'],
            properties: {
              method: { enum: ['GET', 'POST'] },
              path: { type: 'string' },
              Handlers: { type: 'array', items: { 'x-tessere': { component: { type: 'Handler' } } } },
            },
          },
        },
        Handler: {
          kind: 'handler',
          id: 'optional',
          schema: {
            additionalProperties: false,
            properties: {
              Call: { 'x-tessere': { component: { type: 'Call' } } },
              workflow: { 'x-tessere': { reference: 'workflow' } },
            },
          },
        },
        Call: { kind: 'call', id: { reference: 'workflow' }, schema: { additionalProperties: false, properties: {} } },
      },
    },
  },
};

const service = new LanguageService({ components: [{ package: '@acme/web', manifest }], roots: ['Project'] });

const definitions: ScriptDefinition[] = [
  { id: 'quote', type: 'Workflow', kind: 'workflow', location: null, description: 'Prices an order.' },
  { id: 'notify', type: 'Workflow', kind: 'workflow', location: null, description: undefined },
  { id: 'web', type: 'HttpListener', kind: 'listener', location: null, description: undefined },
];

// The completions at the `|` of a script.
async function complete(script: string, context: CompletionContext = {}): Promise<Completion[]> {
  const lines = script.split('\n');
  const line = lines.findIndex((text) => text.includes('|'));
  const column = lines[line]?.indexOf('|') ?? 0;
  return service.complete(script.replace('|', ''), { line, column }, context);
}

// The labels, in the order the list sorts them.
function labels(completions: readonly Completion[]): string[] {
  return [...completions].sort((a, b) => a.order.localeCompare(b.order)).map(({ label }) => label);
}

function find(completions: readonly Completion[], label: string): Completion {
  const found = completions.find((completion) => completion.label === label);
  if (found === undefined) {
    throw new Error(`No completion ${label} among ${completions.map((each) => each.label).join(', ')}`);
  }
  return found;
}

describe('completing an entry', () => {
  it('offers the entries of a block, the required ones first, without those it has', async () => {
    const completions = await complete(`Project
  HttpListener(api)
    Config
      port = 8080
    |`);
    expect(labels(completions)).toEqual(['Routes', 'Handlers', 'events']);
    expect(find(completions, 'Routes')).toMatchObject({ kind: 'collection', detail: 'collection of Route · required' });
  });

  it('writes a collection with its first block and the entries that block requires', async () => {
    const routes = find(await complete('Project\n  HttpListener(api)\n    R|'), 'Routes');
    expect(routes).toMatchObject({
      insert: 'Routes\n  Route\n    method = ${1|"GET","POST"|}\n    path = "$2"\n    Handlers',
      start: 4,
      end: 5,
    });
  });

  it('writes a child with the attributes it requires, and a collection that requires ids with one', async () => {
    const completions = await complete('Project\n  HttpListener(api)\n    |');
    expect(find(completions, 'Config').insert).toBe('Config\n  port = $1');
    expect(find(completions, 'Handlers').insert).toBe('Handlers\n  Handler(${1:id})');
  });

  it('offers the types a collection accepts', async () => {
    const completions = await complete('Project\n  HttpListener(api)\n    Routes\n      |');
    expect(labels(completions)).toEqual(['Route']);
    expect(find(completions, 'Route')).toMatchObject({ kind: 'block', detail: 'route' });
  });

  it('offers the blocks of a body’s inline collections, by kind, after its other entries', async () => {
    const completions = await complete('Project\n  title = "Shop"\n  |');
    expect(labels(completions)).toEqual(['Config', 'HttpListener', 'Workflow']);
    expect(find(completions, 'HttpListener')).toMatchObject({
      detail: 'listener · in Listeners',
      insert: 'HttpListener(${1:id})\n  Config\n  Routes',
    });
    expect(find(completions, 'Workflow').insert).toBe('Workflow(${1:id})');
  });

  it('offers first the blocks of a required inline collection, until the body has one', async () => {
    const required = structuredClone(manifest);
    required.types.Project?.schema.required?.push('Listeners');
    const strict = new LanguageService({ components: [{ manifest: required }] });
    const first = await strict.complete('Project\n  title = "Shop"\n  ', { line: 2, column: 2 });
    expect(labels(first)).toEqual(['HttpListener', 'Config', 'Workflow']);
    const after = await strict.complete('Project\n  title = "Shop"\n  HttpListener(api)\n  ', { line: 3, column: 2 });
    expect(labels(after)).toEqual(['Config', 'HttpListener', 'Workflow']);
  });

  it('takes a column past the end of an empty line as its indentation', async () => {
    const completions = await service.complete('Project\n  HttpListener(api)\n', { line: 2, column: 4 });
    expect(labels(completions)).toEqual(['Config', 'Routes', 'Handlers', 'events']);
  });

  it('offers the attributes of a data child and of an object', async () => {
    const completions = await complete('Project\n  HttpListener(api)\n    Config\n      port = 80\n      |');
    expect(labels(completions)).toEqual(['host', 'tls']);
    expect(find(completions, 'host').insert).toBe('host = ${1:"0.0.0.0"}');
    expect(find(completions, 'tls').insert).toBe('tls = ${1|true,false|}');
  });

  it('offers a block whose id refers to a definition, and completes again after its @', async () => {
    const call = find(
      await complete('Project\n  HttpListener(api)\n    Handlers\n      Handler(h)\n        |'),
      'Call',
    );
    expect(call).toMatchObject({ insert: 'Call(@$1)', again: true });
    const workflow = find(
      await complete('Project\n  HttpListener(api)\n    Handlers\n      Handler(h)\n        |'),
      'workflow',
    );
    expect(workflow).toMatchObject({ insert: 'workflow = @$1', again: true, detail: '@workflow' });
  });

  it('offers the root types first at the top of a file', async () => {
    const completions = await complete('|');
    expect(labels(completions)[0]).toBe('Project');
    expect(labels(completions)).toContain('HttpListener');
  });

  it('documents each entry as a hover over it would', async () => {
    const completions = await complete('Project\n  |');
    expect(find(completions, 'title').documentation()).toContain('Its name.');
    expect(find(completions, 'HttpListener').documentation()).toContain('Receives HTTP requests.');
  });

  it('offers nothing in a block it doesn’t know, nor inside an expression or a comment', async () => {
    expect(await complete('Project\n  Unknown\n    |')).toEqual([]);
    expect(await complete('Project\n  title = {{\n    |\n  }}')).toEqual([]);
    expect(await complete('Project\n  /*\n  |\n  */')).toEqual([]);
  });
});

describe('completing a value', () => {
  it('offers the values its schema allows, after a space it writes itself', async () => {
    const after = await complete('Project\n  HttpListener(api)\n    Routes\n      Route\n        method =|');
    expect(labels(after)).toEqual(['"GET"', '"POST"']);
    expect(find(after, '"GET"')).toMatchObject({ insert: ' "GET"', start: 16, end: 16 });
    const partial = await complete('Project\n  HttpListener(api)\n    Routes\n      Route\n        method = "G|');
    expect(find(partial, '"GET"')).toMatchObject({ insert: '"GET"', start: 17, end: 19 });
  });

  it('finds the value being written in time linear in the length of its line', async () => {
    const started = performance.now();
    const long = await complete(
      `Project\n  HttpListener(api)\n    Routes\n      Route\n        method = "${'G'.repeat(200_000)} "G|`,
    );
    expect(find(long, '"GET"')).toMatchObject({ start: 200_019, end: 200_021 });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('offers true and false, and a default', async () => {
    expect(labels(await complete('Project\n  HttpListener(api)\n    Config\n      tls = |'))).toEqual([
      'true',
      'false',
    ]);
    expect(labels(await complete('Project\n  HttpListener(api)\n    Config\n      host = |'))).toEqual(['"0.0.0.0"']);
  });

  it('offers an expression and placeholders where the scope allows them', async () => {
    expect(labels(await complete('Project\n  HttpListener(api)\n    Config\n      port = |'))).toEqual(['{{ }}']);
    expect(labels(await complete('Project\n  Config\n    key = |'))).toEqual(['{{ }}', '%env()%', '%secret()%']);
    expect(labels(await complete('Project\n  title = |'))).toEqual([]);
  });

  it('offers a reference to each definition of the kind the attribute refers to', async () => {
    const completions = await complete(
      'Project\n  HttpListener(api)\n    Handlers\n      Handler(h)\n        workflow = @q|',
      {
        definitions: () => Promise.resolve(definitions),
      },
    );
    expect(labels(completions)).toEqual(['@quote', '@notify']);
    expect(find(completions, '@quote')).toMatchObject({ kind: 'reference', detail: 'Workflow', start: 19 });
    expect(find(completions, '@quote').documentation()).toContain('Prices an order.');
  });

  it('offers the names of events, in a list too', async () => {
    const completions = await complete('Project\n  HttpListener(api)\n    events = ["request.received", |');
    expect(labels(completions)).toEqual(['"request.received"']);
  });
});

describe('completing an id after Type(@', () => {
  it('offers the definitions of the kind a block’s type refers to, closing its parentheses', async () => {
    const completions = await complete(
      'Project\n  HttpListener(api)\n    Handlers\n      Handler(h)\n        Call(@|',
      { definitions: () => Promise.resolve(definitions) },
    );
    expect(labels(completions)).toEqual(['@quote', '@notify']);
    expect(find(completions, '@quote')).toMatchObject({ insert: '@quote)', start: 13 });
  });

  it('offers, for an alias, the blocks of its type in the file', async () => {
    const completions = await complete(`Project
  HttpListener(api)
    Handlers
      Handler(check)
      Handler(log)
    Routes
      Route
        Handlers
          Handler(@|)`);
    expect(labels(completions)).toEqual(['@check', '@log']);
    expect(find(completions, '@check').insert).toBe('@check');
  });
});

describe('completing the path of an import', () => {
  it('offers the files it can name, closing the quote', async () => {
    const importable = () => Promise.resolve(['./workflows/quote.tess', '../shared/orders.tess']);
    const completions = await complete('Project\n  import "./w|', { importable });
    expect(completions.map(({ label, insert, start }) => [label, insert, start])).toEqual([
      ['./workflows/quote.tess', './workflows/quote.tess"', 10],
      ['../shared/orders.tess', '../shared/orders.tess"', 10],
    ]);
    expect((await complete('Project\n  import "|"', { importable }))[0]?.insert).toBe('./workflows/quote.tess');
  });
});

describe('hovering over a reference', () => {
  it('describes the definition it refers to, or the block of the file with its id', () => {
    const script =
      'Project\n  HttpListener(api)\n    Handlers\n      Handler(check)\n    Routes\n      Route\n        Handlers\n          Handler(@check)\n';
    expect(service.hover('Project\n  x = @quote', { line: 1, column: 8 }, definitions)).toMatchObject({
      contents: '**@quote** · `Workflow(quote)` · workflow\n\nPrices an order.',
      start: 6,
      end: 12,
    });
    expect(service.hover(script, { line: 7, column: 21 })?.contents).toBe(
      '**@check** · `Handler(check)`\n\nDefined on line 4.',
    );
    expect(service.hover('Project\n  x = @nothing', { line: 1, column: 8 }, definitions)).toBeUndefined();
  });

  it('links where the definition is, for an editor to open it at its line and column', () => {
    const file = resolve('/p/workflows/quote.tess');
    const at = [{ ...definitions[0], location: { file, importChain: [], line: 2, column: 2 } } as ScriptDefinition];
    expect(service.hover('Project\n  x = @quote', { line: 1, column: 8 }, at)?.contents).toBe(
      `**@quote** · \`Workflow(quote)\` · workflow\n\nPrices an order.\n\nDefined on [line 3 of \`quote.tess\`](${pathToFileURL(file).href}#L3,3).`,
    );
  });
});

describe('the documentation of a type', () => {
  it('is that of a top-level type, or of a type nested in one', () => {
    expect(service.document('HttpListener')).toContain('**HttpListener** · listener · `@acme/web`');
    expect(service.document('Route')).toContain('**Route** · route');
    expect(service.document('Nothing')).toBeUndefined();
  });
});
