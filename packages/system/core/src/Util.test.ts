import { ExpressionError } from './Expression';
import { mountUtil, readUtil, standInUtil } from './Util';
import type { UtilEntry } from './Util';

const entry = (value: unknown, varies: UtilEntry['varies'] = false): UtilEntry => ({ value, varies });

describe('mountUtil', () => {
  it('offers frozen copies of the helpers, and leaves the originals as they are', () => {
    const base64 = { encode: (text: string) => Buffer.from(text).toString('base64') };
    const { value } = mountUtil({ base64: entry(base64) });

    const copy = value.base64 as typeof base64;
    expect(copy).not.toBe(base64);
    expect(copy.encode('Ada')).toBe('QWRh');
    expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(copy)).toBe(true);
    expect(Object.isFrozen(copy.encode)).toBe(true);
    expect(Object.isFrozen(base64)).toBe(false);
  });

  it('describes each helper, with its members at any depth', () => {
    const groupBy = () => ({});
    const lodash = Object.assign(() => undefined, { groupBy, VERSION: '4' });
    const { description } = mountUtil({
      lodash: entry(lodash),
      text: { value: { case: { upper: (text: string) => text.toUpperCase() } }, description: 'Text', varies: false },
      version: entry('1.0'),
    });

    expect(description).toEqual({
      lodash: { kind: 'function', members: { groupBy: { kind: 'function' }, VERSION: { kind: 'value' } } },
      text: {
        kind: 'object',
        description: 'Text',
        members: { case: { kind: 'object', members: { upper: { kind: 'function' } } } },
      },
      version: { kind: 'value' },
    });
  });

  it('keeps the properties of a function that has them', () => {
    const lodash = Object.assign((value: unknown) => [value], { head: (list: unknown[]) => list[0] });
    const copy = mountUtil({ lodash: entry(lodash) }).value.lodash as typeof lodash;

    expect(copy(1)).toEqual([1]);
    expect(copy.head([2, 3])).toBe(2);
    expect(copy.name).toBe(lodash.name);
  });

  it('calls each function with the this its caller gives', () => {
    function greet(this: { name: string }) {
      return `Hello ${this.name}`;
    }
    const copy = mountUtil({ greet: entry(greet) }).value.greet as typeof greet;

    expect(copy.call({ name: 'Ada' })).toBe('Hello Ada');
  });

  it('fails an expression whose helper gives a promise', () => {
    const lookup = () => Promise.reject(new Error('down'));
    const copy = mountUtil({ lookup: entry(lookup) }).value.lookup as () => unknown;

    expect(() => copy()).toThrow(ExpressionError);
    expect(() => copy()).toThrow('util.lookup gave a promise: a helper must give its value synchronously');
  });

  it('refuses an async function, at any depth', () => {
    const lookup = { find: async () => Promise.resolve(1) };

    expect(() => mountUtil({ lookup: entry(lookup) })).toThrow(
      'util.lookup.find is an async function: a helper must give its value synchronously',
    );
    expect(() =>
      mountUtil({
        // eslint-disable-next-line @typescript-eslint/require-await
        each: entry(async function* () {
          yield 1;
        }),
      }),
    ).toThrow('util.each is an async function');
  });

  it('refuses a helper that is the instance of a class, and leaves such objects out within one', () => {
    class Formats {
      upper(text: string) {
        return text.toUpperCase();
      }
    }

    expect(() => mountUtil({ formats: entry(new Formats()) })).toThrow(
      'util.formats is neither a function nor a plain object of them',
    );
    const { value, description } = mountUtil({
      text: entry({ formats: new Formats(), pattern: /a/, upper: () => 'A' }),
    });
    expect(Object.keys(value.text as object)).toEqual(['upper']);
    expect(description.text?.members).toEqual({ upper: { kind: 'function' } });
  });

  it('refuses a name that an expression could not write after util.', () => {
    expect(() => mountUtil({ 'to-slug': entry(() => '') })).toThrow(
      "'to-slug' can't be the name of a helper: it must be a name that an expression writes after util.",
    );
    // eslint-disable-next-line @typescript-eslint/no-base-to-string -- a helper's name here, not Object's constructor
    expect(() => mountUtil({ constructor: entry(() => '') })).toThrow("'constructor' can't be the name");
  });

  it('leaves out the properties that lead to the Function constructor or a prototype', () => {
    const helper = { constructor: () => 'no', upper: () => 'A' };
    const { value } = mountUtil({ text: entry(helper) });

    expect(Object.keys(value.text as object)).toEqual(['upper']);
  });

  it('marks what varies: a helper, or the members it names', () => {
    const lodash = { random: () => 0.5, map: () => [], date: { now: () => 0 } };
    const { description } = mountUtil({
      uuid: entry(() => 'id', true),
      lodash: entry(lodash, ['random', 'date.now']),
    });

    expect(description.uuid).toEqual({ kind: 'function', varies: true });
    expect(description.lodash?.members).toEqual({
      random: { kind: 'function', varies: true },
      map: { kind: 'function' },
      date: { kind: 'object', members: { now: { kind: 'function', varies: true } } },
    });
  });

  it('refuses a path in varies that the helper does not have', () => {
    expect(() => mountUtil({ lodash: entry({ map: () => [] }, ['random']) })).toThrow(
      "util.lodash has no member 'random' to mark as varying",
    );
  });

  it('describes the members that descriptions names, at any depth', () => {
    const text = { upper: (value: string) => value.toUpperCase(), case: { lower: (value: string) => value } };
    const { description } = mountUtil({
      text: { value: text, varies: false, descriptions: { upper: 'In capitals.', 'case.lower': 'In lower case.' } },
    });

    expect(description.text).toEqual({
      kind: 'object',
      members: {
        upper: { kind: 'function', description: 'In capitals.' },
        case: { kind: 'object', members: { lower: { kind: 'function', description: 'In lower case.' } } },
      },
    });
    // Stand-ins keep them, as an editor's engine mounts them.
    expect(mountUtil(standInUtil(description)).description).toEqual(description);
  });

  it('refuses a path in descriptions that the helper does not have', () => {
    expect(() =>
      mountUtil({ text: { value: { upper: () => '' }, varies: false, descriptions: { lower: 'No' } } }),
    ).toThrow("util.text has no member 'lower' to describe");
  });

  it('mounts a helper that refers to itself once, without describing it twice', () => {
    const lodash: Record<string, unknown> = { map: () => [] };
    lodash.self = lodash;
    const { value, description } = mountUtil({ lodash: entry(lodash) });
    const copy = value.lodash as Record<string, unknown>;

    expect(copy.self).toBe(copy);
    expect(description.lodash?.members?.self).toEqual({ kind: 'object' });
  });

  it('copies lists as data', () => {
    const { value, description } = mountUtil({ codes: entry(['a', 'b']) });

    expect(value.codes).toEqual(['a', 'b']);
    expect(Object.isFrozen(value.codes)).toBe(true);
    expect(description.codes).toEqual({ kind: 'value' });
  });
});

describe('readUtil', () => {
  const { description } = mountUtil({
    lodash: entry({ groupBy: () => ({}), random: () => 0 }, ['random']),
    uuid: entry(() => 'id', true),
    slugify: entry((text: string) => text),
  });

  it('reads a helper that is mounted', () => {
    expect(readUtil(description, ['lodash', 'groupBy'])).toEqual({ varies: false });
    expect(readUtil(description, ['slugify'])).toEqual({ varies: false });
  });

  it('reports a helper or a member that is not mounted, with those that are', () => {
    expect(readUtil(description, ['slug'])).toEqual({
      varies: false,
      problem: "util has no 'slug'. It has: lodash, slugify, uuid",
    });
    expect(readUtil(description, ['lodash', 'groupByKey']).problem).toBe(
      "util.lodash has no 'groupByKey'. It has: groupBy, random",
    );
  });

  it('shortens a long list of what is mounted', () => {
    const many = Object.fromEntries(
      Array.from({ length: 25 }, (_, index) => [`f${String(index).padStart(2, '0')}`, () => index]),
    );
    const { description: large } = mountUtil({ many: entry(many) });

    expect(readUtil(large, ['many', 'g']).problem).toMatch(/f19 and 5 more$/);
  });

  it('says what varies, and what can reach something that does', () => {
    expect(readUtil(description, ['uuid'])).toEqual({ varies: true });
    expect(readUtil(description, ['lodash', 'random'])).toEqual({ varies: true });
    expect(readUtil(description, ['lodash'])).toEqual({ varies: true });
    expect(readUtil(description, [])).toEqual({ varies: true });
    expect(readUtil(mountUtil({ slugify: entry(() => '') }).description, [])).toEqual({ varies: false });
  });

  it('leaves the members of a member whose members are not known unchecked', () => {
    expect(readUtil(description, ['slugify', 'length'])).toEqual({ varies: false });
  });
});

describe('standInUtil', () => {
  it('gives stand-ins that an engine describes as the helpers', () => {
    const helpers = mountUtil({
      lodash: entry({ groupBy: () => ({}), random: () => 0 }, ['random']),
      uuid: { value: () => 'id', description: 'A random UUID', varies: true },
      version: entry('1'),
    });

    expect(mountUtil(standInUtil(helpers.description)).description).toEqual(helpers.description);
  });

  it('keeps members that are not known unchecked', () => {
    const description = { lodash: { kind: 'object' as const } };
    const mounted = mountUtil(standInUtil(description));

    expect(mounted.description).toEqual(description);
    expect(readUtil(mounted.description, ['lodash', 'groupBy'])).toEqual({ varies: false });
  });

  it('gives stand-ins that throw when they are called', () => {
    const { value } = mountUtil(standInUtil({ slugify: { kind: 'function' } }));

    expect(() => (value.slugify as () => unknown)()).toThrow(
      "util.slugify is a stand-in, for checking expressions: it can't be called",
    );
  });
});
