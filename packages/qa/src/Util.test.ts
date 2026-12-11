import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Runtime } from '@tessere/runtime';
import { shout } from './Helpers';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// The helpers that the distribution mounts on its expression engines
// (CORE-051), on the distribution of the end-to-end tests (NFR-019): the whole
// of lodash and Node.js's randomUUID on the JavaScript engine, which
// CoffeeScript runs on, and one of its own on Mustache. The project is written to a
// directory of its own (NFR-018).

// Keeps the system log out of the test output.
const env = { LOG_LEVEL: 'fatal' };

const SCRIPT = `Project
  title = "Helpers"

  Config
    instance = {{ util.uuid() }}

  HttpListener(web)
    Config
      port = 8080
    Routes
      Route(greet)
        method = "POST"
        path = "/greet"
        Handlers
          Handler
            Workflow(@greet)
              params
                name = {{ request.body?.name }}
            Responders
              Responder
                body = {{ workflow }}

  Workflow(greet)
    Params
      name: string
    Result
      js: string
      pour: string
      mus: string
      instance: boolean
      resolver = {{ ({ js: state.js, pour: state.pour, mus: state.mus, instance: config.instance.length === 36 }) }}
    Steps
      DataStep(js)
        resolver = {{ util.lodash.capitalize(params.name) }}
      DataStep(pour)
        resolver = (pour){{ util.lodash.kebabCase "Hello #{params.name}" }}
      DataStep(mus)
        resolver = (mus){{
            {{#util.shout}}hello {{params.name}}{{/util.shout}}
          }}
`;

const TESTS = `TestSuite
  Test(greets)
    Workflow(@greet)
      params
        name = "ada"
    Expect
      result
        js = "Ada"
        pour = "hello-ada"
        mus = "HELLO ADA!"
        instance = true
`;

const runtimes: Runtime[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function project(script: string, tests = TESTS): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-qa-util-'));
  dirs.push(dir);
  await writeFile(join(dir, 'index.tess'), script);
  await writeFile(join(dir, 'index.test.tess'), tests);
  return dir;
}

async function runtime(): Promise<Runtime> {
  const created = await Runtime.create(distribution, { env });
  runtimes.push(created);
  return created;
}

describe('helpers on util', () => {
  it("of the distribution's own include a Mustache lambda, which renders its section's text", () => {
    expect(shout()('hi {{name}}', (text) => text.replace('{{name}}', 'ada'))).toBe('HI ADA!');
  });

  it('are called by JavaScript, CoffeeScript and Mustache', async () => {
    const dir = await project(SCRIPT);
    const result = await (await runtime()).test(join(dir, 'index.test.tess'));
    expect(result.diagnostics.map(String)).toEqual([]);
    expect(
      result.files.flatMap(({ tests }) =>
        tests.map(({ id, failures }) => [id, failures.map(({ message }) => message)]),
      ),
    ).toEqual([['greets', []]]);
  });

  it.each([
    ['{{ util.lodash.capitalize(params.name) }}', '{{ util.uuid() }}', 'DSL_NOT_ALLOWED: This expression can give'],
    ['(pour){{ util.lodash.kebabCase', '(pour){{ util.uuid() + util.lodash.kebabCase', 'DSL_NOT_ALLOWED'],
    [
      '{{ util.lodash.capitalize(params.name) }}',
      '{{ util.lodash.titlecase(params.name) }}',
      "DSL_INVALID_EXPRESSION: Invalid expression: util.lodash has no 'titlecase'",
    ],
    [
      '{{#util.shout}}hello {{params.name}}{{/util.shout}}',
      '{{#util.whisper}}hello {{params.name}}{{/util.whisper}}',
      "DSL_INVALID_EXPRESSION: Invalid expression: util has no 'whisper'. It has: shout",
    ],
    [
      '{{ util.uuid() }}',
      '{{ util.uid() }}',
      "DSL_INVALID_EXPRESSION: Invalid expression: util has no 'uid'. It has: lodash, uuid",
    ],
  ])('are checked: %s as %s is %s', async (from, to, expected) => {
    const dir = await project(SCRIPT.replace(from, to));
    const { diagnostics } = await (await runtime()).validate(join(dir, 'index.tess'));
    expect(diagnostics.map(String).join('\n')).toContain(expected);
  });
});
