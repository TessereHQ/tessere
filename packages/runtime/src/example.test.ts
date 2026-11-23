import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';
import type { ServiceModelNode, ServiceModelReference } from '@tessere/core';
import { Dsl, ParserLoader, Validator } from '@tessere/dsl';
import type { Manifest } from '@tessere/manifest';
import { ExpressionEngine as CoffeeScriptExpressionEngine } from '@tessere/expression-coffeescript';
import { ExpressionEngine as JavaScriptExpressionEngine } from '@tessere/expression-javascript';
import { ExpressionEngine as MustacheExpressionEngine } from '@tessere/expression-mustache';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const script = join(root, 'examples/extended/index.tess');

type ServiceDefinition = {
  root: string;
  components: (string | { package: string })[];
};

async function readYaml<T>(path: string): Promise<T> {
  return parse(await readFile(join(root, path), 'utf8')) as T;
}

async function loadManifests(definition: ServiceDefinition): Promise<Manifest[]> {
  return Promise.all(
    definition.components.map((component) => {
      const name = typeof component === 'string' ? component : component.package;
      const folder = name.replace('@tessere/', '');
      return readYaml<Manifest>(`packages/components/${folder}/manifest.yaml`);
    }),
  );
}

const engines = {
  default: 'js',
  engines: {
    js: new JavaScriptExpressionEngine(),
    mus: new MustacheExpressionEngine(),
    pour: new CoffeeScriptExpressionEngine(),
  },
};

// Validates the example, with `edit` applied to its main file.
async function validate(edit: (source: string) => string): Promise<string[]> {
  const definition = await readYaml<ServiceDefinition>('examples/extended/services.yaml');
  const validator = new Validator(await loadManifests(definition), engines, definition.root);
  const read = async (path: string): Promise<string> => {
    const source = await readFile(path, 'utf8');
    return path === script ? edit(source) : source;
  };
  const [project] = await new ParserLoader(read, engines).load(script);
  if (project === undefined) {
    throw new Error('Expected a root block');
  }
  return validator.validate(project).map(({ code }) => code);
}

function replacing(from: string, to: string): (source: string) => string {
  return (source) => {
    if (!source.includes(from)) {
      throw new Error(`Not in the example: ${from}`);
    }
    return source.replace(from, to);
  };
}

describe('examples/extended', () => {
  it('matches the manifests of its distribution', async () => {
    await expect(validate((source) => source)).resolves.toEqual([]);
  });

  it.each([
    ['HttpListener(my-http-listener)', 'HttpLisener(my-http-listener)', 'DSL_UNKNOWN_TYPE'],
    ['HttpConnector(my-http-api-connector)', 'HttpConnector', 'DSL_ID_REQUIRED'],
    ['timeout = 30_000', 'timeut = 30_000', 'DSL_UNKNOWN_ATTRIBUTE'],
    ['timeout = 30_000', 'timeout = "soon"', 'DSL_INVALID_VALUE'],
    ['method = "POST"', 'method = "FETCH"', 'DSL_INVALID_VALUE'],
    ['title = "Title of this project"', 'title = %env(TITLE)%', 'DSL_NOT_ALLOWED'],
    ['license = "MIT"', 'license = {{ config.env }}', 'DSL_NOT_ALLOWED'],
    ['firstname = {{ request.body?.firstname }}', 'surname = {{ request.body?.firstname }}', 'DSL_INVALID_VALUE'],
    ['Workflow(@my-workflow)', 'Workflow(@nope)', 'DSL_UNRESOLVED_REFERENCE'],
    ['Workflow(@my-workflow)', 'Workflow(@my-http-api-connector)', 'DSL_UNRESOLVED_REFERENCE'],
    ['workflow = @my-workflow', 'workflow = @nope', 'DSL_UNRESOLVED_REFERENCE'],
    ['Handler(@validate-request-id)', 'Handler(@nope)', 'DSL_UNRESOLVED_REFERENCE'],
    ['Responder(bad-request)\n', 'Responder\n', 'DSL_ID_REQUIRED'],
    ['{{ state.new_data }}', '{{ request.body }}', 'DSL_UNKNOWN_NAME'],
    ['{{ state.resource_data.status }}', '{{ session.id }}', 'DSL_UNKNOWN_NAME'],
    ['message = {{ log.message }}', 'message = {{ request.path }}', 'DSL_UNKNOWN_NAME'],
    ['resolver = {{ state.resource_data.data.key }}', 'resolver = {{ util.uuid() }}', 'DSL_NOT_ALLOWED'],
    ['{{ config.key_b }}', '{{ config.nope }}', 'DSL_UNKNOWN_CONFIG_KEY'],
    // A step's options are checked against its connector's request (CONN-008).
    ['operation = "stat"', 'operation = "stats"', 'DSL_INVALID_VALUE'],
    ['path = "/test"', 'paht = "/test"', 'DSL_INVALID_VALUE'],
    ['path = "/test"', 'path = %env(TEST_PATH)%', 'DSL_NOT_ALLOWED'],
    // A query is one of the step's own connector, and SQL is never an expression.
    ['query = @order-by-id\n', 'query = @cancel-ordr\n', 'DSL_UNRESOLVED_REFERENCE'],
    [
      'sql = "SELECT name, email FROM customers WHERE id = :id"',
      'sql = {{ `SELECT name FROM customers WHERE id = ${params.id}` }}',
      'DSL_NOT_ALLOWED',
    ],
    // So is a document of MongoDB: a value a run gives is a parameter.
    ['filter\n            order = ":order"', 'filter\n            order = {{ params.id }}', 'DSL_NOT_ALLOWED'],
    ['filter\n            order = ":order"', 'filter = {{ ({ order: params.id }) }}', 'DSL_NOT_ALLOWED'],
    ['query = @record-event', 'query = @record-evnt', 'DSL_UNRESOLVED_REFERENCE'],
    ['operation = "find"', 'operation = "findAll"', 'DSL_INVALID_VALUE'],
  ])('rejects %s changed to %s', async (from, to, code) => {
    await expect(validate(replacing(from, to))).resolves.toContain(code);
  });

  it('rejects a missing required attribute', async () => {
    await expect(validate(replacing('path = "/api/v1/resource"\n', '\n'))).resolves.toEqual(['DSL_MISSING_REQUIRED']);
  });

  describe('service model', () => {
    async function buildModel(): Promise<ServiceModelNode> {
      const definition = await readYaml<ServiceDefinition>('examples/extended/services.yaml');
      const { model, diagnostics } = await new Dsl({
        read: (path) => readFile(path, 'utf8'),
        manifests: await loadManifests(definition),
        engines,
        rootType: definition.root,
      }).process(script);
      if (model === null) {
        throw new Error(diagnostics.map(String).join('\n'));
      }
      return model;
    }

    function collection(node: ServiceModelNode | undefined, name: string): ServiceModelNode[] {
      return node?.children[name] as ServiceModelNode[];
    }

    it('builds the whole project', async () => {
      const model = await buildModel();
      expect(model).toMatchObject({ type: 'Project', kind: 'project' });
      expect(Object.keys(model.children).sort()).toEqual([
        'Agents',
        'Config',
        'Connectors',
        'Listeners',
        'Logger',
        'Models',
        'Workflows',
      ]);
    });

    it("puts the app log's sinks in its Logger block", async () => {
      const logger = (await buildModel()).children.Logger as ServiceModelNode;
      expect(logger).toMatchObject({ type: 'Logger', kind: 'logger' });
      expect(collection(logger, 'Sinks').map(({ type, id }) => [type, id])).toEqual([
        ['ConsoleSink', undefined],
        ['SplunkSink', undefined],
      ]);
    });

    it('qualifies nested types and splices imports', async () => {
      const [listener, , openapi] = collection(await buildModel(), 'Listeners');
      const [route] = collection(listener, 'Routes');
      expect(route?.type).toBe('HttpListener/Route');
      expect(collection(route, 'Handlers').map(({ type }) => type)).toEqual([
        'HttpListener/Handler',
        'HttpListener/Handler',
        'HttpListener/Handler',
      ]);
      expect(collection(listener, 'Responders').map(({ type, id }) => [type, id])).toContainEqual([
        'HttpListener/Responder',
        'not-found',
      ]);
      const responders = collection(collection(openapi, 'Routes')[0], 'Responders');
      expect(responders.map(({ id }) => id)).toEqual(['my-http-responder', 'my-error-responder']);
      expect(responders[1]?.source?.file).toMatch(/server-error\.responder\.tess$/);
    });

    it("points a route's aliases at the listener's handlers, and calls at their workflows", async () => {
      const model = await buildModel();
      const [listener] = collection(model, 'Listeners');
      const [auth, requestId, inline] = collection(collection(listener, 'Routes')[0], 'Handlers');
      const [validateAuth, validateRequestId] = collection(listener, 'Handlers');
      expect(auth?.alias?.target).toBe(validateAuth);
      expect(requestId?.alias?.target).toBe(validateRequestId);
      const call = inline?.children.Workflow as ServiceModelNode;
      expect(call).toMatchObject({ type: 'HttpListener/Handler/Workflow', kind: 'call', id: 'my-workflow' });
      const myWorkflow = collection(model, 'Workflows').find(({ id }) => id === 'my-workflow');
      expect(call.target?.target).toBe(myWorkflow);
    });

    it('points references at their definitions', async () => {
      const model = await buildModel();
      const [, , openapi] = collection(model, 'Listeners');
      const [route] = collection(openapi, 'Routes');
      const handler = route?.children.Handler as ServiceModelNode;
      const reference = handler.attributes.workflow as ServiceModelReference;
      expect(reference.target).toBe(collection(model, 'Workflows').find(({ id }) => id === 'my-workflow'));
    });

    it('marks secrets and keeps placeholders unresolved', async () => {
      const config = (await buildModel()).children.Config as ServiceModelNode;
      expect(config.attributes.key_a).toMatchObject({
        $__value__: 'placeholder',
        source: 'secret',
        name: 'SECRET',
        secret: true,
      });
    });

    it('applies defaults and records templates', async () => {
      const model = await buildModel();
      const [connector] = collection(model, 'Connectors');
      const [listener] = collection(model, 'Listeners');
      expect(listener?.attributes.Config).toMatchObject({ host: '0.0.0.0' });
      expect(connector?.attributes.Config).toMatchObject({
        headers: {
          Authorization: {
            $__value__: 'template',
            parts: ['Bearer ', { source: 'config.key_a', engine: 'js' }],
          },
        },
      });
    });
  });
});

// The other scripts follow the extended example, and run on the Standard
// Distribution, so each must keep matching its manifests.
describe.each([
  'examples/hello/index.tess',
  'examples/hello-postgres/index.tess',
  'examples/hello-mysql/index.tess',
  'examples/hello-mongodb/index.tess',
  'examples/logging/index.tess',
  'examples/tea-shop/src/index.tess',
  'docs/index.tess',
])('%s', (path) => {
  it('matches the manifests of the Standard Distribution', async () => {
    const definition = await readYaml<ServiceDefinition>('packages/runtime/services.yaml');
    const validator = new Validator(await loadManifests(definition), engines, definition.root);
    const [project] = await new ParserLoader((file) => readFile(file, 'utf8'), engines).load(join(root, path));
    if (project === undefined) {
      throw new Error('Expected a root block');
    }
    expect(validator.validate(project).map(String)).toEqual([]);
  });
});
