import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Runtime } from '@tessere/runtime';
import { row, shout } from './Helpers';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// The helpers that the distribution mounts on its expression engines
// (CORE-051), on the distribution of the end-to-end tests (NFR-019): the whole
// of lodash, Node.js's randomUUID and a row of its own on the JavaScript
// engine, which CoffeeScript runs on, and one of its own on Mustache. The project is written to a
// directory of its own (NFR-018).

// Keeps the system log out of the test output.
const env = { LOG_LEVEL: 'fatal' };

const SCRIPT = `Service
  name = "Helpers"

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

  it("of the distribution's own include a row of a database's, with its timestamp as a Date", () => {
    expect(row()).toEqual({ id: 7, created_at: new Date('2026-12-19T09:30:00.000Z') });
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
      "DSL_INVALID_EXPRESSION: Invalid expression: util has no 'whisper'. It has: shout, std",
    ],
    [
      '{{ util.uuid() }}',
      '{{ util.uid() }}',
      "DSL_INVALID_EXPRESSION: Invalid expression: util has no 'uid'. It has: lodash, row, std, uuid",
    ],
  ])('are checked: %s as %s is %s', async (from, to, expected) => {
    const dir = await project(SCRIPT.replace(from, to));
    const { diagnostics } = await (await runtime()).validate(join(dir, 'index.tess'));
    expect(diagnostics.map(String).join('\n')).toContain(expected);
  });
});

// Tessere's own helpers, util.std, which the runtime gives every engine
// (CORE-053), in a resolver, in a template string and in a Config
// expression.
const STD_SCRIPT = `Service
  name = "Links"

  Config
    home = {{ "https://example.com/?" + util.std.url.query({ q: "a b", tag: [1, 2] }) }}

  HttpListener(web)
    Config
      port = 8080
    Routes
      Route(link)
        method = "POST"
        path = "/link"
        Handlers
          Handler
            Workflow(@link)
              params
                name = {{ request.body?.name }}
            Responders
              Responder
                body = {{ workflow }}

  Workflow(link)
    Params
      name: string
    Result
      js: string
      pour: string
      back: string
      query: string
      path: string
      basic: string
      digest: string
      signature: string
      keyed: string
      chained: string
      home: string
      resolver = {{ ({ ...state, home: config.home }) }}
    Steps
      DataStep(js)
        resolver = {{ util.std.url.encode(params.name) }}
      DataStep(pour)
        resolver = (pour){{ util.std.url.encode params.name }}
      DataStep(back)
        resolver = {{ util.std.url.decode(state.js) }}
      DataStep(query)
        resolver = {{ util.std.url.query({ a: "x y", b: undefined, c: [1, 2] }) }}
      DataStep(path)
        resolver = "/people/{{ util.std.url.encode(params.name) }}"
      DataStep(basic)
        resolver = {{ util.std.base64.decode(util.std.base64.encode(params.name)) }}
      DataStep(digest)
        resolver = {{ util.std.hash.sha256(params.name) }}
      DataStep(signature)
        resolver = (pour){{ util.std.hmac.sha256 "key", params.name, "base64url" }}
      DataStep(keyed)
        resolver = (pour){{ util.std.hmac.sha256 "a2V5", params.name, key: "base64", encoding: "base64url" }}
      DataStep(chained)
        resolver = {{ util.std.hmac.sha256(util.std.hmac.sha256("key", params.name), params.name, { key: "hex" }) }}

  Workflow(decode)
    Params
      text: string
    Result
      decoded: string
      resolver = {{ state }}
    Steps
      DataStep(decoded)
        resolver = {{ util.std.url.decode(params.text) }}

  Workflow(digest)
    Params
      encoding: string
    Result
      digest: string
      resolver = {{ state }}
    Steps
      DataStep(digest)
        resolver = {{ util.std.hash.md5("abc", params.encoding) }}

  Workflow(sign)
    Params
      key: string
    Result
      signature: string
      resolver = {{ state }}
    Steps
      DataStep(signature)
        resolver = {{ util.std.hmac.sha256(params.key, "text", { key: "base64" }) }}

  Workflow(dates)
    Params
      sent: string
      terms: map(integer)
    Result
      due: string
      pour: string
      local: string
      created: string
      age: integer
      resolver = {{ state }}
    Steps
      // The params are frozen, as every value an expression reads is.
      DataStep(due)
        resolver = {{ util.std.date.add(params.sent, params.terms) }}
      DataStep(pour)
        resolver = (pour){{ util.std.date.add "2026-03-28T12:00:00[Europe/Amsterdam]", days: 1 }}
      DataStep(local)
        resolver = {{ util.std.date.format(params.sent + "T09:30:00Z", "YYYY-MM-DD HH:mm", "Europe/Amsterdam") }}
      // A Date, as a database's driver gives one, becomes ISO text.
      DataStep(created)
        resolver = {{ util.std.date.parse(util.row().created_at) }}
      DataStep(age)
        resolver = (pour){{ util.std.date.diff state.created, util.std.date.toZone(state.due, "UTC"), "days" }}

  Workflow(date)
    Params
      text: string
    Result
      date: string
      resolver = {{ state }}
    Steps
      DataStep(date)
        resolver = {{ util.std.date.parse(params.text) }}
`;

const STD_TESTS = `TestSuite
  Test(links)
    Workflow(@link)
      params
        name = "a b&c/é"
    Expect
      result
        js = "a%20b%26c%2F%C3%A9"
        pour = "a%20b%26c%2F%C3%A9"
        back = "a b&c/é"
        query = "a=x%20y&c=1&c=2"
        path = "/people/a%20b%26c%2F%C3%A9"
        basic = "a b&c/é"
        digest = "5655751e0d6fa01e9ec592a4fc15fe8151e791c3ea86ed2ecc9c13991a06609a"
        signature = "kkLFX2qs7VVYcmIdyi220X8cK3ZmLyxrQas6LfZQ5Kg"
        keyed = "kkLFX2qs7VVYcmIdyi220X8cK3ZmLyxrQas6LfZQ5Kg"
        chained = "8a9fa13f1e3a9a51128c887e80c49533b712437b5f3786ac3693964c82767213"
        home = "https://example.com/?q=a%20b&tag=1&tag=2"
  Test(malformed)
    Workflow(@decode)
      params
        text = "%E0%A4%A"
    Expect
      outcome = "failed"
      that = {{ error.message.includes("util.std.url.decode can't decode the text") }}
  Test(encoding)
    Workflow(@digest)
      params
        encoding = "binary"
    Expect
      outcome = "failed"
      that = {{ error.message.includes('util.std.hash.md5 gives its digest in "hex", "base64" or "base64url"') }}
  Test(key)
    Workflow(@sign)
      params
        key = "a2V-"
    Expect
      outcome = "failed"
      that = {{ error.message.includes("util.std.hmac.sha256's key isn't Base64") && !error.message.includes("a2V-") }}
  Test(dates)
    Workflow(@dates)
      params
        sent = "2026-12-19"
        terms
          days = 30
    Expect
      result
        due = "2027-01-18"
        pour = "2026-03-29T12:00:00+02:00[Europe/Amsterdam]"
        local = "2026-12-19 10:30"
        created = "2026-12-19T09:30:00Z"
        age = 29
  Test(not-a-date)
    Workflow(@date)
      params
        text = "2026-02-30"
    Expect
      outcome = "failed"
      that = {{ error.message.includes("util.std.date.parse can't read the text as a date") && !error.message.includes("2026-02-30") }}
`;

describe("Tessere's own helpers on util.std (CORE-053)", () => {
  it('are called by JavaScript and CoffeeScript, and fail a step with malformed text, an unknown encoding, a malformed key or a day the calendar has not', async () => {
    const dir = await project(STD_SCRIPT, STD_TESTS);
    const result = await (await runtime()).test(join(dir, 'index.test.tess'));
    expect(result.diagnostics.map(String)).toEqual([]);
    expect(
      result.files.flatMap(({ tests }) =>
        tests.map(({ id, failures }) => [id, failures.map(({ message }) => message)]),
      ),
    ).toEqual([
      ['links', []],
      ['malformed', []],
      ['encoding', []],
      ['key', []],
      ['dates', []],
      ['not-a-date', []],
    ]);
  });

  it.each([
    [
      '{{ util.std.url.encode(params.name) }}',
      '{{ util.std.url.escape(params.name) }}',
      "DSL_INVALID_EXPRESSION: Invalid expression: util.std.url has no 'escape'. It has: decode, encode, query",
    ],
    [
      '(pour){{ util.std.url.encode params.name }}',
      '(pour){{ util.std.uri.encode params.name }}',
      "DSL_INVALID_EXPRESSION: Invalid expression: util.std has no 'uri'. It has: base64, date, hash, hmac, url",
    ],
    [
      '(pour){{ util.std.url.encode params.name }}',
      '(mus){{ {{util.std.base64.encode}}{{util.std.base64.encrypt}} }}',
      "DSL_INVALID_EXPRESSION: Invalid expression: util.std.base64 has no 'encrypt'. It has: decode, encode",
    ],
    [
      '{{ util.std.hash.sha256(params.name) }}',
      '{{ util.std.hash.sha384(params.name) }}',
      "DSL_INVALID_EXPRESSION: Invalid expression: util.std.hash has no 'sha384'. It has: md5, sha1, sha256, sha512",
    ],
    [
      '{{ util.std.date.parse(util.row().created_at) }}',
      '{{ util.std.date.now() }}',
      "DSL_INVALID_EXPRESSION: Invalid expression: util.std.date has no 'now'. It has: add, between, compare, diff,",
    ],
  ])('are checked: %s as %s is %s', async (from, to, expected) => {
    const dir = await project(STD_SCRIPT.replace(from, to), STD_TESTS);
    const { diagnostics } = await (await runtime()).validate(join(dir, 'index.tess'));
    expect(diagnostics.map(String).join('\n')).toContain(expected);
  });
});
