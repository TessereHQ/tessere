import { describe, expect, it } from '@jest/globals';
import { linkManifests } from '@tessere/manifest';
import type { Manifest } from '@tessere/manifest';
import { IdReference, ListValue, NodeKind } from './Node';
import type { Node } from './Node';
import { Parser } from './Parser';
import { shapeTree } from './Shapes';

// A project with workflows, under their name, and named schemas, written
// directly in it; and workflows with a schema block and steps.
const manifest: Manifest = {
  types: {
    Project: {
      kind: 'project',
      id: 'none',
      schema: {
        type: 'object',
        properties: {
          Workflows: { type: 'array', items: { 'x-tessere': { component: { kind: 'workflow' } } } },
          Schemas: { type: 'array', items: { 'x-tessere': { schema: true } }, 'x-tessere': { inline: true } },
        },
      },
    },
    Workflow: {
      kind: 'workflow',
      id: 'required',
      schema: {
        type: 'object',
        properties: {
          Params: { 'x-tessere': { schema: { rules: true } } },
          Steps: { type: 'array', items: { 'x-tessere': { component: { kind: 'step' } } } },
        },
      },
    },
    Step: {
      kind: 'step',
      id: 'required',
      schema: { type: 'object', properties: { source: {} } },
    },
  },
};

const topLevel = linkManifests([manifest]);

function shaped(source: string): Node {
  const [root] = new Parser(source).parse();
  if (root === undefined) {
    throw new Error('Expected a root block');
  }
  shapeTree(root, topLevel);
  return root;
}

// The Params of the first workflow, written with these lines below it.
function params(lines: string, header = 'Params'): Node | undefined {
  const below = lines
    .split('\n')
    .map((line) => (line === '' ? line : `        ${line}`))
    .join('\n');
  return shaped(`Project\n  Workflows\n    Workflow(w)\n      ${header}\n${below}`).children[0]?.children[0]
    ?.children[0];
}

function entries(node: Node | undefined): Record<string, unknown> {
  return Object.fromEntries(
    (node?.attributes ?? []).map(({ name, value, synthetic }) => [
      name,
      {
        value: value instanceof ListValue ? value.items : value instanceof IdReference ? `@${value.id}` : value,
        synthetic,
      },
    ]),
  );
}

function property(node: Node | undefined, name: string): Node | undefined {
  return node?.children.find(({ name: each }) => each === 'Properties')?.children.find(({ id }) => id === name);
}

describe('shapeTree', () => {
  it('reads a block under the name of a collection as the collection, with its blocks as its members', () => {
    const root = shaped('Project\n  Workflows\n    Workflow(w)\n      Steps\n        Step(a)\n        Step(b)');
    const [workflows] = root.children;
    expect(workflows).toMatchObject({ kind: NodeKind.Collection, name: 'Workflows' });
    expect(workflows?.children[0]?.children[0]).toMatchObject({
      kind: NodeKind.Collection,
      name: 'Steps',
      children: [{ id: 'a' }, { id: 'b' }],
    });
  });

  it('reads each property into a Property block, required unless it says ? or gives a default', () => {
    const block = params('a: string\nb?: email\nc: integer = 1\n"@d": "x" | "y"\ne?: @s');
    expect(block?.children.map(({ kind, name, synthetic }) => ({ kind, name, synthetic }))).toEqual([
      { kind: NodeKind.Collection, name: 'Properties', synthetic: true },
    ]);
    expect(entries(property(block, 'a'))).toEqual({
      type: { value: '"string"', synthetic: true },
      required: { value: 'true', synthetic: true },
    });
    expect(property(block, 'b')).toMatchObject({ name: 'Property', synthetic: true, optional: true });
    expect(entries(property(block, 'b'))).toEqual({ format: { value: '"email"', synthetic: true } });
    expect(entries(property(block, 'c'))).toEqual({
      type: { value: '"integer"', synthetic: true },
      default: { value: '1', synthetic: true },
    });
    expect(entries(property(block, '@d'))).toEqual({
      enum: { value: ['"x"', '"y"'], synthetic: true },
      required: { value: 'true', synthetic: true },
    });
    expect(entries(property(block, 'e'))).toEqual({ type: { value: '@s', synthetic: true } });
  });

  it('reads [T] and a - item into Items, map(T) into Values, and keeps the keywords written below', () => {
    const block = params('f?: [string]\ng?: map(number)\nh?:\n  minItems = 1\n  - i: string\n      minLength = 2');
    expect(property(block, 'f')?.children).toMatchObject([{ name: 'Items', synthetic: true }]);
    expect(entries(property(block, 'f')?.children[0])).toEqual({ type: { value: '"string"', synthetic: true } });
    expect(property(block, 'g')?.children).toMatchObject([{ name: 'Values', synthetic: true }]);
    const h = property(block, 'h');
    expect(entries(h)).toEqual({ minItems: { value: '1', synthetic: false } });
    expect(h?.children).toMatchObject([{ name: 'Items', synthetic: true, item: false }]);
    expect(entries(property(h?.children[0], 'i'))).toMatchObject({ minLength: { value: '2', synthetic: false } });
  });

  it('reads the type after the header of a schema block, and of a named schema', () => {
    expect(entries(params('description = "x"', 'Params: string'))).toEqual({
      type: { value: '"string"', synthetic: true },
      description: { value: '"x"', synthetic: false },
    });
    const [, schema] = shaped('Project\n  Workflows\n  Schema(code): string').children;
    expect(entries(schema)).toEqual({ type: { value: '"string"', synthetic: true } });
  });

  it('tells the values of a map from a property named Values', () => {
    const block = params('m?: map\n  Values: number\no?:\n  Values: string');
    expect(property(block, 'm')?.children.map(({ name }) => name)).toEqual(['Values']);
    expect(property(property(block, 'o'), 'Values')).toMatchObject({ name: 'Property' });
  });

  it('reads Rules written under their name as the collection they are', () => {
    const block = params('Rules\n  Rule(r)\n    condition = {{ params }}', 'Params: object');
    expect(block?.children[0]).toMatchObject({ kind: NodeKind.Collection, name: 'Rules', children: [{ id: 'r' }] });
  });

  it('leaves the notation outside a schema, for the validator to report', () => {
    const root = shaped('Project\n  Workflows\n    Workflow(w)\n      Steps\n        Step(s)\n          x: string');
    expect(root.children[0]?.children[0]?.children[0]?.children[0]?.children[0]).toMatchObject({
      name: 'x',
      declaration: { type: { kind: 'word', name: 'string' } },
    });
  });

  it('changes nothing in a tree it has shaped, or one whose root type is not known', () => {
    const root = shaped('Project\n  Workflows\n    Workflow(w)\n      Params\n        a: string');
    const before = JSON.stringify(root);
    shapeTree(root, topLevel);
    expect(JSON.stringify(root)).toBe(before);
    const [other] = new Parser('Other\n  Items\n    Item(a)').parse();
    if (other === undefined) {
      throw new Error('Expected a root block');
    }
    shapeTree(other, topLevel);
    expect(other.children[0]?.kind).toBe(NodeKind.Instance);
  });
});
