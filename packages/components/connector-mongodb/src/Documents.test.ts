import { Decimal128, ObjectId } from 'mongodb';
import { DocumentError, DocumentReader, fill, parameterOf } from './Documents';
import type { Context } from './Documents';
import { ValueError } from './Values';

// Reads a document for where it is, and fills it with params.
function sent(value: unknown, context: Context, params: Record<string, unknown> = {}): unknown {
  return fill(new DocumentReader().read(value, context, 'x'), params);
}

function refused(value: unknown, context: Context): DocumentError {
  try {
    new DocumentReader().read(value, context, 'x');
  } catch (error) {
    if (error instanceof DocumentError) {
      return error;
    }
    throw error;
  }
  throw new Error('The document was not refused');
}

describe('parameterOf', () => {
  it('is a whole string of a colon and a name, and nothing else', () => {
    expect(parameterOf(':id')).toBe('id');
    expect(parameterOf(':_a1')).toBe('_a1');
    expect(parameterOf(':')).toBeUndefined();
    expect(parameterOf('::id')).toBeUndefined();
    expect(parameterOf(':1st')).toBeUndefined();
    expect(parameterOf('id :id')).toBeUndefined();
    expect(parameterOf(5)).toBeUndefined();
  });
});

describe('DocumentReader', () => {
  it('gathers the names of the parameters, once each, in the order of their first use', () => {
    const reader = new DocumentReader();
    reader.read({ a: ':b', c: { $in: [':a', ':b'] } }, 'filter', 'filter');
    expect(reader.names).toEqual(['b', 'a']);
  });

  describe('in a filter', () => {
    it('sends the value of a field, and of an operator, as it is', () => {
      expect(
        sent({ status: ':s', total: { $gt: ':min' }, tags: { $in: [':t'] } }, 'filter', { s: 'open', min: 5, t: 'x' }),
      ).toEqual({
        status: 'open',
        total: { $gt: 5 },
        tags: { $in: ['x'] },
      });
    });

    it('sends a value that starts with $ as text, which a filter reads as it is', () => {
      expect(sent({ status: ':s' }, 'filter', { s: '$total' })).toEqual({ status: '$total' });
    });

    it('refuses a parameter as a whole filter, or as one of $and, $or, $nor and $elemMatch', () => {
      expect(refused(':f', 'filter').message).toContain("a parameter can't be a whole filter");
      expect(refused({ $or: [':f'] }, 'filter').path).toBe('x.$or[0]');
      expect(refused({ $and: [{ a: 1 }, ':f'] }, 'filter').message).toContain('whole filter');
      expect(refused({ items: { $elemMatch: ':m' } }, 'filter').path).toBe('x.items.$elemMatch');
    });

    it('reads $and, $or and $nor as lists of filters, and $elemMatch as a filter', () => {
      expect(
        sent({ $nor: [{ a: ':a' }], items: { $elemMatch: { qty: { $gt: ':q' } } } }, 'filter', { a: 1, q: 2 }),
      ).toEqual({
        $nor: [{ a: 1 }],
        items: { $elemMatch: { qty: { $gt: 2 } } },
      });
      expect(refused({ $or: { a: 1 } }, 'filter').message).toBe('$or takes a list of filters');
    });

    it('refuses anything but a document', () => {
      expect(refused([{ a: 1 }], 'filter').message).toContain('a filter must be a document');
      expect(refused('open', 'filter').message).toContain('a filter must be a document');
    });

    it('sends a parameter in $expr inside $literal, so that "$total" is text rather than a field', () => {
      expect(sent({ $expr: { $eq: ['$status', ':s'] } }, 'filter', { s: '$total' })).toEqual({
        $expr: { $eq: ['$status', { $literal: '$total' }] },
      });
      expect(sent({ total: { $expr: ':v' } }, 'filter', { v: 1 })).toEqual({ total: { $expr: { $literal: 1 } } });
    });

    it('refuses the operators that run JavaScript', () => {
      expect(refused({ $where: 'this.a > 1' }, 'filter').path).toBe('x.$where');
      expect(refused({ a: { $where: ':js' } }, 'filter').message).toContain('runs JavaScript on the server');
      expect(refused({ $expr: { $function: { body: ':b', args: [], lang: 'js' } } }, 'filter').path).toBe(
        'x.$expr.$function',
      );
    });
  });

  describe('in an expression', () => {
    it('sends every parameter inside $literal, and what the script wrote as it is', () => {
      expect(sent({ label: ':l', total: '$total', n: 1, list: [':a'] }, 'expression', { l: 'x', a: { k: 1 } })).toEqual(
        {
          label: { $literal: 'x' },
          total: '$total',
          n: 1,
          list: [{ $literal: { k: 1 } }],
        },
      );
    });

    it('sends what $literal holds as it is', () => {
      expect(sent({ $literal: ':v' }, 'expression', { v: '$a' })).toEqual({ $literal: '$a' });
      expect(sent({ $literal: { a: ':v' } }, 'expression', { v: 2 })).toEqual({ $literal: { a: 2 } });
    });

    it('refuses $function and $accumulator', () => {
      expect(refused({ total: { $accumulator: {} } }, 'expression').path).toBe('x.total.$accumulator');
    });
  });

  describe('types the script names', () => {
    it('converts a literal when it is read, and a parameter when it is filled', () => {
      const reader = new DocumentReader();
      const template = reader.read(
        { _id: { $oid: '6b02bd200000000000000001' }, total: { $numberDecimal: ':t' } },
        'filter',
        'filter',
      );
      const value = fill(template, { t: '1.50' }) as { _id: ObjectId; total: Decimal128 };
      expect(value._id).toBeInstanceOf(ObjectId);
      expect(value.total.toString()).toBe('1.50');
    });

    it('refuses a literal that is not of its type, naming where', () => {
      const error = refused({ _id: { $oid: 'nope' } }, 'filter');
      expect(error.path).toBe('x._id.$oid');
      expect(error.message).toBe('x._id.$oid must be an ObjectId: 24 hexadecimal digits');
    });

    it('fails for a parameter that is not of its type, naming it', () => {
      expect(() => sent({ _id: { $oid: ':id' } }, 'filter', { id: 'nope' })).toThrow('params.id must be an ObjectId');
    });

    it('sends a typed parameter in an expression inside $literal', () => {
      const value = sent({ $eq: ['$_id', { $oid: ':id' }] }, 'expression', { id: '6b02bd200000000000000001' }) as {
        $eq: [string, { $literal: unknown }];
      };
      expect(value.$eq[1].$literal).toBeInstanceOf(ObjectId);
    });

    it('takes an object of more than one key, or one not a type, as a document', () => {
      expect(sent({ a: { $oid: 'x', b: 1 } }, 'data')).toEqual({ a: { $oid: 'x', b: 1 } });
      expect(sent({ $date: '2026-11-23' }, 'names')).toEqual({ $date: '2026-11-23' });
    });
  });

  describe('in an update', () => {
    it("sends the values of an update operator's fields as data", () => {
      expect(
        sent({ $set: { status: ':s', 'items.0.qty': ':q' }, $inc: { n: 1 } }, 'update', { s: '$x', q: 2 }),
      ).toEqual({
        $set: { status: '$x', 'items.0.qty': 2 },
        $inc: { n: 1 },
      });
    });

    it('refuses a parameter as a whole update, or as what an operator holds', () => {
      expect(refused(':u', 'update').message).toContain("a parameter can't be a whole update");
      expect(refused({ $set: ':doc' }, 'update').path).toBe('x.$set');
    });

    it('refuses a field that is not an operator, and an operator of anything but fields', () => {
      expect(refused({ status: 'paid' }, 'update').message).toContain('an update is made of update operators');
      expect(refused({ $set: [1] }, 'update').message).toBe('$set takes a document of fields, as { "status": "paid" }');
      expect(refused('x', 'update').message).toContain('an update must be a document of update operators');
    });

    it('refuses a parameter as a new name in $rename', () => {
      expect(refused({ $rename: { a: ':b' } }, 'update').message).toContain('MongoDB reads the names');
    });

    it('refuses a document from params in $pull, whose keys would be conditions, and sends any other value', () => {
      expect(sent({ $pull: { tags: ':t' } }, 'update', { t: 'old' })).toEqual({ $pull: { tags: 'old' } });
      expect(sent({ $pull: { items: { sku: ':s' } } }, 'update', { s: 'a' })).toEqual({
        $pull: { items: { sku: 'a' } },
      });
      expect(() => sent({ $pull: { items: ':i' } }, 'update', { i: {} })).toThrow(
        "params.i can't be a document here, where $pull would read its keys as conditions",
      );
      expect(sent({ $pull: { ids: { $oid: ':id' } } }, 'update', { id: '6b02bd200000000000000001' })).toEqual({
        $pull: { ids: expect.any(ObjectId) as unknown },
      });
      expect(sent({ $pull: { ids: [':a'] } }, 'update', { a: 1 })).toEqual({ $pull: { ids: [1] } });
    });

    it('reads a list as a pipeline, whose stages are expressions', () => {
      expect(sent([{ $set: { total: { $add: ['$total', ':n'] } } }], 'update', { n: 1 })).toEqual([
        { $set: { total: { $add: ['$total', { $literal: 1 }] } } },
      ]);
    });
  });

  describe('in a pipeline', () => {
    it('reads $match as a filter, $limit and $skip as counts, and other stages as expressions', () => {
      expect(
        sent(
          [{ $match: { status: ':s' } }, { $skip: ':skip' }, { $limit: 10 }, { $project: { label: ':s' } }],
          'pipeline',
          { s: 'open', skip: 20 },
        ),
      ).toEqual([
        { $match: { status: 'open' } },
        { $skip: 20 },
        { $limit: 10 },
        { $project: { label: { $literal: 'open' } } },
      ]);
    });

    it('refuses a parameter as a pipeline or a stage', () => {
      expect(refused(':p', 'pipeline').message).toContain("a parameter can't be a pipeline or a stage");
      expect(refused([':stage'], 'pipeline').path).toBe('x[0]');
      expect(refused([{ $lookup: ':l' }], 'pipeline').path).toBe('x[0].$lookup');
    });

    it('refuses a stage that is not a document of one key that starts with $', () => {
      expect(refused([{ $match: {}, $limit: 1 }], 'pipeline').message).toContain('a stage is a document of one key');
      expect(refused([{ match: {} }], 'pipeline').path).toBe('x[0]');
      expect(refused(['$match'], 'pipeline').path).toBe('x[0]');
      expect(refused({ $match: {} }, 'pipeline').message).toContain('a pipeline must be a list of stages');
      expect(refused('x', 'pipeline').message).toContain('a pipeline must be a list of stages');
    });

    it('refuses $out and $merge, since aggregate only reads', () => {
      expect(refused([{ $match: {} }, { $out: 'copy' }], 'pipeline').path).toBe('x[1].$out');
      expect(refused([{ $merge: { into: 'copy' } }], 'pipeline').message).toContain('aggregate only reads');
    });

    it('reads $lookup by its keys: a pipeline, variables that are expressions, and names', () => {
      expect(
        sent(
          [
            {
              $lookup: {
                from: 'customers',
                let: { id: ':id' },
                pipeline: [{ $match: { $expr: { $eq: ['$_id', '$$id'] }, active: ':active' } }],
                as: 'buyer',
              },
            },
          ],
          'pipeline',
          { id: 1, active: true },
        ),
      ).toEqual([
        {
          $lookup: {
            from: 'customers',
            let: { id: { $literal: 1 } },
            pipeline: [{ $match: { $expr: { $eq: ['$_id', '$$id'] }, active: true } }],
            as: 'buyer',
          },
        },
      ]);
      expect(refused([{ $lookup: { from: ':c', as: 'x' } }], 'pipeline').path).toBe('x[0].$lookup.from');
    });

    it('reads $facet as pipelines, $unionWith as a name or a pipeline, and $sort and $unwind as names', () => {
      expect(sent([{ $facet: { open: [{ $match: { status: ':s' } }] } }], 'pipeline', { s: 'open' })).toEqual([
        { $facet: { open: [{ $match: { status: 'open' } }] } },
      ]);
      expect(sent([{ $unionWith: 'archive' }], 'pipeline')).toEqual([{ $unionWith: 'archive' }]);
      expect(sent([{ $unionWith: { coll: 'archive', pipeline: [{ $limit: ':n' }] } }], 'pipeline', { n: 1 })).toEqual([
        { $unionWith: { coll: 'archive', pipeline: [{ $limit: 1 }] } },
      ]);
      expect(refused([{ $sort: { total: ':dir' } }], 'pipeline').path).toBe('x[0].$sort.total');
      expect(refused([{ $unwind: ':path' }], 'pipeline').path).toBe('x[0].$unwind');
      expect(refused([{ $facet: { a: 'x' } }], 'pipeline').path).toBe('x[0].$facet.a');
    });

    it('reads $geoNear, $graphLookup and $vectorSearch by their keys', () => {
      expect(
        sent(
          [
            {
              $geoNear: {
                near: { type: 'Point', coordinates: [':lng', ':lat'] },
                distanceField: 'distance',
                maxDistance: ':m',
                query: { open: ':open' },
              },
            },
          ],
          'pipeline',
          { lng: 4.9, lat: 52.4, m: 1000, open: true },
        ),
      ).toEqual([
        {
          $geoNear: {
            near: { type: 'Point', coordinates: [4.9, 52.4] },
            distanceField: 'distance',
            maxDistance: 1000,
            query: { open: true },
          },
        },
      ]);
      expect(
        sent(
          [
            {
              $graphLookup: {
                from: 'staff',
                startWith: ':boss',
                connectFromField: 'boss',
                connectToField: '_id',
                as: 'chain',
                restrictSearchWithMatch: { active: ':a' },
              },
            },
          ],
          'pipeline',
          { boss: 'x', a: true },
        ),
      ).toEqual([
        {
          $graphLookup: {
            from: 'staff',
            startWith: { $literal: 'x' },
            connectFromField: 'boss',
            connectToField: '_id',
            as: 'chain',
            restrictSearchWithMatch: { active: true },
          },
        },
      ]);
      expect(
        sent(
          [
            {
              $vectorSearch: {
                index: 'v',
                path: 'embedding',
                queryVector: ':v',
                limit: ':k',
                filter: { lang: ':lang' },
              },
            },
          ],
          'pipeline',
          {
            v: [0.1, 0.2],
            k: 5,
            lang: 'en',
          },
        ),
      ).toEqual([
        { $vectorSearch: { index: 'v', path: 'embedding', queryVector: [0.1, 0.2], limit: 5, filter: { lang: 'en' } } },
      ]);
    });

    it('sends the values of $search as data', () => {
      expect(sent([{ $search: { text: { query: ':q', path: 'title' } } }], 'pipeline', { q: '$x' })).toEqual([
        { $search: { text: { query: '$x', path: 'title' } } },
      ]);
    });
  });

  describe('as a count', () => {
    it('takes a whole number, 0 or more, or a parameter whose value is one', () => {
      expect(sent(5, 'count')).toBe(5);
      expect(sent(':n', 'count', { n: 0 })).toBe(0);
      expect(refused(-1, 'count').message).toContain('must be a whole number, 0 or more');
      expect(refused(1.5, 'count').message).toContain('must be a whole number');
      expect(refused([1], 'count').message).toContain('must be a whole number');
      expect(refused({ n: 1 }, 'count').message).toContain('must be a whole number');
      expect(() => sent(':n', 'count', { n: -1 })).toThrow('params.n must be a whole number, 0 or more');
      expect(() => sent(':n', 'count', { n: '5' })).toThrow(ValueError);
    });
  });

  describe('as data and names', () => {
    it('sends a document of data with its parameters as they are, a whole document included', () => {
      expect(sent({ name: ':n', tags: [':t'], at: { day: ':d' } }, 'data', { n: 'Ann', t: 'x', d: 1 })).toEqual({
        name: 'Ann',
        tags: ['x'],
        at: { day: 1 },
      });
      expect(sent(':doc', 'data', { doc: { a: 1 } })).toEqual({ a: 1 });
    });

    it('keeps names as the script wrote them, and refuses a parameter among them', () => {
      expect(sent({ created: -1, _id: 1 }, 'names')).toEqual({ created: -1, _id: 1 });
      expect(sent(['a', 'b'], 'names')).toEqual(['a', 'b']);
      expect(refused({ created: ':dir' }, 'names').path).toBe('x.created');
    });

    it('refuses a key that starts with $ in a value of params, wherever the value goes', () => {
      expect(() => sent(':doc', 'data', { doc: { $set: { admin: true } } })).toThrow("holds the key '$set'");
      expect(() => sent({ email: ':e' }, 'filter', { e: { $ne: null } })).toThrow("params.e holds the key '$ne'");
    });

    it('gives a new copy of every document on each fill', () => {
      const template = new DocumentReader().read({ a: { b: [1] } }, 'data', 'document');
      const first = fill(template, {}) as { a: object };
      const second = fill(template, {}) as { a: object };
      expect(first).toEqual(second);
      expect(first.a).not.toBe(second.a);
    });
  });
});
