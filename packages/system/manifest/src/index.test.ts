import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';
import type { Manifest, ManifestSchema, ManifestType } from './index';
import {
  argumentNames,
  breaksDependency,
  coerce,
  dependenciesOf,
  fieldSchemaOf,
  instanceSchema,
  InvalidValuesError,
  linkManifest,
  linkManifests,
  partialSchema,
  propertyOf,
  publicPart,
  readManifest,
  readPackage,
  selectorsOf,
  ValuesChecker,
} from './index';

// Packages are found from this file, as from a distribution's services.yaml.
const here = fileURLToPath(import.meta.url);

describe('readManifest', () => {
  it("reads the manifest a package's package.json names", async () => {
    const manifest = await readManifest('@tessere/listener-http', here);
    expect(manifest.types.HttpListener?.kind).toBe('listener');
  });

  it('names a package that has no component manifest', async () => {
    await expect(readManifest('@tessere/core', here)).rejects.toThrow(
      "The package '@tessere/core' has no component manifest",
    );
  });

  it('fails for a package that is not installed', async () => {
    await expect(readManifest('@tessere/nope', here)).rejects.toThrow("Cannot find module '@tessere/nope'");
  });
});

describe('readPackage', () => {
  it("finds an installed package's folder and reads its package.json", async () => {
    const { directory, metadata } = await readPackage('@tessere/listener-http', here);
    expect(metadata.name).toBe('@tessere/listener-http');
    expect(metadata.tessere?.manifest).toBe('manifest.yaml');
    expect(directory).toMatch(/listener-http$/);
  });

  it('fails for a package that is not installed', async () => {
    await expect(readPackage('@tessere/nope', here)).rejects.toThrow("Cannot find module '@tessere/nope'");
  });
});

describe('linkManifest', () => {
  const manifest: Manifest = {
    $defs: {
      port: { type: 'integer', minimum: 1 },
      node: {
        type: 'object',
        properties: { next: { $ref: '#/$defs/node' } },
      },
    },
    types: {
      Server: {
        kind: 'listener',
        id: 'required',
        schema: {
          type: 'object',
          properties: {
            port: { $ref: '#/$defs/port', description: 'The port' },
            list: { $ref: '#/$defs/node' },
          },
        },
      },
    },
  };

  it('replaces each $ref with its definition, keeping sibling keywords', () => {
    const linked = linkManifest(manifest);
    expect(linked.types.Server?.schema.properties?.port).toEqual({
      type: 'integer',
      minimum: 1,
      description: 'The port',
    });
  });

  it('links a definition that refers to itself, without copying the input', () => {
    const list = linkManifest(manifest).types.Server?.schema.properties?.list;
    expect(list?.properties?.next).toBe(list);
    expect(manifest.types.Server?.schema.properties?.port).toHaveProperty('$ref');
  });

  it('names a $ref that resolves to nothing', () => {
    expect(() =>
      linkManifest({
        types: {
          A: { kind: 'x', id: 'none', schema: { $ref: '#/$defs/missing' } },
        },
      }),
    ).toThrow("Cannot resolve $ref '#/$defs/missing'");
  });

  it("links a connector type's request too", () => {
    const linked = linkManifest({
      $defs: { path: { type: 'string', minLength: 1 } },
      types: {
        Api: {
          kind: 'connector',
          id: 'required',
          schema: { type: 'object' },
          request: { type: 'object', properties: { path: { $ref: '#/$defs/path' } } },
        },
      },
    });
    expect(linked.types.Api?.request?.properties?.path).toEqual({ type: 'string', minLength: 1 });
  });

  it("links a connector type's response and a listener type's inject too", () => {
    const linked = linkManifest({
      $defs: { status: { type: 'integer' }, path: { type: 'string' } },
      types: {
        Api: {
          kind: 'connector',
          id: 'required',
          schema: { type: 'object' },
          response: { type: 'object', properties: { status: { $ref: '#/$defs/status' } } },
        },
        Web: {
          kind: 'listener',
          id: 'required',
          schema: { type: 'object' },
          inject: {
            event: { type: 'object', properties: { path: { $ref: '#/$defs/path' } } },
            reply: { type: 'object', properties: { statusCode: { $ref: '#/$defs/status' } } },
          },
        },
        Jobs: {
          kind: 'listener',
          id: 'required',
          schema: { type: 'object' },
          inject: { event: { $ref: '#/$defs/path' } },
        },
      },
    });
    expect(linked.types.Api?.response?.properties?.status).toEqual({ type: 'integer' });
    expect(linked.types.Web?.inject?.event.properties?.path).toEqual({ type: 'string' });
    expect(linked.types.Web?.inject?.reply?.properties?.statusCode).toEqual({ type: 'integer' });
    expect(linked.types.Jobs?.inject).toEqual({ event: { type: 'string' } });
  });

  it('gathers the top-level types of several manifests', () => {
    expect(Object.keys(linkManifests([manifest, { types: { Other: types.Item } }]))).toEqual(['Server', 'Other']);
  });
});

const types = {
  Item: {
    kind: 'item',
    id: 'none',
    schema: {
      type: 'object',
      properties: {
        count: { type: 'integer', minimum: 0 },
        enabled: { type: 'boolean' },
        name: { type: 'string' },
        mode: { enum: ['fast', 'safe'] },
        url: { type: 'string', format: 'uri' },
        Child: { 'x-tessere': { component: { kind: 'item' } } },
        mapping: { type: 'object', 'x-tessere': { expression: 'runtime' } },
        options: { type: 'object', 'x-tessere': { requestOf: 'connector' } },
        request: { type: 'object', 'x-tessere': { schemaOf: { field: 'request', partial: true } } },
        Items: {
          type: 'array',
          items: { 'x-tessere': { component: { kind: 'item' } } },
        },
      },
      required: ['count'],
      additionalProperties: false,
    },
  },
} satisfies Record<string, ManifestType>;

describe('argumentNames', () => {
  it('gives the names of the constructor and its calls, those in objects included', () => {
    expect(
      argumentNames({
        args: ['$id', { condition: null, body: 'Body', events: '$events' }],
        calls: [{ method: 'setRoutes', args: ['Routes'] }, { method: 'reset' }],
      }),
    ).toEqual(['$id', 'condition', 'Body', '$events', 'Routes']);
  });

  it('gives none for a type built without arguments', () => {
    expect(argumentNames(undefined)).toEqual([]);
    expect(argumentNames({})).toEqual([]);
  });
});

describe('propertyOf and selectorsOf', () => {
  const schema: ManifestSchema = {
    properties: { a: { type: 'string' } },
    additionalProperties: { type: 'number' },
  };

  it('finds a property, or the schema of additional properties', () => {
    expect(propertyOf(schema, 'a')).toEqual({ type: 'string' });
    expect(propertyOf(schema, 'other')).toEqual({ type: 'number' });
    expect(propertyOf(undefined, 'a')).toBeUndefined();
  });

  it('lists the component types a schema accepts', () => {
    expect(selectorsOf({ 'x-tessere': { component: { kind: 'step' } } })).toEqual([{ kind: 'step' }]);
    expect(selectorsOf({ type: 'string' })).toBeUndefined();
  });
});

describe('fieldSchemaOf and partialSchema', () => {
  const type: ManifestType = {
    kind: 'connector',
    id: 'required',
    schema: { type: 'object' },
    request: { type: 'object', properties: { path: { type: 'string' } } },
    response: { type: 'object', properties: { status: { type: 'integer' } } },
    inject: { event: { type: 'object' }, reply: { type: 'string' } },
  };

  it('finds the schema a type declares under a field', () => {
    expect(fieldSchemaOf(type, 'request')).toBe(type.request);
    expect(fieldSchemaOf(type, 'response')).toBe(type.response);
    expect(fieldSchemaOf(type, 'event')).toBe(type.inject?.event);
    expect(fieldSchemaOf(type, 'reply')).toBe(type.inject?.reply);
    expect(fieldSchemaOf({ kind: 'listener', id: 'required', schema: {} }, 'event')).toBeUndefined();
    expect(fieldSchemaOf(undefined, 'request')).toBeUndefined();
  });

  it('makes nothing required, at any depth, and drops defaults, for an example', () => {
    const schema: ManifestSchema = {
      type: 'object',
      properties: {
        query: { type: 'string', default: 'x' },
        params: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
        rows: { type: 'array', items: { type: 'object', required: ['a'] } },
        id: { type: 'string', 'x-tessere': { expression: 'runtime', scope: ['params'] } },
        named: { 'x-tessere': { reference: 'query', within: 'connector', expression: 'runtime' } },
        headers: { type: 'object', additionalProperties: { type: 'object', required: ['b'] } },
        open: { type: 'object', additionalProperties: true },
      },
      required: ['query'],
      additionalProperties: false,
      'x-tessere': { exactlyOne: ['query', 'sql'], atLeastOne: ['params', 'rows'], expression: 'runtime' },
    };
    const partial = partialSchema(schema);
    expect(partial.required).toBeUndefined();
    expect(partial.additionalProperties).toBe(false);
    // An example's expressions are evaluated where it is written.
    expect(partial['x-tessere']).toEqual({ atMostOne: ['query', 'sql'] });
    expect(partial.properties?.id).toEqual({ type: 'string' });
    expect(partial.properties?.named?.['x-tessere']).toEqual({ reference: 'query', within: 'connector' });
    expect(partial.properties?.query).toEqual({ type: 'string' });
    expect(partial.properties?.params?.required).toBeUndefined();
    expect(partial.properties?.rows?.items?.required).toBeUndefined();
    expect((partial.properties?.headers?.additionalProperties as ManifestSchema).required).toBeUndefined();
    expect(partial.properties?.open?.additionalProperties).toBe(true);
    expect(schema.required).toEqual(['query']);
  });

  it('keeps both groups of a schema with exactlyOne and atMostOne, each of which an example gives at most one of', () => {
    const schema: ManifestSchema = {
      type: 'object',
      'x-tessere': { exactlyOne: ['key', 'channel'], atMostOne: ['value', 'fields'], expression: 'runtime' },
    };
    // A reader that doesn't know atMostOneGroups still checks the first.
    expect(partialSchema(schema)['x-tessere']).toEqual({
      atMostOne: ['key', 'channel'],
      atMostOneGroups: [['value', 'fields']],
    });
    expect(partialSchema({ 'x-tessere': { atMostOne: ['value', 'fields'] } })['x-tessere']).toEqual({
      atMostOne: ['value', 'fields'],
    });
  });

  it('keeps onlyWhen, which an example keeps to, and drops requiredWhen, as it drops required', () => {
    const schema: ManifestSchema = {
      type: 'object',
      properties: { onFailure: { enum: ['retry', 'skip'], default: 'retry' }, retryCount: { type: 'integer' } },
      'x-tessere': {
        onlyWhen: { retryCount: { onFailure: ['skip'] } },
        requiredWhen: { deadLetter: { onFailure: ['dead-letter'] } },
      },
    };
    expect(partialSchema(schema)['x-tessere']).toEqual({ onlyWhen: { retryCount: { onFailure: ['skip'] } } });
    expect(partialSchema({ 'x-tessere': { requiredWhen: { a: { b: [true] } } } })['x-tessere']).toBeUndefined();
  });

  it('copies a schema that refers to itself once', () => {
    const tree: ManifestSchema = { type: 'object', required: ['name'] };
    tree.properties = { children: { type: 'array', items: tree } };
    const partial = partialSchema(tree);
    expect(partial.properties?.children?.items).toBe(partial);
  });
});

describe('instanceSchema', () => {
  it('accepts anything for child blocks, references, run-time values and requests', () => {
    const schema = instanceSchema(types.Item.schema) as {
      properties: Record<string, unknown>;
    };
    expect(schema.properties.Child).toBe(true);
    expect(schema.properties.mapping).toBe(true);
    expect(schema.properties.options).toBe(true);
    expect(schema.properties.request).toBe(true);
    expect(schema.properties.Items).toEqual({ type: 'array', items: true });
    expect(JSON.stringify(schema)).not.toContain('x-tessere');
  });

  it('stops at a schema that refers back to one it is inside', () => {
    const properties: Record<string, ManifestSchema> = {};
    const node: ManifestSchema = { type: 'object', properties };
    properties.next = node;
    expect(instanceSchema(node)).toEqual({
      type: 'object',
      properties: { next: true },
    });
  });
});

describe('coerce', () => {
  const schema = {
    type: 'object',
    properties: {
      n: { type: 'integer' },
      b: { type: 'boolean' },
      s: { type: 'string' },
      list: { type: 'array', items: { type: 'number' } },
    },
    additionalProperties: { type: 'number' },
  };

  it('converts strings written exactly as numbers or booleans', () => {
    expect(
      coerce(schema, {
        n: '8080',
        b: 'true',
        s: '42',
        list: ['1.5', '-2e3'],
        extra: '7',
      }),
    ).toEqual({ n: 8080, b: true, s: '42', list: [1.5, -2000], extra: 7 });
  });

  it.each([' 8080', '', '0x1F', '+1', '01', '1,000', 'yes'])('leaves %j as it is', (value) => {
    expect(coerce(schema, { n: value, b: value })).toEqual({
      n: value,
      b: value,
    });
  });

  it('leaves values that are not plain data alone', () => {
    class Instance {
      n = '1';
    }
    const instance = new Instance();
    expect(coerce(schema, instance)).toBe(instance);
  });
});

describe('ValuesChecker', () => {
  const checker = new ValuesChecker();
  const type = types.Item;
  const check = (values: Record<string, unknown>) => checker.check(type, values);

  it('gives the converted values, without those that are undefined', () => {
    expect(check({ count: '3', enabled: 'false', name: undefined })).toEqual({
      count: 3,
      enabled: false,
    });
  });

  it.each([
    [{ count: 'abc' }, "count must be an integer, not 'abc'"],
    [{ count: -1 }, 'count must be >= 0, not -1'],
    [{ count: 1, enabled: 'yes' }, "enabled must be a boolean, not 'yes'"],
    [{ count: 1, mode: 'slow' }, "mode must be one of 'fast', 'safe', not 'slow'"],
    [{ count: 1, url: 'not a url' }, 'url must match format "uri"'],
    [{ count: 1, other: 1 }, 'other is not a known property'],
    [{}, 'count is required'],
  ])('rejects %j', (values, message) => {
    expect(() => check(values)).toThrow(message);
  });

  it('reports every problem, in an InvalidValuesError', () => {
    let error: unknown;
    try {
      check({ count: 'abc', enabled: 'yes' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(InvalidValuesError);
    expect((error as InvalidValuesError).problems).toEqual([
      "count must be an integer, not 'abc'",
      "enabled must be a boolean, not 'yes'",
    ]);
  });

  it('accepts instances and resolvers where the schema expects them', () => {
    expect(() =>
      check({
        count: 1,
        Child: new Map(),
        mapping: { resolve: () => null },
        Items: [new Map()],
      }),
    ).not.toThrow();
  });

  it('requires exactly one of the entries a type names in exactlyOne', () => {
    const handler: ManifestType = {
      kind: 'handler',
      id: 'none',
      schema: {
        type: 'object',
        properties: { workflow: { type: 'string' }, agent: { type: 'string' } },
        'x-tessere': { exactlyOne: ['workflow', 'agent'] },
      },
    };
    expect(checker.check(handler, { agent: 'a' })).toEqual({ agent: 'a' });
    expect(() => checker.check(handler, {})).toThrow('One of workflow, agent is required');
    expect(() => checker.check(handler, { workflow: 'w', agent: 'a' })).toThrow(
      'Only one of workflow, agent can be given, not workflow and agent',
    );
  });

  it('takes none or one of the entries a type names in atMostOne', () => {
    const handler: ManifestType = {
      kind: 'handler',
      id: 'none',
      schema: {
        type: 'object',
        properties: { workflow: { type: 'string' }, agent: { type: 'string' } },
        'x-tessere': { atMostOne: ['workflow', 'agent'] },
      },
    };
    expect(checker.check(handler, {})).toEqual({});
    expect(checker.check(handler, { workflow: 'w' })).toEqual({ workflow: 'w' });
    expect(() => checker.check(handler, { workflow: 'w', agent: 'a' })).toThrow(
      'Only one of workflow, agent can be given, not workflow and agent',
    );
  });

  describe('onlyWhen and requiredWhen', () => {
    const route: ManifestType = {
      kind: 'route',
      id: 'none',
      schema: {
        type: 'object',
        properties: {
          onFailure: { enum: ['retry', 'skip', 'dead-letter'], default: 'retry' },
          retryCount: { type: 'integer' },
          deadLetter: { type: 'string' },
          mode: { type: 'string' },
          level: { type: 'string', 'x-tessere': { expression: 'runtime' } },
          verbose: { type: 'boolean' },
        },
        'x-tessere': {
          onlyWhen: {
            retryCount: { onFailure: ['skip', 'dead-letter'] },
            deadLetter: { onFailure: ['dead-letter'] },
            verbose: { level: ['debug'] },
          },
          requiredWhen: { deadLetter: { onFailure: ['dead-letter'] }, retryCount: { mode: ['strict'] } },
        },
      },
    };

    it('allows an entry when the other attribute has one of the values', () => {
      expect(checker.check(route, { onFailure: 'skip', retryCount: 2 })).toEqual({ onFailure: 'skip', retryCount: 2 });
      expect(checker.check(route, { onFailure: 'dead-letter', deadLetter: 'dlq', retryCount: 1 })).toEqual({
        onFailure: 'dead-letter',
        deadLetter: 'dlq',
        retryCount: 1,
      });
    });

    it('refuses an entry that the other attribute does not allow, naming both and the values', () => {
      expect(() => checker.check(route, { onFailure: 'retry', retryCount: 2 })).toThrow(
        new InvalidValuesError(["retryCount can be given only when onFailure is 'skip' or 'dead-letter', not 'retry'"]),
      );
      expect(() => checker.check(route, { onFailure: 'dead-letter' })).toThrow(
        new InvalidValuesError(["deadLetter is required when onFailure is 'dead-letter'"]),
      );
    });

    it("takes the other attribute's default when it is left out", () => {
      expect(() => checker.check(route, { retryCount: 2 })).toThrow(
        "retryCount can be given only when onFailure is 'skip' or 'dead-letter', not 'retry'",
      );
      expect(checker.check(route, {})).toEqual({});
    });

    it('checks nothing when the other attribute has no value, or a run-time one', () => {
      // mode has no default: retryCount isn't required.
      expect(checker.check(route, { onFailure: 'skip' })).toEqual({ onFailure: 'skip' });
      expect(() => checker.check(route, { onFailure: 'skip', mode: 'strict' })).toThrow(
        "retryCount is required when mode is 'strict'",
      );
      // A run-time value is a resolver by now.
      const level = { resolve: () => 'info' };
      expect(checker.check(route, { level, verbose: true })).toEqual({ level, verbose: true });
      expect(() => checker.check(route, { level: 'info', verbose: true })).toThrow(
        "verbose can be given only when level is 'debug', not 'info'",
      );
    });
  });

  it('checks no onlyWhen or requiredWhen rule whose entry has a default, as the DSL does not', () => {
    const route: ManifestType = {
      kind: 'route',
      id: 'none',
      schema: {
        type: 'object',
        properties: {
          onFailure: { enum: ['retry', 'skip'], default: 'retry' },
          retryCount: { type: 'integer', default: 3 },
        },
        'x-tessere': { onlyWhen: { retryCount: { onFailure: ['skip'] } } },
      },
    };
    // The build gives the default, which the script didn't write.
    expect(checker.check(route, { onFailure: 'retry', retryCount: 3 })).toEqual({ onFailure: 'retry', retryCount: 3 });
  });

  it('checks exactlyOne and atMostOne each on its own, for a type with both', () => {
    const request: ManifestType = {
      kind: 'request',
      id: 'none',
      schema: {
        type: 'object',
        properties: {
          key: { type: 'string' },
          channel: { type: 'string' },
          value: { type: 'string' },
          fields: { type: 'object' },
        },
        'x-tessere': { exactlyOne: ['key', 'channel'], atMostOne: ['value', 'fields'] },
      },
    };
    expect(checker.check(request, { key: 'k' })).toEqual({ key: 'k' });
    expect(checker.check(request, { key: 'k', value: 'v' })).toEqual({ key: 'k', value: 'v' });
    expect(() => checker.check(request, { key: 'k', value: 'v', fields: {} })).toThrow(
      'Only one of value, fields can be given, not value and fields',
    );
    expect(() => checker.check(request, { value: 'v' })).toThrow('One of key, channel is required');
    expect(() => checker.check(request, { key: 'k', channel: 'c', value: 'v', fields: {} })).toThrow(
      new InvalidValuesError([
        'Only one of key, channel can be given, not key and channel',
        'Only one of value, fields can be given, not value and fields',
      ]),
    );
    // An example of it gives at most one of each group.
    const example: ManifestType = { ...request, schema: partialSchema(request.schema) };
    expect(checker.check(example, { value: 'v' })).toEqual({ value: 'v' });
    expect(() => checker.check(example, { key: 'k', value: 'v', fields: {} })).toThrow(
      'Only one of value, fields can be given, not value and fields',
    );
  });

  it('requires at least one of the entries a type names in atLeastOne, and takes several', () => {
    const validator: ManifestType = {
      kind: 'validator',
      id: 'none',
      schema: {
        type: 'object',
        properties: { condition: { type: 'string' }, shape: { type: 'string' }, note: { type: 'string' } },
        'x-tessere': { atLeastOne: ['condition', 'shape'] },
      },
    };
    expect(checker.check(validator, { shape: 's' })).toEqual({ shape: 's' });
    expect(checker.check(validator, { condition: 'c', shape: 's' })).toEqual({ condition: 'c', shape: 's' });
    expect(() => checker.check(validator, { note: 'n' })).toThrow('At least one of condition, shape is required');
  });
});

describe('publicPart', () => {
  const schema: ManifestSchema = {
    type: 'object',
    properties: {
      tool: { type: 'string', 'x-tessere': { public: true } },
      tokens: { type: 'object', 'x-tessere': { public: true } },
      output: {},
      error: {
        type: 'object',
        properties: { code: { type: 'string', 'x-tessere': { public: true } }, message: { type: 'string' } },
      },
    },
  };

  it('keeps the fields the schema marks public, whole, and those of objects inside', () => {
    expect(
      publicPart(schema, {
        tool: 'shipping-cost',
        tokens: { input: 1, output: 2 },
        output: { cost: 9.5 },
        error: { code: 'X', message: 'secret' },
        other: 1,
      }),
    ).toEqual({ tool: 'shipping-cost', tokens: { input: 1, output: 2 }, error: { code: 'X' } });
  });

  it('gives nothing for data that is not an object, a schema without properties, or fields not given', () => {
    expect(publicPart(schema, 'text')).toEqual({});
    expect(publicPart(undefined, { tool: 'x' })).toEqual({});
    expect(publicPart({ type: 'object' }, { tool: 'x' })).toEqual({});
    expect(publicPart(schema, { error: { message: 'secret' } })).toEqual({});
  });
});

describe('dependenciesOf', () => {
  it('gives a rule for each attribute a condition names, and leaves out parts written in another form', () => {
    const schema = {
      'x-tessere': {
        onlyWhen: { retryCount: { onFailure: ['skip'], mode: ['a', 'b'] }, broken: 'x', other: { on: 'x' } },
        requiredWhen: { deadLetter: { onFailure: ['dead-letter'] } },
      },
    } as unknown as ManifestSchema;
    expect(dependenciesOf(schema)).toEqual([
      { rule: 'onlyWhen', name: 'retryCount', on: 'onFailure', values: ['skip'] },
      { rule: 'onlyWhen', name: 'retryCount', on: 'mode', values: ['a', 'b'] },
      { rule: 'requiredWhen', name: 'deadLetter', on: 'onFailure', values: ['dead-letter'] },
    ]);
    expect(dependenciesOf(undefined)).toEqual([]);
    expect(dependenciesOf({ 'x-tessere': { onlyWhen: [] as unknown as Record<string, never> } })).toEqual([]);
  });

  it('leaves out a rule whose entry has a default, which CORE-018 refuses', () => {
    const schema: ManifestSchema = {
      properties: { onFailure: { default: 'retry' }, retryCount: { default: 3 }, deadLetter: { type: 'string' } },
      'x-tessere': {
        onlyWhen: { retryCount: { onFailure: ['skip'] } },
        requiredWhen: { deadLetter: { onFailure: ['dead-letter'] }, retryCount: { onFailure: ['skip'] } },
      },
    };
    expect(dependenciesOf(schema)).toEqual([
      { rule: 'requiredWhen', name: 'deadLetter', on: 'onFailure', values: ['dead-letter'] },
    ]);
  });

  it('says a rule is broken only for a value it can compare', () => {
    const only = { rule: 'onlyWhen', name: 'a', on: 'b', values: ['x', 1, null] } as const;
    const required = { ...only, rule: 'requiredWhen' } as const;
    expect(breaksDependency(only, true, 'y')).toBe(true);
    expect(breaksDependency(only, true, null)).toBe(false);
    expect(breaksDependency(only, false, 'y')).toBe(false);
    expect(breaksDependency(only, true, undefined)).toBe(false);
    expect(breaksDependency(only, true, { resolve: () => 'y' })).toBe(false);
    expect(breaksDependency(required, false, 1)).toBe(true);
    expect(breaksDependency(required, true, 1)).toBe(false);
    expect(breaksDependency(required, false, 'y')).toBe(false);
  });
});
