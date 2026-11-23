import { DocumentError } from './Documents';
import { fillOperation, readOperation } from './Operation';
import { ValueError } from './Values';

function refused(spec: Record<string, unknown>): DocumentError {
  try {
    readOperation(spec);
  } catch (error) {
    if (error instanceof DocumentError) {
      return error;
    }
    throw error;
  }
  throw new Error('The operation was not refused');
}

describe('readOperation', () => {
  it('reads an operation: its collection, whether it writes, its parameters and its documents', () => {
    const operation = readOperation({
      collection: 'orders',
      operation: 'updateOne',
      filter: { _id: ':id', status: 'open' },
      update: { $set: { status: ':status' } },
      upsert: true,
    });
    expect(operation).toMatchObject({
      collection: 'orders',
      operation: 'updateOne',
      writes: true,
      names: ['id', 'status'],
      upsert: true,
    });
    expect(Object.keys(operation.parts)).toEqual(['filter', 'update']);
  });

  it('tells the operations that read from those that write', () => {
    for (const name of ['find', 'count']) {
      expect(readOperation({ collection: 'c', operation: name }).writes).toBe(false);
    }
    expect(readOperation({ collection: 'c', operation: 'aggregate', pipeline: [] }).writes).toBe(false);
    expect(readOperation({ collection: 'c', operation: 'deleteOne', filter: {} }).writes).toBe(true);
    expect(readOperation({ collection: 'c', operation: 'findOneAndDelete', filter: {} }).writes).toBe(true);
  });

  it('needs a collection and an operation it knows', () => {
    expect(refused({ operation: 'find' }).message).toBe('collection must be the name of a collection');
    expect(refused({ collection: '', operation: 'find' }).path).toBe('collection');
    expect(refused({ collection: 'c', operation: 'raed' }).message).toContain(
      'operation must be one of find, count, aggregate, insertOne',
    );
  });

  it('refuses a document the operation does not take, naming those it takes', () => {
    expect(refused({ collection: 'c', operation: 'find', update: {} }).message).toBe(
      'find takes no update; it takes filter, projection, sort, skip and limit',
    );
    expect(refused({ collection: 'c', operation: 'insertOne', document: {}, filter: {}, sort: {} })).toMatchObject({
      path: 'filter',
      message: 'insertOne takes no filter and sort; it takes document',
    });
  });

  it('needs the documents the operation needs, and a filter of a write, which may be {}', () => {
    expect(refused({ collection: 'c', operation: 'deleteMany' }).message).toBe(
      'deleteMany needs filter; a filter of {} matches every document',
    );
    expect(refused({ collection: 'c', operation: 'updateOne', filter: {} }).message).toBe('updateOne needs update');
    expect(refused({ collection: 'c', operation: 'aggregate' }).path).toBe('pipeline');
  });

  it('takes upsert as true or false only', () => {
    expect(readOperation({ collection: 'c', operation: 'updateMany', filter: {}, update: { $set: {} } }).upsert).toBe(
      false,
    );
    expect(
      refused({ collection: 'c', operation: 'replaceOne', filter: {}, replacement: {}, upsert: 'yes' }).message,
    ).toBe('upsert must be true or false');
  });

  it('checks the form of each document', () => {
    expect(refused({ collection: 'c', operation: 'find', projection: [] }).message).toContain(
      'projection must be a document',
    );
    expect(refused({ collection: 'c', operation: 'find', sort: 'total' }).message).toContain('sort must be a document');
    expect(refused({ collection: 'c', operation: 'insertOne', document: [] }).message).toContain(
      'document must be a document, or a parameter whose value is one',
    );
    expect(refused({ collection: 'c', operation: 'insertMany', documents: {} }).message).toContain(
      'documents must be a list of documents',
    );
    expect(
      refused({ collection: 'c', operation: 'replaceOne', filter: {}, replacement: { $set: { a: 1 } } }),
    ).toMatchObject({
      path: 'replacement.$set',
      message: expect.stringContaining('a replacement is a whole document') as unknown,
    });
  });

  it('reads each document for where it is, so that a parameter goes only where a value can come from data', () => {
    expect(refused({ collection: 'c', operation: 'find', filter: ':f' }).path).toBe('filter');
    expect(refused({ collection: 'c', operation: 'find', sort: { total: ':dir' } }).path).toBe('sort.total');
    expect(refused({ collection: 'c', operation: 'find', limit: -1 }).path).toBe('limit');
  });
});

describe('fillOperation', () => {
  it('fills each document with the values of params', () => {
    const operation = readOperation({
      collection: 'orders',
      operation: 'find',
      filter: { status: ':s' },
      projection: { label: ':s' },
      skip: ':skip',
      limit: 10,
    });
    expect(fillOperation(operation, { s: 'open', skip: 5 })).toEqual({
      filter: { status: 'open' },
      projection: { label: { $literal: 'open' } },
      skip: 5,
      limit: 10,
    });
  });

  it('takes a whole document to insert or replace, and a list to insert, from a parameter', () => {
    const one = readOperation({ collection: 'c', operation: 'insertOne', document: ':order' });
    expect(fillOperation(one, { order: { a: 1 } })).toEqual({ document: { a: 1 } });
    const many = readOperation({ collection: 'c', operation: 'insertMany', documents: ':orders' });
    expect(fillOperation(many, { orders: [{ a: 1 }, { a: 2 }] })).toEqual({ documents: [{ a: 1 }, { a: 2 }] });
    const each = readOperation({ collection: 'c', operation: 'insertMany', documents: [':a', { b: ':b' }] });
    expect(fillOperation(each, { a: { a: 1 }, b: 2 })).toEqual({ documents: [{ a: 1 }, { b: 2 }] });
  });

  it('fails for a value that is not a document where one must be, naming the parameter', () => {
    const one = readOperation({ collection: 'c', operation: 'insertOne', document: ':order' });
    expect(() => fillOperation(one, { order: [1] })).toThrow('params.order must be a document');
    const replace = readOperation({ collection: 'c', operation: 'replaceOne', filter: {}, replacement: ':doc' });
    expect(() => fillOperation(replace, { doc: 'x' })).toThrow('params.doc must be a document');
    const many = readOperation({ collection: 'c', operation: 'insertMany', documents: ':orders' });
    expect(() => fillOperation(many, { orders: { a: 1 } })).toThrow('params.orders must be a list of documents');
    expect(() => fillOperation(many, { orders: [{ a: 1 }, 2] })).toThrow(ValueError);
    const each = readOperation({ collection: 'c', operation: 'insertMany', documents: [':a'] });
    expect(() => fillOperation(each, { a: 1 })).toThrow('documents must be a list of documents');
  });
});
