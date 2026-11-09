import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';
import { ParserLoader, Validator } from '@tessere/dsl';
import type { Manifest } from '@tessere/dsl';
import { JavaScriptExpressionEngine } from '@tessere/expression-javascript';
import { MustacheExpressionEngine } from '@tessere/expression-mustache';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const script = join(root, 'examples/extended/index.tess');

interface ServiceDefinition {
  root: string;
  components: (string | { package: string })[];
}

async function readYaml<T>(path: string): Promise<T> {
  return parse(await readFile(join(root, path), 'utf8')) as T;
}

async function loadManifests(
  definition: ServiceDefinition,
): Promise<Manifest[]> {
  return Promise.all(
    definition.components.map((component) => {
      const name =
        typeof component === 'string' ? component : component.package;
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
  },
};

// Validates the example, with `edit` applied to its main file.
async function validate(edit: (source: string) => string): Promise<string[]> {
  const definition = await readYaml<ServiceDefinition>(
    'examples/extended/services.yaml',
  );
  const validator = new Validator(
    await loadManifests(definition),
    engines,
    definition.root,
  );
  const read = async (path: string): Promise<string> => {
    const source = await readFile(path, 'utf8');
    return path === script ? edit(source) : source;
  };
  const [project] = await new ParserLoader(read, engines).load(script);
  if (project === undefined) throw new Error('Expected a root block');
  return validator.validate(project).map(({ code }) => code);
}

function replacing(from: string, to: string): (source: string) => string {
  return (source) => {
    if (!source.includes(from)) throw new Error(`Not in the example: ${from}`);
    return source.replace(from, to);
  };
}

describe('examples/extended', () => {
  it('matches the manifests of its distribution', async () => {
    await expect(validate((source) => source)).resolves.toEqual([]);
  });

  it.each([
    [
      'HttpListener(my-http-listener)',
      'HttpLisener(my-http-listener)',
      'DSL_UNKNOWN_TYPE',
    ],
    [
      'HttpConnector(my-http-api-connector)',
      'HttpConnector',
      'DSL_ID_REQUIRED',
    ],
    ['timeout = 30', 'timeut = 30', 'DSL_UNKNOWN_ATTRIBUTE'],
    ['timeout = 30', 'timeout = "soon"', 'DSL_INVALID_VALUE'],
    ['method = "POST"', 'method = "FETCH"', 'DSL_INVALID_VALUE'],
    [
      'title = "Title of this project"',
      'title = %env(TITLE)%',
      'DSL_NOT_ALLOWED',
    ],
    ['license = "MIT"', 'license = {{ config.env }}', 'DSL_NOT_ALLOWED'],
    [
      'firstname = {{ request.body.firstname }}',
      'surname = {{ request.body.firstname }}',
      'DSL_INVALID_VALUE',
    ],
    ['workflow = @my-workflow', 'workflow = @nope', 'DSL_UNRESOLVED_REFERENCE'],
    ['{{ state.new_data }}', '{{ request.body }}', 'DSL_UNKNOWN_NAME'],
    ['{{ config.key_b }}', '{{ config.nope }}', 'DSL_UNKNOWN_CONFIG_KEY'],
  ])('rejects %s changed to %s', async (from, to, code) => {
    await expect(validate(replacing(from, to))).resolves.toContain(code);
  });

  it('rejects a missing required attribute', async () => {
    await expect(
      validate(replacing('path = "/api/v1/resource"\n', '\n')),
    ).resolves.toEqual(['DSL_MISSING_REQUIRED']);
  });
});
