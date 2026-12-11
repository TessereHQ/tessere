import { describe, expect, it } from '@jest/globals';
import type { ManifestSchema, ManifestType, TypeTable } from '@tessere/manifest';
import { acceptedTypes, enter, formOf, idTakenBy, isDeclared, membersOf, placeOf, takes, written } from './Context';

// The rules of what may be written where, which the validator and an
// editor's hover and completion share.

const step: ManifestType = { kind: 'step', id: 'optional', schema: {} };
const task: ManifestType = { kind: 'task', id: 'required', schema: {} };
const topLevel: TypeTable = { Step: step, Task: task, Other: { kind: 'other', id: 'none', schema: {} } };

describe('the form of an entry (DSL-043)', () => {
  it('is an attribute for a lower-case name, and a collection or a block for an upper-case one', () => {
    expect(formOf('port', { type: 'integer' })).toBe('attribute');
    expect(formOf('Steps', { type: 'array' })).toBe('collection');
    expect(formOf('Steps', { items: {} })).toBe('collection');
    expect(formOf('Config', { type: 'object' })).toBe('block');
    expect(formOf('Unknown', undefined)).toBe('block');
    expect(written('attribute', 'port')).toBe('port = ...');
    expect(written('collection', 'Steps')).toBe('Steps, with its blocks below it');
  });

  it('is declared by a schema that names it, or that takes any', () => {
    expect(isDeclared({ additionalProperties: false, properties: { port: {} } }, 'port')).toBe(true);
    expect(isDeclared({ additionalProperties: false, properties: { port: {} } }, 'host')).toBe(false);
    expect(isDeclared({}, 'host')).toBe(true);
  });
});

describe('the types a place accepts (DSL-070, DSL-071)', () => {
  it('are those of a kind or a name, without those a nearer type of the same name hides', () => {
    const nearer: TypeTable = { Step: { kind: 'other', id: 'none', schema: {} } };
    expect([...acceptedTypes([{ kind: 'step' }, { type: 'Task' }], [topLevel])]).toEqual(['Step', 'Task']);
    expect([...acceptedTypes([{ kind: 'step' }], [nearer, topLevel])]).toEqual([]);
  });

  it('are the members of a collection: its items’ types, or Schema for named schemas', () => {
    expect([...membersOf({ items: { 'x-tessere': { component: { kind: 'task' } } } }, [topLevel])]).toEqual(['Task']);
    expect([...membersOf({ items: { 'x-tessere': { schema: true } } }, [topLevel])]).toEqual(['Schema']);
    expect([...membersOf({ items: {} }, [topLevel])]).toEqual([]);
    expect([...membersOf(undefined, [topLevel])]).toEqual([]);
  });
});

describe('what a block takes', () => {
  const schema: ManifestSchema = {
    additionalProperties: false,
    properties: {
      port: {},
      Config: { type: 'object' },
      Tasks: { type: 'array', items: { 'x-tessere': { component: { kind: 'task' } } } },
      Steps: { type: 'array', items: { 'x-tessere': { component: { kind: 'step' } } }, 'x-tessere': { inline: true } },
    },
  };
  const place = placeOf(undefined, topLevel, new Map());
  const known = { ...place, unresolved: false };

  it('is its properties, each in its form, and the blocks of its inline collections', () => {
    expect(takes(schema, known, 'port', 'attribute')).toBe(true);
    expect(takes(schema, known, 'port', 'block')).toBe(false);
    expect(takes(schema, known, 'Config', 'block')).toBe(true);
    expect(takes(schema, known, 'Tasks', 'collection')).toBe(true);
    expect(takes(schema, known, 'Steps', 'collection')).toBe(false);
    expect(takes(schema, known, 'Step', 'block')).toBe(true);
    expect(takes(schema, known, 'Task', 'block')).toBe(false);
  });

  it('is nothing where nothing is known, nor a block of an inline collection in data', () => {
    expect(place.unresolved).toBe(true);
    expect(takes(schema, place, 'port', 'attribute')).toBe(false);
    expect(takes(undefined, known, 'port', 'attribute')).toBe(false);
    expect(takes(schema, { ...known, data: true }, 'Step', 'block')).toBe(false);
  });

  it('is, in its parentheses, what its type and the collection that holds it say (DSL-040, DSL-107, DSL-109)', () => {
    expect(idTakenBy(task)).toEqual({ kind: 'id', required: true, reserved: [] });
    expect(idTakenBy(step)).toEqual({ kind: 'id', required: false, reserved: [] });
    expect(idTakenBy(step, true)).toEqual({ kind: 'id', required: true, reserved: [] });
    expect(idTakenBy({ kind: 'other', id: 'none', schema: {} })).toEqual({ kind: 'none' });
    expect(idTakenBy({ kind: 'other', id: 'none', schema: {} }, true)).toMatchObject({ kind: 'id', required: true });
    expect(idTakenBy({ kind: 'tool', id: { reference: 'agent' }, schema: {} })).toEqual({
      kind: 'reference',
      reference: 'agent',
    });
    expect(idTakenBy({ kind: 'route', id: 'optional', schema: { 'x-tessere': { reservedIds: ['default'] } } })).toEqual(
      { kind: 'id', required: false, reserved: ['default'] },
    );
  });
});

describe('the place inside a property', () => {
  it('adds what its options say to the place around it', () => {
    const root = placeOf(task, topLevel, new Map([['process', { type: 'object', properties: [] }]]));
    expect(root).toMatchObject({ types: [{}, topLevel], unresolved: false, timing: undefined });
    const inner = enter(root, {
      'x-tessere': {
        scope: ['request'],
        instantiationScope: ['process'],
        expression: 'runtime',
        placeholders: true,
        events: true,
        deterministic: true,
      },
    });
    expect(inner).toMatchObject({
      scope: ['request'],
      instantiationScope: ['process'],
      timing: 'runtime',
      placeholders: true,
      fixed: true,
      deterministic: true,
    });
    expect([...inner.shapes.keys()]).toEqual(['process']);
    expect(enter(inner, { 'x-tessere': { scope: ['session'] } })).toMatchObject({ scope: ['request', 'session'] });
    expect(enter(inner, undefined)).toBe(inner);
  });
});
