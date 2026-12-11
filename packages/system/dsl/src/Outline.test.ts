import { describe, expect, it } from '@jest/globals';
import type { Manifest } from '@tessere/manifest';
import { LanguageService } from './LanguageService';
import type { OutlineSymbol } from './LanguageService';

// An outline of a file's blocks, from the manifests of a distribution of the
// test's own.

const manifest: Manifest = {
  types: {
    Project: {
      kind: 'project',
      id: 'none',
      schema: {
        additionalProperties: false,
        properties: {
          title: { type: 'string' },
          Config: { type: 'object' },
          Listeners: {
            type: 'array',
            items: { 'x-tessere': { component: { kind: 'listener' } } },
            'x-tessere': { inline: true },
          },
          Schemas: { type: 'array', items: { 'x-tessere': { schema: true } } },
        },
      },
    },
    HttpListener: {
      kind: 'listener',
      id: 'required',
      schema: {
        additionalProperties: false,
        properties: {
          Routes: { type: 'array', items: { 'x-tessere': { component: { type: 'Route' } } } },
        },
      },
      types: {
        Route: { kind: 'route', id: 'optional', schema: { properties: { Params: { 'x-tessere': { schema: true } } } } },
      },
    },
  },
};

const service = new LanguageService({ components: [{ package: '@acme/components', manifest }] });

// Each symbol as its name, kind and detail, with its children.
type Summary = [string, string, string | undefined, Summary[]];

function summary(symbols: readonly OutlineSymbol[]): Summary[] {
  return symbols.map(({ name, kind, detail, children }) => [name, kind, detail, summary(children)]);
}

describe('the outline of a file', () => {
  it('lists its blocks, each with those inside it, and what the manifests say each is', () => {
    const source = `Project
  title = "Shop"
  Config
    port = 8080
  HttpListener(api)
    Routes
      Route(price)
        Params
          sku: string
          size?: "S" | "M"
          - id: integer
  Schemas
    Schema(address)
      street: string
  Unknown(x)
    Inner`;
    expect(summary(service.symbols(source))).toEqual([
      [
        'Project',
        'block',
        'project',
        [
          ['Config', 'child', undefined, []],
          [
            'HttpListener(api)',
            'block',
            'listener',
            [
              [
                'Routes',
                'collection',
                undefined,
                [
                  [
                    'Route(price)',
                    'block',
                    'route',
                    [
                      [
                        'Params',
                        'schema',
                        undefined,
                        [
                          ['sku', 'property', 'string', []],
                          ['size?', 'property', '"S" | "M"', []],
                          ['id', 'property', 'integer', []],
                        ],
                      ],
                    ],
                  ],
                ],
              ],
            ],
          ],
          [
            'Schemas',
            'schema',
            undefined,
            [['Schema(address)', 'unknown', undefined, [['street', 'property', 'string', []]]]],
          ],
          ['Unknown(x)', 'unknown', undefined, [['Inner', 'unknown', undefined, []]]],
        ],
      ],
    ]);
  });

  it('gives each block the range of its header, and of its body', () => {
    const [project] = service.symbols('Project\n  HttpListener(api)\n    Routes\n      Route\n\nOther');
    expect(project?.children[0]).toMatchObject({
      start: { line: 1, column: 2 },
      end: { line: 3, column: 11 },
      header: { start: { line: 1, column: 2 }, end: { line: 1, column: 19 } },
    });
  });

  it('lists the blocks of a file it can read only in part', () => {
    const symbols = service.symbols('Project\n  HttpListener(api\n    Routes\n      route = ?\n  Config');
    expect(summary(symbols)).toEqual([
      [
        'Project',
        'block',
        'project',
        [
          ['HttpListener(api)', 'block', 'listener', [['Routes', 'collection', undefined, []]]],
          ['Config', 'child', undefined, []],
        ],
      ],
    ]);
  });

  it('describes the types of properties as written', () => {
    const [params] = service.symbols('Params\n  a: [string]\n  b: map(@address)\n  c:\n    type = "string"');
    expect(params?.children.map(({ name, detail }) => `${name} ${detail ?? '-'}`)).toEqual([
      'a [string]',
      'b map(@address)',
      'c -',
    ]);
  });
});
