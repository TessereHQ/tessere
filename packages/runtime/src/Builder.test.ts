import { describe, expect, it } from '@jest/globals';
import type { ExpressionEngines, IResolver, ServiceModelNode, ServiceModelValue } from '@tessere/core';
import { ExpressionEngine as JavaScriptEngine } from '@tessere/expression-javascript';
import type { ManifestType } from '@tessere/manifest';
import { Builder, BuildError, ConfigError } from './Builder';
import { ServiceLocator } from './ServiceLocator';

// An engine that evaluates JavaScript, and records the names it compiled
// with, and the expressions it checked.
const compiled: string[][] = [];
const checked: string[] = [];
const engines: ExpressionEngines = {
  default: 'js',
  engines: {
    js: {
      scan: 'code',
      // What it reads of config, by name. It can't tell for one that reads
      // config by a key it computes.
      check: (source: string) => {
        checked.push(source);
        return {
          errors: [],
          warnings: [],
          reads: [...source.matchAll(/\bconfig(?:\.(\w+))?/g)].map(([, key]) =>
            key === undefined ? 'config' : `config.${key}`,
          ),
          readsComplete: !source.includes('config['),
          deterministic: true,
        };
      },
      compile(source: string, scope: readonly string[]): IResolver {
        compiled.push([...scope]);
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        const fn = new Function(...scope, `return (${source});`) as (...args: unknown[]) => unknown;
        return {
          resolve: (context) => Promise.resolve(fn(...scope.map((name) => context[name]))),
        };
      },
    },
  },
};

class Thing {
  readonly calls: unknown[][] = [];
  readonly args: unknown[];
  constructor(...args: unknown[]) {
    this.args = args;
  }
  setItems(...args: unknown[]): void {
    this.calls.push(args);
  }
}

class Settings {
  constructor(readonly values: unknown) {}
}

// A connector that holds something, and records that it was built and
// closed.
class Pool {
  static readonly built: string[] = [];
  static readonly closed: string[] = [];
  constructor(readonly id: string) {
    Pool.built.push(id);
  }
  close(): Promise<void> {
    Pool.closed.push(this.id);
    return Promise.resolve();
  }
}

const types: Record<string, ManifestType> = {
  Root: {
    kind: 'service',
    export: 'Thing',
    id: 'none',
    schema: {
      properties: {
        title: {},
        later: { 'x-tessere': { expression: 'instantiation' } },
        Config: { 'x-tessere': { component: { kind: 'config' } } },
        Child: {
          'x-tessere': { component: { kind: 'thing' }, scope: ['request'] },
        },
        Items: {
          type: 'array',
          items: { 'x-tessere': { component: { kind: 'thing' } } },
        },
      },
    },
    construct: {
      args: ['title', 'later', 'Config', 'Child', 'missing', '@Service'],
      calls: [{ method: 'setItems', args: ['Items'] }],
    },
  },
  Config: {
    kind: 'config',
    export: 'Settings',
    id: 'none',
    schema: { additionalProperties: { 'x-tessere': { placeholders: true } } },
    construct: { args: ['$attributes'] },
  },
  Thing: {
    kind: 'thing',
    export: 'Thing',
    id: 'optional',
    schema: {
      properties: {
        mapping: {
          'x-tessere': { expression: 'runtime', scope: ['result'] },
        },
        to: { 'x-tessere': { reference: 'thing' } },
      },
    },
    construct: { args: ['$id', 'mapping', 'to'] },
  },
  // A block with schema blocks, such as a workflow (DSL-115).
  Flow: {
    kind: 'flow',
    export: 'Thing',
    id: 'none',
    schema: {
      properties: {
        Params: { 'x-tessere': { schema: { rules: true }, scope: ['params'] } },
        Result: {
          properties: { resolver: { 'x-tessere': { expression: 'runtime' } } },
          'x-tessere': { schema: { optional: true }, scope: ['state'] },
        },
        Plain: { 'x-tessere': { schema: true } },
      },
    },
    construct: { args: ['Params', 'Result', 'Plain'] },
  },
  // A connector, with the request its steps give it (CONN-008).
  Pool: {
    kind: 'connector',
    export: 'Pool',
    id: 'required',
    schema: { properties: {} },
    request: {
      type: 'object',
      properties: { params: { 'x-tessere': { expression: 'runtime' } } },
    },
    construct: { args: ['$id'] },
  },
  // A step, whose options are its connector's request.
  Step: {
    kind: 'thing',
    export: 'Thing',
    id: 'required',
    schema: {
      properties: {
        connector: { 'x-tessere': { reference: 'connector' } },
        options: { 'x-tessere': { requestOf: 'connector', scope: ['params'] } },
      },
    },
    construct: { args: ['$id', 'connector', 'options'] },
  },
  // A block whose id refers to a definition, such as an agent's tool.
  Call: {
    kind: 'thing',
    export: 'Thing',
    id: { reference: 'thing' },
    schema: { properties: {} },
    construct: { args: ['$id', '$target'] },
  },
  // One whose type doesn't take the definition it refers to, such as a
  // handler's call of a workflow, which runs it by its id.
  Named: {
    kind: 'thing',
    export: 'Thing',
    id: { reference: 'thing' },
    schema: { properties: {} },
    construct: { args: ['$id'] },
  },
  // A block built in place of a definition, such as a test's mock, which
  // takes the definition it replaces, and where it is written.
  Stand: {
    kind: 'mock',
    export: 'Thing',
    id: { reference: 'thing' },
    schema: { properties: {} },
    construct: { args: ['$id', '$target', '$source'] },
  },
  // One that doesn't take it, such as a mock of a connector.
  Refuse: {
    kind: 'mock',
    export: 'Thing',
    id: { reference: 'connector' },
    schema: { properties: { mapping: { 'x-tessere': { expression: 'runtime', scope: ['request'] } } } },
    construct: { args: ['$id', 'mapping'] },
  },
};

const locator = new ServiceLocator({
  root: 'Root',
  components: [{ name: 'test', manifest: { types }, module: { Thing, Settings, Pool } }],
  services: { Service: 'the service' },
  engines,
});

function node(type: string, options: Partial<Omit<ServiceModelNode, 'type'>> = {}): ServiceModelNode {
  return {
    type,
    kind: types[type]?.kind ?? 'thing',
    attributes: {},
    children: {},
    ...options,
  };
}

const expression = (source: string): ServiceModelValue => ({
  $__value__: 'expression',
  source,
  engine: 'js',
});

async function build(root: ServiceModelNode, env: NodeJS.ProcessEnv = {}): Promise<Thing> {
  return (await new Builder(locator, env).build(root)) as Thing;
}

describe('Builder', () => {
  it('passes a schema block as its schema, rules whose conditions are resolvers, and its own entries', async () => {
    compiled.length = 0;
    const schema = { type: 'object', properties: [{ name: 'n', schema: { type: 'integer' } }] };
    const flow = await build(
      node('Flow', {
        attributes: {
          Params: {
            schema,
            rules: [
              {
                id: 'big',
                when: ['n'],
                path: 'n',
                condition: expression('params.n > 1'),
                error: { message: 'n must be big' },
              },
            ],
          },
          Result: { resolver: expression('state.n') },
          Plain: 'as it is',
        },
      }),
    );
    const [params, result, plain] = flow.args as [
      { schema: unknown; rules: { id: string; when: unknown; path: unknown; condition: IResolver; error: unknown }[] },
      { resolver: IResolver },
      unknown,
    ];
    expect(params.schema).toEqual(schema);
    expect(params.schema).not.toBe(schema);
    const [rule] = params.rules;
    expect(rule?.id).toBe('big');
    expect([rule?.when, rule?.path]).toEqual([['n'], 'n']);
    expect(rule?.error).toEqual({ message: 'n must be big' });
    expect(await rule?.condition.resolve({ config: {}, params: { n: 2 } })).toBe(true);
    expect(await result.resolver.resolve({ config: {}, state: { n: 7 } })).toBe(7);
    expect(plain).toBe('as it is');
    // A rule's condition reads params, the resolver state.
    expect(compiled).toEqual([
      ['config', 'params'],
      ['config', 'state'],
    ]);
  });

  it('passes construct.args in order, and calls methods after', async () => {
    const child = node('Thing', { id: 'child' });
    const items = [node('Thing', { id: 'a' }), node('Thing', { id: 'b' })];
    const root = await build(
      node('Root', {
        attributes: { title: 'T' },
        children: { Child: child, Items: items },
      }),
    );
    const [title, later, config, childThing, missing, service] = root.args;
    expect([title, later, config, missing, service]).toEqual(['T', undefined, undefined, undefined, 'the service']);
    expect((childThing as Thing).args[0]).toBe('child');
    const [[built]] = root.calls as [[Thing[]]];
    expect(built.map((thing) => thing.args[0])).toEqual(['a', 'b']);
  });

  it('evaluates the config first, top to bottom, for every other value', async () => {
    const root = await build(
      node('Root', {
        attributes: { later: expression('config.b + "!"') },
        children: {
          Config: node('Config', {
            attributes: {
              a: {
                $__value__: 'placeholder',
                source: 'env',
                name: 'A',
                secret: false,
              },
              b: expression('config.a + "-b"'),
            },
          }),
        },
      }),
      { A: 'from-env' },
    );
    expect(root.args[1]).toBe('from-env-b!');
    expect((root.args[2] as Settings).values).toEqual({
      a: 'from-env',
      b: 'from-env-b',
    });
  });

  it('passes a run-time value as one resolver, with the names in scope', async () => {
    compiled.length = 0;
    const root = await build(
      node('Root', {
        children: {
          Child: node('Thing', {
            attributes: {
              mapping: {
                plain: 'text',
                computed: expression('request.n + result.n + config.c'),
                list: [expression('result.n')],
              },
            },
          }),
          Config: node('Config', { attributes: { c: 100 } }),
        },
      }),
    );
    const mapping = (root.args[3] as Thing).args[1] as IResolver;
    expect(
      await mapping.resolve({
        config: { c: 100 },
        request: { n: 1 },
        result: { n: 2 },
      }),
    ).toEqual({ plain: 'text', computed: 103, list: [2] });
    // `request` from the Child property, `result` from the attribute.
    expect(compiled).toContainEqual(['config', 'request', 'result']);
  });

  it('passes a run-time value without expressions as a resolver too', async () => {
    const root = await build(
      node('Root', {
        children: {
          Child: node('Thing', { attributes: { mapping: { a: 1 } } }),
        },
      }),
    );
    const mapping = (root.args[3] as Thing).args[1] as IResolver;
    expect(await mapping.resolve({})).toEqual({ a: 1 });
    expect(mapping.origin).toBeUndefined();
  });

  it('gives a run-time value that is one expression its text and place in the script', async () => {
    const location = { file: 'index.tess', importChain: [], line: 4, column: 13 };
    const root = await build(
      node('Root', {
        children: {
          Child: node('Thing', {
            attributes: { mapping: { ...(expression('request.n > 0') as object), location } },
          }),
        },
      }),
    );
    const mapping = (root.args[3] as Thing).args[1] as IResolver;
    expect(mapping.origin).toMatchObject({ expression: 'request.n > 0', location });
    expect(await mapping.resolve({ request: { n: 1 } })).toBe(true);
  });

  it('gives a run-time expression what it reads, from its engine, checked once, when a component first asks', async () => {
    const root = await build(
      node('Root', {
        children: {
          Child: node('Thing', { attributes: { mapping: expression("config.a + config['b']") } }),
        },
      }),
    );
    const mapping = (root.args[3] as Thing).args[1] as IResolver;
    checked.length = 0;
    expect(await mapping.resolve({ config: { a: 1, b: 2 } })).toBe(3);
    // Building and evaluating it checks nothing: few components ask.
    expect(checked).toEqual([]);

    expect(mapping.reads).toEqual(['config.a', 'config']);
    expect(mapping.readsComplete).toBe(false);
    await mapping.resolve({ config: { a: 1, b: 2 } });
    expect(mapping.reads).toEqual(['config.a', 'config']);
    expect(checked).toEqual(["config.a + config['b']"]);
  });

  it('gives a literal no reads, and a template or a value that holds expressions what they all read, without an origin', async () => {
    const resolverOf = async (mapping: ServiceModelValue) => {
      const root = await build(node('Root', { children: { Child: node('Thing', { attributes: { mapping } }) } }));
      return (root.args[3] as Thing).args[1] as IResolver;
    };
    const literal = await resolverOf('checkout');
    expect(literal.origin).toBeUndefined();
    expect(literal.reads).toEqual([]);
    expect(literal.readsComplete).toBe(true);

    checked.length = 0;
    const template = await resolverOf({
      $__value__: 'template',
      parts: ['n = ', expression('config.a'), ' of ', expression('config.b')],
    });
    expect(template.origin).toBeUndefined();
    expect(checked).toEqual([]);
    expect(template.reads).toEqual(['config.a', 'config.b']);
    expect(template.readsComplete).toBe(true);
    expect(checked).toEqual(['config.a', 'config.b']);

    // Complete only if each expression's reads are.
    const partly = await resolverOf({
      $__value__: 'template',
      parts: [expression('config.a'), expression("config['b']")],
    });
    expect(partly.reads).toEqual(['config.a', 'config']);
    expect(partly.readsComplete).toBe(false);

    const holding = await resolverOf({ list: [1, expression('config.a')], text: 'plain' });
    expect(holding.reads).toEqual(['config.a']);
    expect(holding.readsComplete).toBe(true);
  });

  it('gives what an expression of the JavaScript engine reads, as paths, so a component can tell which values a recorded one may hold', async () => {
    const javascript = new ServiceLocator({
      root: 'Root',
      components: [{ name: 'test', manifest: { types }, module: { Thing, Settings, Pool } }],
      services: { Service: 'the service' },
      engines: { default: 'js', engines: { js: new JavaScriptEngine() } },
    });
    const root = (await new Builder(javascript, {}).build(
      node('Root', {
        children: {
          Child: node('Thing', {
            attributes: { mapping: expression('Number(request.params?.id) + result.items[0].n') },
          }),
        },
      }),
    )) as Thing;
    const mapping = (root.args[3] as Thing).args[1] as IResolver;
    expect(mapping).toMatchObject({ reads: ['request.params.id', 'result.items'], readsComplete: true });
  });

  it("passes a request as one resolver, with the connector's instance for references", async () => {
    const pool = node('Pool', { id: 'db' });
    const step = node('Step', {
      id: 'step',
      attributes: {
        connector: { $__value__: 'reference', id: 'db', target: pool },
        options: {
          sql: 'SELECT 1',
          on: { $__value__: 'reference', id: 'db', target: pool },
          params: { id: expression('params.id') },
        },
      },
    });
    const root = await build(node('Root', { children: { Items: [pool, step] } }));
    const [[[db, built]]] = root.calls as [[[Pool, Thing]]];
    const options = built.args[2] as IResolver;
    expect(await options.resolve({ config: {}, params: { id: 7 } })).toEqual({
      sql: 'SELECT 1',
      on: db,
      params: { id: 7 },
    });
    expect(built.args[1]).toBe(db);
  });

  it('closes the connectors it built when a block after them cannot be built (CONN-005)', async () => {
    Pool.closed.length = 0;
    const unset: ServiceModelValue = { $__value__: 'placeholder', source: 'env', name: 'UNSET', secret: false };
    const run = build(
      node('Root', {
        children: { Items: [node('Pool', { id: 'db' }), node('Thing', { id: 'x', attributes: { to: unset } })] },
      }),
    );
    await expect(run).rejects.toThrow("Cannot build Thing 'x'");
    expect(Pool.closed).toEqual(['db']);
  });

  it('gives every reference to a definition the same instance', async () => {
    const target = node('Thing', { id: 'target' });
    const root = await build(
      node('Root', {
        children: {
          Items: [
            node('Thing', {
              id: 'first',
              attributes: {
                to: { $__value__: 'reference', id: 'target', target },
              },
            }),
            target,
          ],
        },
      }),
    );
    const [[[first, second]]] = root.calls as [[Thing[]]];
    expect(first?.args[2]).toBe(second);
  });

  it('gives a block whose id is a reference the instance it refers to, as $target', async () => {
    const target = node('Thing', { id: 'target' });
    const call = node('Call', { id: 'target', target: { $__value__: 'reference', id: 'target', target } });
    const root = await build(node('Root', { children: { Items: [call, target] } }));
    const [[[built, definition]]] = root.calls as [[Thing[]]];
    expect(built?.args).toEqual(['target', definition]);
  });

  it('builds an alias as the definition it stands for, written before or after it', async () => {
    const target = node('Thing', { id: 'target', attributes: { mapping: expression('result') } });
    const alias = node('Thing', { id: 'target', alias: { $__value__: 'reference', id: 'target', target } });
    const root = await build(node('Root', { children: { Child: alias, Items: [target, alias] } }));
    const [[[definition, again]]] = root.calls as [[Thing[]]];
    expect(again).toBe(definition);
    expect(root.args[3]).toBe(definition);
    expect(definition?.args[0]).toBe('target');
  });

  it('reports a definition that depends on itself', async () => {
    const loop = node('Thing', { id: 'loop' });
    loop.attributes.to = { $__value__: 'reference', id: 'loop', target: loop };
    await expect(build(node('Root', { children: { Items: [loop] } }))).rejects.toThrow(
      "Thing 'loop' depends on itself",
    );
  });

  it('names the node it cannot build, and where it is', async () => {
    const broken = node('Unknown', {
      id: 'x',
      source: { file: 'main.tess', importChain: [], line: 4, column: 2 },
    });
    const run = build(node('Root', { children: { Child: broken } }));
    await expect(run).rejects.toBeInstanceOf(BuildError);
    await expect(run).rejects.toThrow(
      "Cannot build Unknown 'x' at main.tess:5:3: The distribution has no type 'Unknown'",
    );
  });

  it('names a placeholder that is not set', async () => {
    await expect(
      build(
        node('Root', {
          children: {
            Config: node('Config', {
              attributes: {
                key: {
                  $__value__: 'placeholder',
                  source: 'secret',
                  name: 'TOKEN',
                  secret: true,
                },
              },
            }),
          },
        }),
      ),
    ).rejects.toThrow("The secret 'TOKEN' is not set");
  });

  it('says where the script reads a placeholder that is not set', async () => {
    await expect(
      build(
        node('Root', {
          children: {
            Config: node('Config', {
              attributes: {
                key: {
                  $__value__: 'placeholder',
                  source: 'env',
                  name: 'PORT',
                  secret: false,
                  location: { file: 'main.tess', importChain: [], line: 6, column: 10 },
                },
              },
            }),
          },
        }),
      ),
    ).rejects.toThrow("The environment variable 'PORT', read at main.tess:7:11, is not set");
  });

  it('reads a file beside the script, and refuses one outside its directory or that cannot be read', async () => {
    const reads: string[] = [];
    const read = (path: string) => {
      reads.push(path);
      return path.endsWith('chat.html') ? Promise.resolve('<h1>Chat</h1>') : Promise.reject(new Error('ENOENT'));
    };
    const page = (name: string, file: string | null = '/app/scripts/main.tess') =>
      new Builder(locator, {}, read)
        .build(
          node('Root', {
            children: {
              Config: node('Config', {
                attributes: {
                  page: {
                    $__value__: 'placeholder',
                    source: 'file',
                    name,
                    secret: false,
                    ...(file === null ? {} : { location: { file, importChain: [], line: 2, column: 9 } }),
                  },
                },
              }),
            },
          }),
        )
        .then((root) => ((root as Thing).args[2] as Settings).values);
    expect(await page('chat.html')).toEqual({ page: '<h1>Chat</h1>' });
    expect(await page('pages/../chat.html')).toEqual({ page: '<h1>Chat</h1>' });
    expect(reads).toEqual(['/app/scripts/chat.html', '/app/scripts/chat.html']);
    await expect(page('../keys/id_rsa')).rejects.toThrow(
      "The file '../keys/id_rsa', read at /app/scripts/main.tess:3:10, is outside the directory of the script",
    );
    await expect(page('/etc/passwd')).rejects.toThrow('is outside the directory of the script');
    await expect(page('missing.html')).rejects.toThrow(
      "The file 'missing.html', read at /app/scripts/main.tess:3:10, cannot be read: ENOENT",
    );
    await expect(page('missing.html', null)).rejects.toThrow("The file 'missing.html' cannot be read: ENOENT");
  });

  it('reads a file outside the directory of the script inside the project root, and the data of a data URL', async () => {
    const files: Record<string, string> = { '/app/data/rates.yaml': 'NL: 4.5\n' };
    const read = (path: string) => {
      const text = files[path];
      return text === undefined ? Promise.reject(new Error('ENOENT')) : Promise.resolve(text);
    };
    const data = (source: 'file' | 'yaml', name: string, root?: string) =>
      new Builder(locator, {}, read, root)
        .build(
          node('Root', {
            children: {
              Config: node('Config', {
                attributes: {
                  rates: {
                    $__value__: 'placeholder',
                    source,
                    name,
                    secret: false,
                    location: { file: '/app/src/main.tess', importChain: [], line: 2, column: 9 },
                  },
                },
              }),
            },
          }),
        )
        .then((root) => (((root as Thing).args[2] as Settings).values as { rates: unknown }).rates);
    expect(await data('yaml', '../data/rates.yaml', '/app')).toEqual({ NL: 4.5 });
    await expect(data('yaml', '../data/rates.yaml')).rejects.toThrow('is outside the directory of the script');
    await expect(data('yaml', '../../etc/passwd', '/app')).rejects.toThrow(
      "The file '../../etc/passwd', read at /app/src/main.tess:3:10, is outside the project root",
    );
    const base64 = Buffer.from('NL: 4.5\n').toString('base64');
    expect(await data('yaml', `data:application/yaml;base64,${base64}`)).toEqual({ NL: 4.5 });
    expect(await data('file', 'data:,%7B%7B%20name%20%7D%7D')).toBe('{{ name }}');
    await expect(data('file', 'data:nope')).rejects.toThrow(
      'The data URL, read at /app/src/main.tess:3:10, is not valid: A data URL must have a comma before its data',
    );
  });

  it('reads the data of a JSON or YAML file, and names a file that does not hold it', async () => {
    const files: Record<string, string> = {
      '/app/scripts/rates.json': '\uFEFF{ "NL": { "base": 4.5 }, "DE": [1, 2] }',
      '/app/scripts/rates.yaml': 'NL:\n  base: 4.5\nDE: [1, 2]\n',
      '/app/scripts/empty.yaml': '',
      '/app/scripts/broken.json': '{ "NL": }',
      '/app/scripts/twice.yaml': 'NL: 1\nNL: 2\n',
      '/app/scripts/binary.yaml': 'key: !!binary aGk=\n',
    };
    const read = (path: string) => {
      const text = files[path];
      return text === undefined ? Promise.reject(new Error('ENOENT')) : Promise.resolve(text);
    };
    const data = (source: 'json' | 'yaml', name: string) =>
      new Builder(locator, {}, read)
        .build(
          node('Root', {
            children: {
              Config: node('Config', {
                attributes: {
                  rates: {
                    $__value__: 'placeholder',
                    source,
                    name,
                    secret: false,
                    location: { file: '/app/scripts/main.tess', importChain: [], line: 2, column: 9 },
                  },
                },
              }),
            },
          }),
        )
        .then((root) => (((root as Thing).args[2] as Settings).values as { rates: unknown }).rates);
    const rates = { NL: { base: 4.5 }, DE: [1, 2] };
    expect(await data('json', 'rates.json')).toEqual(rates);
    expect(await data('yaml', 'rates.yaml')).toEqual(rates);
    expect(await data('yaml', 'empty.yaml')).toBeNull();
    await expect(data('json', 'broken.json')).rejects.toThrow(
      "The file 'broken.json', read at /app/scripts/main.tess:3:10, is not valid JSON: ",
    );
    await expect(data('yaml', 'twice.yaml')).rejects.toThrow(
      "The file 'twice.yaml', read at /app/scripts/main.tess:3:10, is not valid YAML: Map keys must be unique at line 2, column 1",
    );
    await expect(data('yaml', 'binary.yaml')).rejects.toThrow('is not valid YAML: ');
    await expect(data('json', '../rates.json')).rejects.toThrow('is outside the directory of the script');
    await expect(data('yaml', 'missing.yaml')).rejects.toThrow("The file 'missing.yaml', read at");
  });

  it('uses the default of a variable that is not set, and only then', async () => {
    const config = (env: Record<string, string>) =>
      build(
        node('Root', {
          children: {
            Config: node('Config', {
              attributes: {
                greeting: {
                  $__value__: 'placeholder',
                  source: 'env',
                  name: 'GREETING',
                  default: 'Hello',
                  secret: false,
                },
              },
            }),
          },
        }),
        env,
      ).then((root) => (root.args[2] as Settings).values);
    expect(await config({})).toEqual({ greeting: 'Hello' });
    expect(await config({ GREETING: 'Hi' })).toEqual({ greeting: 'Hi' });
    // A variable that is set but empty is a value.
    expect(await config({ GREETING: '' })).toEqual({ greeting: '' });
  });

  it('evaluates a template at instantiation', async () => {
    const root = await build(
      node('Root', {
        attributes: {
          later: {
            $__value__: 'template',
            parts: ['Bearer ', { $__value__: 'expression', source: 'config.t', engine: 'js' }],
          },
        },
        children: { Config: node('Config', { attributes: { t: 'abc' } }) },
      }),
    );
    expect(root.args[1]).toBe('Bearer abc');
  });
});

describe('Builder substitutes and sessions', () => {
  const placeholder = (name: string): ServiceModelValue => ({
    $__value__: 'placeholder',
    source: 'env',
    name,
    secret: false,
  });
  const reference = (target: ServiceModelNode) => ({ $__value__: 'reference', id: target.id ?? '', target }) as const;

  it('builds a substitute in place of a node, for every reference and collection, and the node itself for the substitute that takes it', async () => {
    const a = node('Thing', { id: 'a' });
    const b = node('Thing', { id: 'b' });
    const user = node('Thing', { id: 'user', attributes: { to: reference(a) } });
    const where = { file: '/p/index.test.tess', importChain: [], line: 3, column: 4 };
    const stand = node('Stand', { id: 'a', target: reference(a), source: where });
    const root = node('Root', { children: { Child: user, Items: [a, b] } });
    const built = (await new Builder(locator, {}).build(root, { substitutes: new Map([[a, stand]]) })) as Thing;
    const [[items]] = built.calls as [[Thing[]]];
    const [first, second] = items;
    expect(first?.args.slice(0, 1)).toEqual(['a']);
    expect(first?.args[2]).toEqual(where);
    // The substitute gets the node it replaces, built as itself.
    const original = first?.args[1] as Thing;
    expect(original).toBeInstanceOf(Thing);
    expect(original.args[0]).toBe('a');
    expect(original).not.toBe(first);
    expect((built.args[3] as Thing).args[2]).toBe(first);
    expect(second?.args[0]).toBe('b');
  });

  it("never builds a node a substitute replaces that doesn't take it, nor evaluates its values", async () => {
    Pool.built.length = 0;
    const pool = node('Pool', { id: 'db', attributes: { secret: placeholder('NOT_SET') } });
    const refusing = node('Refuse', { id: 'db', target: reference(pool) });
    const step = node('Step', { id: 'step', attributes: { connector: reference(pool) } });
    const root = node('Root', { children: { Items: [pool, step] } });
    const built = (await new Builder(locator, {}).build(root, { substitutes: new Map([[pool, refusing]]) })) as Thing;
    const [[items]] = built.calls as [[Thing[]]];
    expect(Pool.built).toEqual([]);
    expect(items[0]).toBeInstanceOf(Thing);
    expect(items[0]?.args[0]).toBe('db');
    expect((items[1]?.args[1] as Thing | undefined)?.args[0]).toBe('db');
  });

  it('builds the definition a block refers to only for a type that takes it, as $target', async () => {
    const broken = node('Unknown', { id: 'broken' });
    const named = node('Named', { id: 'broken', target: reference(broken) });
    const call = node('Call', { id: 'a', target: reference(node('Thing', { id: 'a' })) });
    const root = await build(node('Root', { children: { Items: [named, call] } }));
    const [[items]] = root.calls as [[Thing[]]];
    expect(items[0]?.args).toEqual(['broken']);
    expect((items[1]?.args[1] as Thing).args[0]).toBe('a');
  });

  it("builds only what it is asked for, with the model's Config, nodes outside the model too", async () => {
    Pool.built.length = 0;
    Pool.closed.length = 0;
    const pool = node('Pool', { id: 'pool' });
    const unused = node('Pool', { id: 'unused' });
    const config = node('Config', { attributes: { limit: '10', name: expression('"shop"') } });
    const root = node('Root', { children: { Config: config, Items: [pool, unused] } });
    const session = await new Builder(locator, {}).session(root);
    expect(session.config).toEqual({ limit: '10', name: 'shop' });
    expect(Pool.built).toEqual([]);
    const built = (await session.instance(pool)) as Pool;
    expect(built.id).toBe('pool');
    expect(await session.instance(pool)).toBe(built);
    expect(Pool.built).toEqual(['pool']);
    // A node of none of the model's trees reads the scopes its own type declares.
    const outside = node('Refuse', {
      id: 'pool',
      attributes: { mapping: expression('request.path + " " + config.name') },
    });
    const refusing = (await session.instance(outside)) as Thing;
    expect(await (refusing.args[1] as IResolver).resolve({ config: session.config, request: { path: '/x' } })).toBe(
      '/x shop',
    );
    await session.close();
    expect(Pool.closed).toEqual(['pool']);
  });

  it('closes what it built when the root cannot be built', async () => {
    Pool.closed.length = 0;
    // A block whose id refers to a definition needs one.
    const root = node('Root', { children: { Items: [node('Pool', { id: 'first' }), node('Named')] } });
    await expect(new Builder(locator, {}).build(root)).rejects.toThrow(BuildError);
    expect(Pool.closed).toEqual(['first']);
  });

  it('keeps the values of the secrets it reads, each once, as more is built (NFR-002)', async () => {
    const secret = (name: string): ServiceModelValue => ({
      $__value__: 'placeholder',
      source: 'secret',
      name,
      secret: true,
    });
    const config = node('Config', {
      attributes: { token: secret('TOKEN'), again: secret('TOKEN'), empty: secret('EMPTY'), plain: placeholder('X') },
    });
    // A run-time value is compiled, and its placeholders read, when its block is built.
    const pool = node('Thing', { id: 'pool', attributes: { mapping: secret('PASSWORD') } });
    const root = node('Root', { children: { Config: config, Items: [pool] } });
    const session = await new Builder(locator, { TOKEN: 't0ken', EMPTY: '', X: 'x', PASSWORD: 'hunter2' }).session(
      root,
    );
    const { secrets } = session;
    expect(secrets).toEqual(['t0ken']);
    await session.instance(pool);
    expect(secrets).toEqual(['t0ken', 'hunter2']);
    await session.close();
  });

  it('refuses a session whose Config can not be evaluated', async () => {
    const config = node('Config', { attributes: { token: placeholder('NOT_SET') } });
    const failure = new Builder(locator, {}).session(node('Root', { children: { Config: config } }));
    await expect(failure).rejects.toThrow("The environment variable 'NOT_SET' is not set");
    await expect(failure).rejects.toThrow(BuildError);
    await expect(failure).rejects.toMatchObject({ key: 'token' });
    await expect(failure).rejects.toBeInstanceOf(ConfigError);
  });

  describe('with a partial Config (CLI-016)', () => {
    const config = node('Config', {
      attributes: {
        name: '"shop"',
        token: placeholder('NOT_SET'),
        header: {
          $__value__: 'template',
          parts: ['Bearer ', { $__value__: 'expression', source: 'config.token', engine: 'js' }],
        },
        limit: expression('10'),
        level: expression('config.limit * 2'),
      },
    });

    it('leaves out the keys that fail, and those that read them', async () => {
      const session = await new Builder(locator, {}).session(node('Root', { children: { Config: config } }), {
        partialConfig: true,
      });
      expect(session.config).toEqual({ name: '"shop"', limit: 10, level: 20 });
      await session.close();
    });

    it('builds what reads only the keys it has, and nothing that may read one left out', async () => {
      const builder = new Builder(locator, {});
      const rootWith = (title: ServiceModelValue) =>
        node('Root', { attributes: { title }, children: { Config: config } });
      const built = await builder.build(rootWith(expression('config.limit + 1')), { partialConfig: true });
      expect((built as Thing).args[0]).toBe(11);
      // Run-time expressions are compiled, not evaluated, so they may read it.
      const runTime = node('Thing', { attributes: { mapping: expression('config.token') } });
      const withRunTime = node('Root', { children: { Config: config, Child: runTime } });
      await expect(builder.build(withRunTime, { partialConfig: true })).resolves.toBeInstanceOf(Thing);
      for (const source of ['config.token', 'config.header.length', 'Object.keys(config)', 'config["lim" + "it"]']) {
        await expect(builder.build(rootWith(expression(source)), { partialConfig: true })).rejects.toThrow(
          /The expression may read config\.(token|header)(, config\.\w+)*, which can't be evaluated/,
        );
      }
      await expect(
        builder.build(
          rootWith({
            $__value__: 'template',
            parts: ['v', { $__value__: 'expression', source: 'config.token', engine: 'js' }],
          }),
          {
            partialConfig: true,
          },
        ),
      ).rejects.toThrow(BuildError);
    });

    it('fails as before without it', async () => {
      await expect(new Builder(locator, {}).session(node('Root', { children: { Config: config } }))).rejects.toThrow(
        "Cannot evaluate config.token in Config: The environment variable 'NOT_SET' is not set",
      );
    });
  });
});

describe('Builder sessions with values given by name', () => {
  // A block whose values are evaluated at instantiation and at run time,
  // such as a test's, with the scopes of a test's types.
  const given: Record<string, ManifestType> = {
    Given: {
      kind: 'thing',
      export: 'Thing',
      id: 'optional',
      schema: {
        properties: {
          now: { 'x-tessere': { expression: 'instantiation' } },
          later: { 'x-tessere': { expression: 'runtime', scope: ['request', 'fixtures'] } },
          other: { 'x-tessere': { expression: 'runtime', scope: ['request'] } },
        },
      },
      construct: { args: ['now', 'later', 'other'] },
    },
  };
  const givenLocator = new ServiceLocator({
    root: 'Root',
    components: [{ name: 'test', manifest: { types: { ...types, ...given } }, module: { Thing, Settings, Pool } }],
    services: { Service: 'the service' },
    engines,
  });
  const root = node('Root', { children: { Config: node('Config', { attributes: { region: 'eu' } }) } });

  it('gives them to expressions evaluated at instantiation, and to run-time ones whose scope names them', async () => {
    const session = await new Builder(givenLocator, {}).session(root, {
      given: { fixtures: { answer: 'yes', limit: expression('config.region + "-1"') } },
    });
    const block = (await session.instance(
      node('Given', {
        attributes: {
          now: expression('fixtures.answer + " " + fixtures.limit'),
          later: expression('fixtures.answer + " to " + request.path'),
          other: expression('typeof fixtures'),
        },
      }),
    )) as Thing;
    const [now, later, other] = block.args as [unknown, IResolver, IResolver];
    expect(now).toBe('yes eu-1');
    expect(await later.resolve({ config: {}, request: { path: '/a' } })).toBe('yes to /a');
    // A run-time expression whose scope doesn't name them doesn't get them.
    expect(await other.resolve({ config: {}, request: {} })).toBe('undefined');
  });

  it('reads a value given from a file, and names one that can not be evaluated', async () => {
    const read = (path: string) =>
      path.endsWith('answer.json') ? Promise.resolve('{"text":"from a file"}') : Promise.reject(new Error('No file'));
    const file = (name: string): ServiceModelValue => ({
      $__value__: 'placeholder',
      source: 'json',
      name,
      secret: false,
      location: { file: '/p/index.test.tess', importChain: [], line: 1, column: 1 },
    });
    const session = await new Builder(givenLocator, {}, read, '/p').session(root, {
      given: { fixtures: { answer: file('answer.json') } },
    });
    const block = (await session.instance(
      node('Given', { attributes: { now: expression('fixtures.answer.text') } }),
    )) as Thing;
    expect(block.args[0]).toBe('from a file');
    await expect(
      new Builder(givenLocator, {}, read, '/p').session(root, {
        given: { fixtures: { missing: file('missing.json') } },
      }),
    ).rejects.toThrow(
      "Cannot evaluate fixtures: The file 'missing.json', read at /p/index.test.tess:2:2, cannot be read",
    );
  });
});

describe('Builder with the values of process (CORE-045)', () => {
  // A distribution's process values, which give what they are made with.
  const processValues = (values: () => Promise<Record<string, unknown>> | Record<string, unknown>) => ({
    schema: {
      type: 'object' as const,
      properties: [
        { name: 'pid', schema: { type: 'integer' as const }, required: true },
        { name: 'cpus', schema: { type: 'integer' as const }, required: true },
      ],
    },
    getValues: values,
  });
  const locatorWith = (process?: ReturnType<typeof processValues>) =>
    new ServiceLocator({
      root: 'Root',
      components: [{ name: 'test', manifest: { types }, module: { Thing, Settings, Pool } }],
      services: { Service: 'the service' },
      engines,
      process,
    });
  const root = (attributes: Record<string, ServiceModelValue>) =>
    node('Root', { children: { Config: node('Config', { attributes }) } });

  it("gives them to the Config's expressions, and to every other one evaluated at instantiation", async () => {
    const session = await new Builder(locatorWith(processValues(() => ({ pid: 7, cpus: 4 }))), {}).session(
      root({ workers: expression('process.cpus * 2'), id: expression('"shop-" + process.pid') }),
    );
    expect(session.config).toEqual({ workers: 8, id: 'shop-7' });
    const later = (await session.instance(node('Root', { attributes: { later: expression('process.pid') } }))) as Thing;
    expect(later.args[1]).toBe(7);
  });

  it('reads them once for each build, with those pinned in their place', async () => {
    let reads = 0;
    const locator = locatorWith(
      processValues(() => {
        reads += 1;
        return Promise.resolve({ pid: 7, cpus: 4 });
      }),
    );
    const session = await new Builder(locator, {}).session(
      root({ workers: expression('process.cpus'), pid: expression('process.pid') }),
      { process: { cpus: 3 } },
    );
    expect(session.config).toEqual({ workers: 3, pid: 7 });
    expect(reads).toBe(1);
  });

  it('gives a process without values in a distribution that gives none', async () => {
    const session = await new Builder(locatorWith(), {}).session(root({ keys: expression('Object.keys(process)') }));
    expect(session.config).toEqual({ keys: [] });
  });

  it('refuses a pin of a value the distribution does not give, naming those it gives', async () => {
    await expect(
      new Builder(locatorWith(processValues(() => ({ pid: 7, cpus: 4 }))), {}).session(root({}), {
        process: { cpu: 3, region: 'eu' },
      }),
    ).rejects.toThrow(
      "Cannot pin process.cpu, process.region, which the distribution doesn't give. It gives: pid, cpus",
    );
    await expect(new Builder(locatorWith(), {}).session(root({}), { process: { cpus: 3 } })).rejects.toThrow(
      "Cannot pin process.cpus, which the distribution doesn't give. It gives: none",
    );
  });

  it("refuses values that don't match the distribution's schema, as a pin's or the distribution's own", async () => {
    await expect(
      new Builder(locatorWith(processValues(() => ({ pid: 7, cpus: 4 }))), {}).session(root({}), {
        process: { cpus: 'four' },
      }),
    ).rejects.toThrow(BuildError);
    await expect(new Builder(locatorWith(processValues(() => ({ pid: 7 }))), {}).session(root({}))).rejects.toThrow(
      "The values of process don't match the distribution's schema: cpus is required",
    );
  });

  it('names values that can not be read', async () => {
    await expect(
      new Builder(
        locatorWith(
          processValues(() => {
            throw new Error('No metadata');
          }),
        ),
        {},
      ).session(root({})),
    ).rejects.toThrow('Cannot read the values of process: No metadata');
  });
});
