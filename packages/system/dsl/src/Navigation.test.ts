import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, IResolver } from '@tessere/core';
import type { Manifest } from '@tessere/manifest';
import type { Diagnostic } from './Diagnostics';
import { Dsl } from './Dsl';
import { LanguageService } from './LanguageService';
import { closest } from './Suggestions';

// What an editor needs to move about a script, and to fix what the DSL
// suggests fixes for, from a distribution of the test's own.

function check(): ExpressionCheck {
  return { errors: [], warnings: [], reads: [], readsComplete: true, deterministic: true };
}

function compile(): IResolver {
  throw new Error('not used');
}

const engines: ExpressionEngines = { default: 'js', engines: { js: { scan: 'code', check, compile } } };

const manifest: Manifest = {
  types: {
    Project: {
      kind: 'project',
      id: 'none',
      schema: {
        additionalProperties: false,
        properties: {
          title: { type: 'string' },
          Routes: { type: 'array', items: { 'x-tessere': { component: { kind: 'route' } } } },
          Workflows: { type: 'array', items: { 'x-tessere': { component: { kind: 'workflow' } } } },
          Schemas: { type: 'array', items: { 'x-tessere': { schema: true } } },
        },
      },
    },
    Route: {
      kind: 'route',
      id: 'required',
      schema: {
        additionalProperties: false,
        properties: {
          method: { enum: ['GET', 'POST', 'DELETE'] },
          path: { type: 'string' },
          headers: { type: 'object', additionalProperties: false, properties: { accept: { type: 'string' } } },
          workflow: { 'x-tessere': { reference: 'workflow' } },
          Call: { 'x-tessere': { component: { type: 'Call' } } },
          Retry: { type: 'object', additionalProperties: false, properties: { times: { type: 'integer' } } },
        },
      },
    },
    Call: { kind: 'call', id: { reference: 'workflow' }, schema: { additionalProperties: false, properties: {} } },
    Workflow: { kind: 'workflow', id: 'required', schema: { additionalProperties: false, properties: {} } },
  },
};

function dsl(files: Record<string, string>): Dsl {
  return new Dsl({
    read: (path) => {
      const source = files[path];
      return source === undefined ? Promise.reject(new Error(`No such file: ${path}`)) : Promise.resolve(source);
    },
    manifests: [manifest],
    engines,
    rootType: 'Project',
  });
}

async function diagnosticsOf(script: string): Promise<Diagnostic[]> {
  return (await dsl({ 'main.tess': script }).process('main.tess')).diagnostics;
}

// The fixes of the diagnostics of a script, as their titles and edits.
async function fixesOf(script: string) {
  return (await diagnosticsOf(script)).flatMap(({ fixes }) =>
    (fixes ?? []).map(({ title, edits }) => ({
      title,
      edits: edits.map(({ location, text }) => ({
        from: [location.line, location.column],
        to: [location.end?.line, location.end?.column],
        text,
      })),
    })),
  );
}

describe('the name that was meant', () => {
  it('differs only in case, or in a few edits, and is the only one that close', () => {
    expect(closest('Rotues', ['Routes', 'Workflows'])).toBe('Routes');
    expect(closest('routes', ['Routes'])).toBe('Routes');
    expect(closest('pth', ['path', 'method'])).toBe('path');
    expect(closest('xyz', ['path', 'method'])).toBeUndefined();
    expect(closest('ab', ['ac', 'ad'])).toBeUndefined();
    expect(closest('path', ['path'])).toBeUndefined();
  });
});

describe('the fixes the DSL suggests (DSL-015, DSL-100)', () => {
  it('changes an entry or a type to the one that was meant', async () => {
    expect(
      await fixesOf(`Project
  Rotues
    Rute(a)
      pth = "/"`),
    ).toEqual([{ title: "Change to 'Routes'", edits: [{ from: [1, 2], to: [1, 8], text: 'Routes' }] }]);
    expect(
      await fixesOf(`Project
  Routes
    Rute(a)
      path = "/"`),
    ).toEqual([{ title: "Change to 'Route'", edits: [{ from: [2, 4], to: [2, 8], text: 'Route' }] }]);
    expect(
      await fixesOf(`Project
  Routes
    Route(a)
      pth = "/"
      headers
        acept = "*"`),
    ).toEqual([
      { title: "Change to 'path'", edits: [{ from: [3, 6], to: [3, 9], text: 'path' }] },
      { title: "Change to 'accept'", edits: [{ from: [5, 8], to: [5, 13], text: 'accept' }] },
    ]);
  });

  it('changes an id that nothing has to the one that was meant, in a value and in a header', async () => {
    expect(
      await fixesOf(`Project
  Routes
    Route(a)
      workflow = @pirce
      Call(@prise)
  Workflows
    Workflow(price)`),
    ).toEqual([
      { title: "Change to 'price'", edits: [{ from: [3, 18], to: [3, 23], text: 'price' }] },
      { title: "Change to 'price'", edits: [{ from: [4, 12], to: [4, 17], text: 'price' }] },
    ]);
  });

  it("changes a value to the one of its schema's enum that was meant", async () => {
    expect(
      await fixesOf(`Project
  Routes
    Route(a)
      method = "GTE"`),
    ).toEqual([{ title: 'Change to "GET"', edits: [{ from: [3, 15], to: [3, 20], text: '"GET"' }] }]);
  });

  it('indents an entry, and the lines below it, one level less when it may be indented one level too deep', async () => {
    expect(
      await fixesOf(`Project
  Routes
    Route(a)
      Retry
        times = 3
        headers
          accept = "*"`),
    ).toEqual([
      {
        title: 'Indent it one level less',
        edits: [
          { from: [5, 0], to: [5, 2], text: '' },
          { from: [6, 0], to: [6, 2], text: '' },
        ],
      },
    ]);
  });

  it('suggests nothing when no name is close enough', async () => {
    expect(await fixesOf('Project\n  Routes\n    Route(a)\n      xyz = 1')).toEqual([]);
  });
});

describe('the ids of a script', () => {
  it('are the blocks with ids of their own and the references to ids, in every file, where their ids are', async () => {
    const files = {
      'main.tess': `Project
  Routes
    Route(a)
      workflow = @price
      Call(@price)
  import "./workflows.tess"`,
      'workflows.tess': 'Workflow(price)\nSchema(address)',
    };
    const ids = await dsl(files).ids('main.tess');
    const sites = (list: typeof ids.blocks) =>
      list.map(
        ({ id, type, location }) => `${id} ${type ?? '-'} ${location.file ?? ''}:${location.line}:${location.column}`,
      );
    expect(sites(ids.blocks)).toEqual([
      'a Route main.tess:2:10',
      'price Workflow workflows.tess:0:9',
      'address Schema workflows.tess:1:7',
    ]);
    expect(sites(ids.references)).toEqual(['price - main.tess:3:18', 'price Call main.tess:4:12']);
  });
});

describe('navigating a file', () => {
  const service = new LanguageService({ components: [{ manifest }] });

  it('finds the id at a position, in a header or a reference, without its @', () => {
    const source = 'Project\n  Route(a)\n    workflow = @price\n    Call(@price)';
    expect(service.idAt(source, { line: 1, column: 9 })).toEqual({
      id: 'a',
      reference: false,
      type: 'Route',
      start: 8,
      end: 9,
    });
    expect(service.idAt(source, { line: 2, column: 18 })).toMatchObject({ id: 'price', reference: true, start: 16 });
    expect(service.idAt(source, { line: 3, column: 11 })).toMatchObject({ id: 'price', reference: true, type: 'Call' });
    expect(service.idAt(source, { line: 2, column: 6 })).toBeUndefined();
    // Only at the start of a word.
    expect(service.idAt('Project\n  xRoute(a)', { line: 1, column: 10 })).toBeUndefined();
  });

  it('finds the id at a position in time linear in the length of its line', () => {
    const started = performance.now();
    expect(service.idAt(`Project\n  ${'A'.repeat(200_000)}`, { line: 1, column: 4 })).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('links the files that imports and file placeholders name, but not data URLs or comments', () => {
    const source = [
      'Project',
      '  import "./a.tess"',
      '  // import "./b.tess"',
      "  page = %file('page.html')%",
      '  rates = %json("data:application/json,{}")%',
    ].join('\n');
    expect(service.linksOf(source)).toEqual([
      { path: './a.tess', line: 1, start: 10, end: 18 },
      { path: 'page.html', line: 3, start: 16, end: 25 },
    ]);
  });

  it('marks the keys of objects that the grammar would read as a block or a string', () => {
    const source = `Project
  body
    Customer
      name = "Ada"
    lower
      a = 1
    Upper = 1
  items
    - "@type"
        x = 1`;
    expect(service.semanticTokens(source)).toEqual([
      { line: 2, start: 4, length: 8, type: 'property' },
      { line: 8, start: 6, length: 7, type: 'property' },
    ]);
  });
});
