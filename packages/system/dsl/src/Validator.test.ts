import { describe, expect, it } from '@jest/globals';
import type { ExpressionCheck, ExpressionEngines, IExpressionEngine, IResolver } from '@tessere/core';
import type { Manifest, ManifestSchema } from '@tessere/manifest';
import type { Node } from './Node';
import { Parser } from './Parser';
import { ParserLoader } from './ParserLoader';
import { Diagnostic } from './Diagnostics';
import { Validator } from './Validator';

// Indents every line of a script's text by `by` spaces, so that it can be
// put at a depth of a script, in the indented syntax (DSL-032).
function indent(text: string, by: number): string {
  return text
    .split('\n')
    .map((line) => (line === '' ? line : ' '.repeat(by) + line))
    .join('\n');
}

// Reads the whitespace-separated paths in its source. "?" makes the source
// invalid, "~" adds a warning, "$" makes it non-deterministic, and
// "let <name>" declares a name, which is invalid if it is in the scope given.
class FakeEngine implements IExpressionEngine {
  readonly scan = 'code';

  check(source: string, scope?: readonly string[]): ExpressionCheck {
    const declared = /^let (\w+)$/.exec(source)?.[1];
    if (declared !== undefined) {
      const errors =
        scope?.includes(declared) === true ? [{ message: `'${declared}' is given`, line: 0, column: 0 }] : [];
      return { errors, warnings: [], reads: [], readsComplete: true, deterministic: true };
    }
    if (source.includes('?')) {
      const errors = [{ message: 'bad', line: 0, column: 0 }];
      return {
        errors,
        warnings: [],
        reads: [],
        readsComplete: false,
        deterministic: true,
      };
    }
    const paths = source.split(/\s+/).filter((part) => part !== '');
    return {
      errors: [],
      warnings: source.includes('~') ? [{ message: 'careful', line: 0, column: 0 }] : [],
      reads: paths.filter((part) => part !== '~' && part !== '$'),
      readsComplete: true,
      deterministic: !source.includes('$'),
    };
  }

  compile(): IResolver {
    throw new Error('not used');
  }
}

const engines: ExpressionEngines = {
  default: 'js',
  engines: { js: new FakeEngine(), mus: new FakeEngine() },
};

const runtime = { 'x-tessere': { expression: 'runtime' } } as const;
const connectorRef = { 'x-tessere': { reference: 'connector' } } as const;

const manifests: Manifest[] = [
  {
    types: {
      Service: {
        kind: 'service',
        id: 'none',
        schema: {
          additionalProperties: false,
          properties: {
            Config: { 'x-tessere': { component: { kind: 'config' } } },
            Connectors: {
              items: { 'x-tessere': { component: { kind: 'connector' } } },
            },
            Workflows: {
              items: { 'x-tessere': { component: { kind: 'workflow' } } },
            },
          },
        },
      },
      Config: {
        kind: 'config',
        id: 'none',
        schema: {
          additionalProperties: {
            'x-tessere': { expression: 'instantiation' },
          },
        },
      },
      Connector: {
        kind: 'connector',
        id: 'required',
        schema: {
          additionalProperties: false,
          properties: {
            v: runtime,
            other: connectorRef,
            r: connectorRef,
            // A data child that shares its name with the Config type.
            Config: {
              properties: {
                url: { 'x-tessere': { expression: 'instantiation' } },
                b: { 'x-tessere': { expression: 'instantiation' } },
              },
            },
            A: { 'x-tessere': { component: { type: 'A' } } },
            B: { 'x-tessere': { component: { type: 'B' } } },
          },
        },
      },
      A: { kind: 'part', id: 'required', schema: {} },
      B: { kind: 'part', id: 'required', schema: {} },
      Workflow: {
        kind: 'workflow',
        id: 'required',
        schema: {
          additionalProperties: false,
          properties: {
            Steps: {
              items: { 'x-tessere': { component: { kind: 'step' } } },
              'x-tessere': { scope: ['steps'], deterministic: true },
            },
            Others: {
              items: { 'x-tessere': { component: { kind: 'step' } } },
            },
            Hook: {
              'x-tessere': { component: { type: 'Hook' }, scope: ['hooked'] },
            },
          },
        },
        types: {
          Hook: {
            kind: 'hook',
            id: 'none',
            schema: { properties: { run: runtime } },
          },
        },
      },
      Step: {
        kind: 'step',
        id: 'required',
        schema: {
          additionalProperties: false,
          properties: {
            connector: connectorRef,
            targets: { items: connectorRef },
            map: { additionalProperties: connectorRef },
            inputs: {
              items: {
                'x-tessere': { expression: 'runtime', scope: ['item'] },
              },
            },
            value: runtime,
            x: runtime,
            y: runtime,
            fixed: { 'x-tessere': { expression: 'instantiation' } },
            own: { 'x-tessere': { expression: 'runtime', scope: ['local'] } },
          },
        },
      },
    },
  },
];

function validate(root: Node): Diagnostic[] {
  return new Validator(manifests, engines, 'Service').validate(root);
}

function rootOf([root]: Node[]): Node {
  if (root === undefined) {
    throw new Error('Expected a root block');
  }
  return root;
}

function parse(source: string): Node {
  return rootOf(new Parser(source, engines).parse());
}

function codes(source: string): string[] {
  return validate(parse(source)).map(({ code }) => code);
}

function messages(source: string): string[] {
  return validate(parse(source)).map(({ message }) => message);
}

// A service with one step whose body is `body`.
function step(body: string, extra = ''): string {
  return `Service
  Config
    a = 1
  Connectors
    Connector(http)
  Workflows
    Workflow(flow)
      Steps
        Step(one)
${indent(body, 10)}
${indent(extra, 2)}`;
}

describe('references', () => {
  it('accepts a reference to a definition of the expected kind', () => {
    expect(codes(step('connector = @http'))).toEqual([]);
  });

  it('accepts a reference to a definition written later', () => {
    const source = `Service
  Connectors
    Connector(a)
      other = @b
    Connector(b)`;
    expect(codes(source)).toEqual([]);
  });

  it('rejects an id that is not defined, listing candidates of the kind', () => {
    expect(messages(step('connector = @missing'))).toEqual([
      "Nothing is defined with the id 'missing'. Available: http",
    ]);
  });

  it('rejects a reference to a definition of another kind', () => {
    expect(messages(step('connector = @flow'))).toEqual(["'@flow' is a workflow, but a connector is expected here"]);
  });

  it('does not resolve to nested definitions', () => {
    expect(codes(step('connector = @one'))).toEqual(['DSL_UNRESOLVED_REFERENCE']);
  });

  it('checks references inside lists and objects', () => {
    expect(codes(step('targets = [@http, @nope]\nmap\n  k = @gone'))).toEqual([
      'DSL_UNRESOLVED_REFERENCE',
      'DSL_UNRESOLVED_REFERENCE',
    ]);
  });

  it('reports the second definition of a repeated id', () => {
    const source = `Service
  Connectors
    Connector(a)
  Workflows
    Workflow(a)`;
    const [diagnostic, ...rest] = validate(parse(source));
    expect(rest).toEqual([]);
    expect(diagnostic).toMatchObject({
      code: 'DSL_DUPLICATE_ID',
      location: { line: 4, column: 4 },
    });
  });

  it('allows the same id in different parents below the root', () => {
    const source = `Service
  Workflows
    Workflow(a)
      Steps
        Step(s)
    Workflow(b)
      Steps
        Step(s)`;
    expect(codes(source)).toEqual([]);
  });
});

describe('ids below the root', () => {
  function steps(...ids: string[]): string {
    const blocks = ids.map((id) => `Step(${id})`).join('\n');
    return `Service
  Workflows
    Workflow(w)
      Steps
${indent(blocks, 8)}`;
  }

  it('reports the second of two ids in one collection', () => {
    const [diagnostic, ...rest] = validate(parse(steps('a', 'b', 'a')));
    expect(rest).toEqual([]);
    expect(diagnostic).toMatchObject({
      code: 'DSL_DUPLICATE_ID',
      message: "The id 'a' is already used by another definition",
      location: { line: 6 },
    });
  });

  it('reports every repeat of an id', () => {
    expect(codes(steps('a', 'a', 'a'))).toEqual(['DSL_DUPLICATE_ID', 'DSL_DUPLICATE_ID']);
  });

  it('allows one id in two collections of a block', () => {
    const source = `Service
  Workflows
    Workflow(w)
      Steps
        Step(s)
      Others
        Step(s)`;
    expect(codes(source)).toEqual([]);
  });

  it('reports the same id on two child blocks of one block', () => {
    const source = `Service
  Connectors
    Connector(c)
      A(x)
      B(x)`;
    expect(codes(source)).toEqual(['DSL_DUPLICATE_ID']);
  });

  it('reports a repeat from an imported file', async () => {
    const files: Record<string, string> = {
      'main.tess': 'Service\n  Workflows\n    Workflow(w)\n      Steps\n        Step(a)\n        import "./a.tess"',
      'a.tess': 'Step(a)',
    };
    const { root } = await new ParserLoader((path) => Promise.resolve(files[path] ?? '')).load('main.tess');
    expect(validate(rootOf([root].filter((node) => node !== undefined)))).toMatchObject([
      { code: 'DSL_DUPLICATE_ID', location: { file: 'a.tess', line: 0 } },
    ]);
  });
});

describe('values that differ between runs', () => {
  it('allows them where an expression runs once', () => {
    expect(codes(step('fixed = {{ $ }}'))).toEqual([]);
  });

  it('refuses them in a run-time expression', () => {
    expect(codes(step('value = {{ $ }}'))).toEqual(['DSL_NOT_ALLOWED']);
  });

  it("allows them in the service's Config", () => {
    expect(codes('Service\n  Config\n    a = {{ $ }}')).toEqual([]);
  });

  it('allows them in a run-time expression where the manifest does not ask for the same value on every run', () => {
    expect(
      codes('Service\n  Workflows\n    Workflow(w)\n      Others\n        Step(a)\n          value = {{ $ }}'),
    ).toEqual([]);
  });
});

describe('names in scope', () => {
  it('gives the engine the names an expression is compiled with, so that it reports a declaration that hides one', () => {
    expect(codes(step('value = {{ let steps }}'))).toEqual(['DSL_INVALID_EXPRESSION']);
    expect(codes(step('value = {{ let config }}'))).toEqual(['DSL_INVALID_EXPRESSION']);
    expect(codes(step('value = {{ let other }}'))).toEqual([]);
    // Where an expression runs once, only config is given.
    expect(codes(step('fixed = {{ let steps }}'))).toEqual([]);
  });

  it('always allows config', () => {
    expect(codes(step('value = {{ config.a }}'))).toEqual([]);
  });

  it('allows names from enclosing properties', () => {
    expect(codes(step('value = {{ steps.x }}'))).toEqual([]);
  });

  it('allows names declared on the attribute itself', () => {
    expect(codes(step('own = {{ local steps.x }}'))).toEqual([]);
  });

  it('allows names declared on nested values only inside them', () => {
    expect(codes(step('inputs = [{{ item }}]'))).toEqual([]);
    expect(messages(step('value = {{ item }}'))).toEqual([
      "The name 'item' is not available here. Available: config, steps",
    ]);
  });

  it('reports a name once per expression', () => {
    expect(codes(step('value = {{ nope.a nope.b }}'))).toEqual(['DSL_UNKNOWN_NAME']);
  });

  it('limits an instantiation expression to config', () => {
    expect(messages(step('fixed = {{ steps.x }}'))).toEqual([
      "The name 'steps' is not available here. Available: config",
    ]);
  });

  it('does not leak scope to a sibling', () => {
    const source = `Service
  Workflows
    Workflow(w)
      Steps
        Step(s)
          value = {{ steps }}
      Hook
        run = {{ steps }}`;
    expect(messages(source)).toEqual(["The name 'steps' is not available here. Available: config, hooked"]);
  });

  it('resolves nested types from the enclosing type', () => {
    const source = `Service
  Workflows
    Workflow(w)
      Hook
        run = {{ hooked }}`;
    expect(codes(source)).toEqual([]);
  });

  it('reports a block the manifests do not describe, not what it reads', () => {
    const source = `Service
  Unknown
    Mystery(m)
      v = {{ request }}`;
    expect(codes(source)).toEqual(['DSL_UNKNOWN_ATTRIBUTE']);
  });

  it('checks expressions inside lists and objects', () => {
    expect(codes(step('x = [{{ no1 }}]\ny\n  k = {{ no2 }}'))).toEqual(['DSL_UNKNOWN_NAME', 'DSL_UNKNOWN_NAME']);
  });
});

describe('config keys', () => {
  function config(...entries: string[]): string {
    return `Service
  Config
${indent(entries.join('\n'), 4)}`;
  }

  it('allows reading a key defined above', () => {
    expect(codes(config('a = 1', 'b = {{ config.a }}'))).toEqual([]);
  });

  it('rejects reading a key defined below', () => {
    expect(messages(config('b = {{ config.a }}', 'a = 1'))).toEqual([
      "'config.a' is read before it is defined: move it above this entry in Config",
    ]);
  });

  it('rejects a key reading itself', () => {
    expect(codes(config('a = {{ config.a }}'))).toEqual(['DSL_UNKNOWN_CONFIG_KEY']);
  });

  it('applies the order inside objects and lists in Config', () => {
    expect(codes(config('a\n  k = {{ config.b }}', 'b = [{{ config.a }}]'))).toEqual(['DSL_UNKNOWN_CONFIG_KEY']);
  });

  it('allows any defined key outside Config', () => {
    expect(codes(step('value = {{ config.a }}'))).toEqual([]);
  });

  it('rejects a key that is never defined, listing the defined ones', () => {
    expect(messages(step('value = {{ config.nope }}'))).toEqual(["'config.nope' is not defined in Config. Defined: a"]);
  });

  it('reports a key once per expression', () => {
    expect(codes(step('value = {{ config.n.x config.n.y }}'))).toEqual(['DSL_UNKNOWN_CONFIG_KEY']);
  });

  it('allows reading config as a whole', () => {
    expect(codes(step('value = {{ config }}'))).toEqual([]);
  });

  it('reports keys when the service has no Config', () => {
    const source = `Service
  Connectors
    Connector(c)
      v = {{ config.a }}`;
    expect(messages(source)).toEqual(["'config.a' is not defined in Config. Defined: none"]);
  });

  it("does not treat a data child named Config as the service's Config", () => {
    const source = `Service
  Config
    a = 1
  Connectors
    Connector(c)
      Config
        url = {{ config.a }}
        b = {{ config.url }}`;
    expect(messages(source)).toEqual(["'config.url' is not defined in Config. Defined: a"]);
  });
});

describe('template strings', () => {
  it('accepts names and keys that exist', () => {
    expect(codes(step('value = "a {{ steps.x }} b {{ config.a }}"'))).toEqual([]);
  });

  it('checks every expression in a string', () => {
    expect(codes(step('value = "{{ nope }} {{ config.typo }}"'))).toEqual([
      'DSL_UNKNOWN_NAME',
      'DSL_UNKNOWN_CONFIG_KEY',
    ]);
  });

  it('applies the scope of where the string is written', () => {
    expect(codes(step('fixed = "{{ steps.x }}"'))).toEqual(['DSL_UNKNOWN_NAME']);
  });

  it('applies the order of Config', () => {
    expect(codes('Service\n  Config\n    a = "{{ config.b }}"\n    b = 1')).toEqual(['DSL_UNKNOWN_CONFIG_KEY']);
  });

  it('refuses values that differ between runs in a run-time string', () => {
    expect(codes(step('value = "{{ $ }}"'))).toEqual(['DSL_NOT_ALLOWED']);
  });

  it('points at the expression inside the string', () => {
    const source = 'Service\n  Connectors\n    Connector(c)\n      v = "a {{ nope }}"';
    expect(validate(parse(source))[0]?.location).toMatchObject({
      line: 3,
      column: 13,
    });
  });

  it('checks templates inside lists and objects', () => {
    expect(codes(step('x = ["{{ no1 }}"]\ny\n  k = "{{ no2 }}"'))).toEqual(['DSL_UNKNOWN_NAME', 'DSL_UNKNOWN_NAME']);
  });
});

describe('engine results', () => {
  it('uses the engine an expression selects', () => {
    expect(codes(step('value = (mus){{ nope }}'))).toEqual(['DSL_UNKNOWN_NAME']);
  });

  it('reports warnings without failing the script', () => {
    const [diagnostic, ...rest] = validate(parse(step('value = {{ ~ }}')));
    expect(rest).toEqual([]);
    expect(diagnostic).toMatchObject({
      severity: 'warning',
      code: 'DSL_EXPRESSION_WARNING',
      message: 'careful',
    });
  });

  it('reports an invalid expression in an AST parsed without engines', () => {
    const root = rootOf(new Parser(step('value = {{ ? }}')).parse());
    expect(new Validator(manifests, engines, 'Service').validate(root).map(({ code }) => code)).toEqual([
      'DSL_INVALID_EXPRESSION',
    ]);
  });

  it('reports an unknown engine in an AST parsed without engines', () => {
    const root = rootOf(new Parser(step('value = (nope){{ a }}')).parse());
    expect(new Validator(manifests, engines, 'Service').validate(root).map(({ message }) => message)).toEqual([
      "Unknown expression engine 'nope'. Available: js, mus",
    ]);
  });
});

describe('source locations', () => {
  it('names the line and column of an expression', () => {
    const source = 'Service\n  Connectors\n    Connector(c)\n      v = {{ nope }}';
    const [diagnostic] = validate(parse(source));
    expect(diagnostic?.location).toMatchObject({ line: 3, column: 10 });
  });

  it('names the file an imported definition came from', async () => {
    const files: Record<string, string> = {
      'main.tess': 'Service\n  Connectors\n    import "./a.tess"',
      'a.tess': 'Connector(c)\n  r = @missing',
    };
    const { root } = await new ParserLoader((path) => Promise.resolve(files[path] ?? '')).load('main.tess');
    const [diagnostic] = validate(rootOf([root].filter((node) => node !== undefined)));
    expect(diagnostic?.location).toEqual({
      file: 'a.tess',
      importChain: ['main.tess'],
      line: 1,
      column: 6,
      end: { line: 1, column: 14 },
    });
    expect(diagnostic?.toString()).toBe(
      "a.tess:2:7: error DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'missing'. Available: c\n  imported from main.tess",
    );
  });

  it('prints a diagnostic without a location', () => {
    expect(new Diagnostic('error', 'DSL_UNKNOWN_NAME', 'nope', null).toString()).toBe('error DSL_UNKNOWN_NAME: nope');
  });
});

// A type may have both `exactlyOne` and `atMostOne`, as the Redis
// connector's request does, and each is checked on its own (DSL-112).
describe('exactlyOne and atMostOne on one schema', () => {
  const choices = { exactlyOne: ['key', 'channel'], atMostOne: ['value', 'fields'] };
  const request: ManifestSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      key: { type: 'string' },
      channel: { type: 'string' },
      value: { type: 'string' },
      fields: { type: 'object' },
    },
    'x-tessere': choices,
  };
  const both: Manifest = {
    types: {
      Service: {
        kind: 'service',
        id: 'none',
        schema: {
          type: 'object',
          properties: {
            Workflows: { type: 'array', items: { 'x-tessere': { component: { kind: 'workflow' } } } },
            Connectors: { type: 'array', items: { 'x-tessere': { component: { kind: 'connector' } } } },
            Mocks: { type: 'array', items: { 'x-tessere': { component: { kind: 'mock' } } } },
          },
        },
      },
      Workflow: {
        kind: 'workflow',
        id: 'required',
        schema: { type: 'object', properties: { Result: { 'x-tessere': { schema: true } } } },
      },
      Kv: { kind: 'connector', id: 'required', schema: { type: 'object' }, request },
      // A block with both groups, the second of which holds a result in
      // place of an error, and an object with both.
      Call: {
        kind: 'mock',
        id: { reference: 'workflow' },
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            key: { type: 'string' },
            channel: { type: 'string' },
            result: { 'x-tessere': { keysOf: { reference: '$id', schema: 'Result' } } },
            error: { type: 'string' },
            options: request,
          },
          'x-tessere': { exactlyOne: ['key', 'channel'], atMostOne: ['result', 'error'] },
        },
      },
      // A mock of the connector, whose request is an example of the
      // connector's.
      Mock: {
        kind: 'mock',
        id: { reference: 'connector' },
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            request: { type: 'object', 'x-tessere': { schemaOf: { field: 'request', partial: true } } },
          },
        },
      },
    },
  };
  const validator = new Validator([both], engines, 'Service');
  const run = (mocks: string) =>
    validator
      .validate(
        parse(`Service
  Workflows
    Workflow(flow)
      Result
        total: number
  Connectors
    Kv(kv)
  Mocks
${indent(mocks, 4)}`),
      )
      .map(({ code, message }) => `${code}: ${message}`);

  it('takes one of the first group and none or one of the second, in a block', () => {
    expect(run('Call(@flow)\n  key = "k"\n  result\n    total = 1')).toEqual([]);
    expect(run('Call(@flow)\n  channel = "c"\n  error = "e"')).toEqual([]);
  });

  it('reports several of either group of a block, and none of the first', () => {
    expect(run('Call(@flow)\n  key = "k"\n  error = "e"\n  result\n    total = 1')).toEqual([
      'DSL_EXCLUSIVE: Call takes only one of result, error, not result and error',
    ]);
    expect(run('Call(@flow)\n  error = "e"')).toEqual(['DSL_MISSING_REQUIRED: Call needs one of: key, channel']);
    expect(run('Call(@flow)\n  key = "k"\n  channel = "c"\n  error = "e"\n  result\n    total = 1')).toEqual([
      'DSL_EXCLUSIVE: Call takes only one of key, channel, not key and channel',
      'DSL_EXCLUSIVE: Call takes only one of result, error, not result and error',
    ]);
  });

  it('leaves out an entry of the second group for another, when the first group is given too', () => {
    expect(run('Call(@flow)\n  key = "k"\n  error = "e"')).toEqual([]);
    // Without the error, the result left out is checked as empty.
    expect(run('Call(@flow)\n  key = "k"')).toEqual([
      "DSL_MISSING_REQUIRED: 'total' is required by the Result of @flow",
    ]);
  });

  it('reports several of either group of an object, and none of the first', () => {
    const options = (body: string) => run(`Call(@flow)\n  key = "k"\n  error = "e"\n  options\n${indent(body, 4)}`);
    expect(options('key = "k"\nvalue = "v"')).toEqual([]);
    expect(options('key = "k"\nvalue = "v"\nfields\n  a = 1')).toEqual([
      "DSL_EXCLUSIVE: 'options' takes only one of value, fields, not value and fields",
    ]);
    expect(options('value = "v"')).toEqual(["DSL_MISSING_REQUIRED: 'options' needs one of: key, channel"]);
  });

  it('checks both groups of an example, of each of which it gives at most one', () => {
    const mock = (body: string) => run(`Mock(@kv)\n  request\n${indent(body, 4)}`);
    expect(mock('value = "v"')).toEqual([]);
    expect(mock('key = "k"\nchannel = "c"')).toEqual([
      "DSL_EXCLUSIVE: 'request' takes only one of key, channel, not key and channel",
    ]);
    expect(mock('key = "k"\nvalue = "v"\nfields\n  a = 1')).toEqual([
      "DSL_EXCLUSIVE: 'request' takes only one of value, fields, not value and fields",
    ]);
  });
});

// An entry that a block, or an object, may give only when another attribute
// has one of some values, or must give when it has one (DSL-138).
describe('onlyWhen and requiredWhen', () => {
  const rules = {
    onlyWhen: { retryCount: { onFailure: ['skip', 'dead-letter'] }, deadLetter: { onFailure: ['dead-letter'] } },
    requiredWhen: { deadLetter: { onFailure: ['dead-letter'] } },
  };
  const properties: Record<string, ManifestSchema> = {
    onFailure: {
      enum: ['retry', 'skip', 'dead-letter'],
      default: 'retry',
      'x-tessere': { expression: 'instantiation', placeholders: true },
    },
    retryCount: { type: 'integer' },
    deadLetter: { type: 'string', 'x-tessere': { expression: 'instantiation' } },
  };
  const manifest: Manifest = {
    types: {
      Service: {
        kind: 'service',
        id: 'none',
        schema: {
          type: 'object',
          properties: { Routes: { type: 'array', items: { 'x-tessere': { component: { kind: 'route' } } } } },
        },
      },
      Route: {
        kind: 'route',
        id: 'none',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ...properties,
            // An object whose keys keep to the same rules, without a default.
            options: {
              type: 'object',
              additionalProperties: false,
              properties: { ...properties, onFailure: { enum: ['retry', 'skip', 'dead-letter'] } },
              'x-tessere': rules,
            },
          },
          'x-tessere': rules,
        },
      },
    },
  };
  const validator = new Validator([manifest], engines, 'Service');
  const diagnostics = (route: string) => validator.validate(parse(`Service\n  Routes\n${indent(route, 4)}`));
  const run = (route: string) => diagnostics(route).map(({ code, message }) => `${code}: ${message}`);

  it('takes an entry when the other attribute has one of the values', () => {
    expect(run('Route\n  onFailure = "skip"\n  retryCount = 2')).toEqual([]);
    expect(run('Route\n  onFailure = "dead-letter"\n  deadLetter = "dlq"\n  retryCount = 1')).toEqual([]);
    expect(run('Route\n  onFailure = "retry"')).toEqual([]);
  });

  it('reports an entry that the value refuses, at the entry, naming both attributes and the values', () => {
    const [reported, ...others] = diagnostics('Route\n  onFailure = "retry"\n  retryCount = 2');
    expect(others).toEqual([]);
    expect(`${reported?.code}: ${reported?.message}`).toBe(
      `DSL_EXCLUSIVE: Route takes 'retryCount' only when 'onFailure' is "skip" or "dead-letter", not "retry"`,
    );
    // At retryCount: lines are counted from 0.
    expect(reported?.location).toMatchObject({ line: 4, column: 6 });
    expect(run('Route\n  onFailure = "skip"\n  deadLetter = "dlq"')).toEqual([
      `DSL_EXCLUSIVE: Route takes 'deadLetter' only when 'onFailure' is "dead-letter", not "skip"`,
    ]);
  });

  it('reports an entry that the value requires, naming both attributes and the value', () => {
    expect(run('Route\n  onFailure = "dead-letter"')).toEqual([
      `DSL_MISSING_REQUIRED: Route needs 'deadLetter' when 'onFailure' is "dead-letter"`,
    ]);
  });

  it("takes the other attribute's default when it is left out", () => {
    expect(run('Route\n  retryCount = 2')).toEqual([
      `DSL_EXCLUSIVE: Route takes 'retryCount' only when 'onFailure' is "skip" or "dead-letter", not "retry", its default`,
    ]);
    expect(run('Route')).toEqual([]);
  });

  it('checks nothing when the other attribute is an expression or a placeholder', () => {
    expect(run('Route\n  onFailure = {{ config }}\n  retryCount = 2')).toEqual([]);
    expect(run('Route\n  onFailure = {{ config }}')).toEqual([]);
    expect(run('Route\n  onFailure = %env(ON_FAILURE)%\n  retryCount = 2')).toEqual([]);
  });

  it('checks the entry, not its value, which may be an expression', () => {
    expect(run('Route\n  onFailure = "dead-letter"\n  deadLetter = {{ config }}')).toEqual([]);
    expect(run('Route\n  deadLetter = {{ config }}')).toEqual([
      `DSL_EXCLUSIVE: Route takes 'deadLetter' only when 'onFailure' is "dead-letter", not "retry", its default`,
    ]);
  });

  it('checks the keys of an object, and nothing when the other key is left out without a default', () => {
    const options = (body: string) => run(`Route\n  options\n${indent(body, 4)}`);
    expect(options('onFailure = "skip"\nretryCount = 2')).toEqual([]);
    expect(options('retryCount = 2')).toEqual([]);
    expect(options('onFailure = "retry"\nretryCount = 2')).toEqual([
      `DSL_EXCLUSIVE: 'options' takes 'retryCount' only when 'onFailure' is "skip" or "dead-letter", not "retry"`,
    ]);
    expect(options('onFailure = "dead-letter"')).toEqual([
      `DSL_MISSING_REQUIRED: 'options' needs 'deadLetter' when 'onFailure' is "dead-letter"`,
    ]);
  });

  it('checks no rule whose entry has a default, which the runtime would count as given', () => {
    const withDefaults: Manifest = {
      types: {
        ...manifest.types,
        Route: {
          kind: 'route',
          id: 'none',
          schema: {
            type: 'object',
            properties: {
              ...properties,
              retryCount: { type: 'integer', default: 3 },
              deadLetter: { type: 'string', default: 'dlq' },
            },
            'x-tessere': rules,
          },
        },
      },
    };
    const check = (route: string) =>
      new Validator([withDefaults], engines, 'Service')
        .validate(parse(`Service\n  Routes\n${indent(route, 4)}`))
        .map(({ code, message }) => `${code}: ${message}`);
    expect(check('Route\n  onFailure = "retry"\n  retryCount = 2')).toEqual([]);
    expect(check('Route\n  onFailure = "dead-letter"')).toEqual([]);
  });
});
