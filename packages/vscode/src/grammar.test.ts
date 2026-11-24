import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type * as Oniguruma from 'vscode-oniguruma';
import type * as TextMate from 'vscode-textmate';

// Both packages are CommonJS bundles whose named exports Node cannot detect, so they are required.
const require = createRequire(import.meta.url);
const textmate = require('vscode-textmate') as typeof TextMate;
const oniguruma = require('vscode-oniguruma') as typeof Oniguruma;

const grammarPath = new URL('../syntaxes/tessere.tmLanguage.json', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  contributes: {
    languages: { id: string; extensions: string[]; configuration: string }[];
    grammars: { language: string; scopeName: string; path: string; embeddedLanguages: Record<string, string> }[];
  };
};

// The grammars that expressions embed are VS Code's own. Stand-ins without rules take their place, so
// that the content of an expression shows only the scope the Tessere grammar gives it.
const standIns = new Set(['source.js', 'source.coffee']);

const wasm = readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'));
const registry = new textmate.Registry({
  onigLib: oniguruma.loadWASM({ data: wasm }).then(() => ({
    createOnigScanner: (patterns: string[]) => new oniguruma.OnigScanner(patterns),
    createOnigString: (text: string) => new oniguruma.OnigString(text),
  })),
  loadGrammar: (scopeName) => {
    if (scopeName === 'source.tessere') {
      return Promise.resolve(textmate.parseRawGrammar(readFileSync(grammarPath, 'utf8'), grammarPath.pathname));
    }
    if (standIns.has(scopeName)) {
      return Promise.resolve(
        textmate.parseRawGrammar(JSON.stringify({ scopeName, patterns: [] }), `${scopeName}.json`),
      );
    }
    return Promise.resolve(null);
  },
});

type Token = { line: number; text: string; scopes: string[] };

// Tokenizes a script, leaving out whitespace and the root scope that every token has.
async function highlight(source: string): Promise<Token[]> {
  const grammar = await registry.loadGrammar('source.tessere');
  if (!grammar) {
    throw new Error('The grammar did not load');
  }
  const tokens: Token[] = [];
  let state = textmate.INITIAL;
  source.split('\n').forEach((text, line) => {
    const result = grammar.tokenizeLine(text, state);
    for (const token of result.tokens) {
      const part = text.slice(token.startIndex, token.endIndex);
      if (part.trim()) {
        tokens.push({ line, text: part.trim(), scopes: token.scopes.slice(1) });
      }
    }
    state = result.ruleStack;
  });
  return tokens;
}

// The scopes of the nth token with the given text, on the given line if there is one.
function scopesOf(tokens: Token[], text: string, { line, nth = 0 }: { line?: number; nth?: number } = {}): string[] {
  const found = tokens.filter((token) => token.text === text && (line === undefined || token.line === line))[nth];
  if (!found) {
    throw new Error(`No token '${text}' in ${JSON.stringify(tokens.map((token) => token.text))}`);
  }
  return found.scopes;
}

describe('Tessere grammar', () => {
  it('highlights blocks, with their type and id or reference', async () => {
    const tokens = await highlight(['Project', '  HttpListener(api)', '  Workflow( @check ) // a call'].join('\n'));
    expect(scopesOf(tokens, 'Project')).toEqual(['entity.name.type.tessere']);
    expect(scopesOf(tokens, 'HttpListener')).toEqual(['entity.name.type.tessere']);
    expect(scopesOf(tokens, 'api')).toEqual(['entity.name.function.tessere']);
    expect(scopesOf(tokens, '@')).toContain('variable.other.constant.reference.tessere');
    expect(scopesOf(tokens, 'check')).toEqual(['variable.other.constant.reference.tessere']);
    expect(scopesOf(tokens, 'a call')).toEqual(['comment.line.double-slash.tessere']);
  });

  it('highlights attributes and their values', async () => {
    const tokens = await highlight(
      [
        'Project',
        '  title = "Shop"',
        '  port=8080',
        '  enabled = true',
        '  limit = null',
        '  connector = @orders-db',
        '  events = ["created", 2, false]',
      ].join('\n'),
    );
    for (const name of ['title', 'port', 'enabled', 'limit', 'connector', 'events']) {
      expect(scopesOf(tokens, name)).toEqual(['variable.other.property.tessere']);
    }
    expect(scopesOf(tokens, '=')).toEqual(['keyword.operator.assignment.tessere']);
    expect(scopesOf(tokens, 'Shop')).toEqual(['string.quoted.double.tessere']);
    expect(scopesOf(tokens, '8080')).toEqual(['constant.numeric.tessere']);
    expect(scopesOf(tokens, 'true')).toEqual(['constant.language.boolean.tessere']);
    expect(scopesOf(tokens, 'null')).toEqual(['constant.language.null.tessere']);
    expect(scopesOf(tokens, 'orders-db')).toEqual(['variable.other.constant.reference.tessere']);
    expect(scopesOf(tokens, '[')).toEqual(['meta.list.tessere', 'punctuation.section.brackets.begin.tessere']);
    expect(scopesOf(tokens, 'created')).toEqual(['meta.list.tessere', 'string.quoted.double.tessere']);
    expect(scopesOf(tokens, '2')).toEqual(['meta.list.tessere', 'constant.numeric.tessere']);
    expect(scopesOf(tokens, 'false')).toEqual(['meta.list.tessere', 'constant.language.boolean.tessere']);
  });

  it('highlights the keys of object values and list items, whatever their case', async () => {
    const tokens = await highlight(
      [
        '    headers',
        '      Content-Type = "text/plain"',
        '      x-custom = "1"',
        '    layout',
        '      "@timestamp" = "now"',
        '    authors',
        '      - name = "Ada"',
        '        email = "ada@example.com"',
        '      - "a value"',
      ].join('\n'),
    );
    for (const key of ['headers', 'Content-Type', 'x-custom', 'layout', '"@timestamp"', 'authors', 'name', 'email']) {
      expect(scopesOf(tokens, key)).toEqual(['variable.other.property.tessere']);
    }
    expect(scopesOf(tokens, '-')).toEqual(['punctuation.definition.list.begin.tessere']);
    expect(scopesOf(tokens, '-', { nth: 1 })).toEqual(['punctuation.definition.list.begin.tessere']);
    expect(scopesOf(tokens, 'a value')).toEqual(['string.quoted.double.tessere']);
  });

  it('highlights comments, which may span lines', async () => {
    const tokens = await highlight(
      ['/* A block', '   Project = {{ not code }} */', 'Project // the root', '  // {{ not code }}'].join('\n'),
    );
    expect(scopesOf(tokens, 'Project = {{ not code }}')).toEqual(['comment.block.tessere']);
    expect(scopesOf(tokens, 'Project')).toEqual(['entity.name.type.tessere']);
    expect(scopesOf(tokens, 'the root')).toEqual(['comment.line.double-slash.tessere']);
    expect(scopesOf(tokens, '{{ not code }}')).toEqual(['comment.line.double-slash.tessere']);
  });

  it('highlights import', async () => {
    const tokens = await highlight('  import "workflows/orders.tess"');
    expect(scopesOf(tokens, 'import')).toEqual(['keyword.control.import.tessere']);
    expect(scopesOf(tokens, 'workflows/orders.tess')).toEqual(['string.quoted.double.tessere']);
  });

  it('embeds the language of each expression engine', async () => {
    const tokens = await highlight(
      [
        'a = {{ js1 }}',
        'b = (js){{ js2 }}',
        'c = (pour){{ coffee }}',
        'd = (mus){{ Hello {{name}}{{{raw}}}{{#list}}x{{/list}} }}',
        'e = (other){{ x {{ y }} z }}',
      ].join('\n'),
    );
    expect(scopesOf(tokens, '{{')).toEqual(['meta.expression.tessere', 'punctuation.section.embedded.begin.tessere']);
    expect(scopesOf(tokens, 'js1')).toEqual(['meta.expression.tessere', 'meta.embedded.expression.js']);
    expect(scopesOf(tokens, '}}')).toEqual(['meta.expression.tessere', 'punctuation.section.embedded.end.tessere']);
    expect(scopesOf(tokens, 'js')).toContain('entity.name.function.engine.tessere');
    expect(scopesOf(tokens, 'js2')).toContain('meta.embedded.expression.js');
    expect(scopesOf(tokens, 'pour')).toContain('entity.name.function.engine.tessere');
    expect(scopesOf(tokens, 'coffee')).toContain('meta.embedded.expression.coffee');
    expect(scopesOf(tokens, 'Hello')).toContain('meta.embedded.expression.mustache.tessere');
    expect(scopesOf(tokens, 'name')).toContain('variable.other.mustache.tessere');
    expect(scopesOf(tokens, '{{{')).toContain('punctuation.definition.tag.begin.tessere');
    expect(scopesOf(tokens, 'raw')).toContain('variable.other.mustache.tessere');
    expect(scopesOf(tokens, '#')).toContain('keyword.control.mustache.tessere');
    expect(scopesOf(tokens, 'x', { line: 3 })).toContain('meta.embedded.expression.mustache.tessere');
    // The expression of another engine ends at the }} that matches its {{.
    expect(scopesOf(tokens, 'z')).toContain('meta.embedded.expression.other.tessere');
    expect(scopesOf(tokens, '}}', { line: 4, nth: 1 })).toContain('punctuation.section.embedded.end.tessere');
  });

  it('continues an expression over lines, then returns to the script', async () => {
    const tokens = await highlight(['  resolver = {{', '    Project = 1', '  }}', '  Project = 2'].join('\n'));
    expect(scopesOf(tokens, 'Project = 1')).toEqual(['meta.expression.tessere', 'meta.embedded.expression.js']);
    expect(scopesOf(tokens, '}}')).toContain('punctuation.section.embedded.end.tessere');
    expect(scopesOf(tokens, 'Project', { line: 3 })).toEqual(['variable.other.property.tessere']);
  });

  it('highlights the expressions of a template, which end at its quote at the latest', async () => {
    const tokens = await highlight(['a = "Bearer {{ token }}!"', "b = 'x \\{{ y'", 'c = "{{ open"'].join('\n'));
    expect(scopesOf(tokens, 'Bearer')).toEqual(['string.quoted.double.tessere']);
    expect(scopesOf(tokens, 'token')).toEqual([
      'string.quoted.double.tessere',
      'meta.template.expression.tessere',
      'meta.embedded.expression.js',
    ]);
    expect(scopesOf(tokens, '!')).toEqual(['string.quoted.double.tessere']);
    // \{{ is the text {{, not an expression.
    expect(scopesOf(tokens, '\\{')).toEqual(['string.quoted.single.tessere', 'constant.character.escape.tessere']);
    expect(scopesOf(tokens, '{ y')).toEqual(['string.quoted.single.tessere']);
    expect(scopesOf(tokens, '"', { line: 2, nth: 1 })).toEqual([
      'string.quoted.double.tessere',
      'punctuation.definition.string.end.tessere',
    ]);
  });

  it('highlights escapes, continued strings and unterminated ones', async () => {
    const tokens = await highlight(['a = "tab\\t \\u00e9 \\', '  next line"', "b = 'open"].join('\n'));
    expect(scopesOf(tokens, '\\t')).toEqual(['string.quoted.double.tessere', 'constant.character.escape.tessere']);
    expect(scopesOf(tokens, '\\u00e9')).toEqual(['string.quoted.double.tessere', 'constant.character.escape.tessere']);
    expect(scopesOf(tokens, 'next line')).toEqual(['string.quoted.double.tessere']);
    expect(scopesOf(tokens, 'n')).toEqual(['string.quoted.single.tessere', 'invalid.illegal.newline.tessere']);
  });

  it('highlights placeholders', async () => {
    const tokens = await highlight(
      ['port = %env(PORT, "8080")%', 'key = %secret(API_KEY)%', 'rates = %yaml("rates.yaml")%'].join('\n'),
    );
    expect(scopesOf(tokens, '%')).toEqual([
      'meta.placeholder.tessere',
      'punctuation.definition.placeholder.begin.tessere',
    ]);
    for (const name of ['env', 'secret', 'yaml']) {
      expect(scopesOf(tokens, name)).toEqual(['meta.placeholder.tessere', 'support.function.placeholder.tessere']);
    }
    expect(scopesOf(tokens, 'PORT')).toEqual(['meta.placeholder.tessere', 'variable.other.constant.tessere']);
    expect(scopesOf(tokens, '8080')).toEqual(['meta.placeholder.tessere', 'string.quoted.double.tessere']);
    expect(scopesOf(tokens, 'API_KEY')).toEqual(['meta.placeholder.tessere', 'variable.other.constant.tessere']);
    expect(scopesOf(tokens, 'rates.yaml')).toEqual(['meta.placeholder.tessere', 'string.quoted.double.tessere']);
  });

  it('highlights numbers as the tokenizer reads them', async () => {
    const tokens = await highlight('n = [16_000, -1.5, 0xFF_FF, 0b1010, 0o17, 1e1_0, 30abc]');
    for (const number of ['16_000', '-1.5', '0xFF_FF', '0b1010', '0o17', '1e1_0']) {
      expect(scopesOf(tokens, number)).toContain('constant.numeric.tessere');
    }
    expect(scopesOf(tokens, '30abc')).toEqual(['meta.list.tessere']);
  });

  it('highlights schemas', async () => {
    const tokens = await highlight(
      [
        '  Params',
        '    name?: string = "x"',
        '    tags: [string]',
        '    extra: map(integer)',
        '    home: @address',
        '    when: date-time',
        '    country: "NL" |',
        '      "DE"',
        '    "x-req": email',
        '    list:',
        '      - integer',
        '  Result: boolean',
        '  Schema(address): object',
      ].join('\n'),
    );
    expect(scopesOf(tokens, 'Params')).toEqual(['entity.name.type.tessere']);
    expect(scopesOf(tokens, 'name')).toEqual(['variable.other.property.tessere']);
    expect(scopesOf(tokens, '?')).toEqual(['keyword.operator.optional.tessere']);
    expect(scopesOf(tokens, ':')).toEqual(['punctuation.separator.key-value.tessere']);
    for (const type of ['string', 'integer', 'map', 'boolean', 'object']) {
      expect(scopesOf(tokens, type)).toEqual(['support.type.primitive.tessere']);
    }
    expect(scopesOf(tokens, 'x')).toEqual(['string.quoted.double.tessere']);
    expect(scopesOf(tokens, '[')).toEqual(['punctuation.definition.array.tessere']);
    expect(scopesOf(tokens, 'address')).toEqual(['variable.other.constant.reference.tessere']);
    expect(scopesOf(tokens, 'date-time')).toEqual(['support.type.tessere']);
    expect(scopesOf(tokens, 'email')).toEqual(['support.type.tessere']);
    expect(scopesOf(tokens, '|')).toEqual(['keyword.operator.union.tessere']);
    expect(scopesOf(tokens, 'DE')).toEqual(['string.quoted.double.tessere']);
    expect(scopesOf(tokens, '"x-req"')).toEqual(['variable.other.property.tessere']);
    expect(scopesOf(tokens, 'integer', { line: 10 })).toEqual(['support.type.primitive.tessere']);
    expect(scopesOf(tokens, 'Result')).toEqual(['entity.name.type.tessere']);
    expect(scopesOf(tokens, 'address', { line: 12 })).toEqual(['entity.name.function.tessere']);
  });

  it('agrees with the contributions of package.json', () => {
    const grammarText = readFileSync(grammarPath, 'utf8');
    const grammar = JSON.parse(grammarText) as { scopeName: string; fileTypes: string[] };
    const [language] = manifest.contributes.languages;
    const [contribution] = manifest.contributes.grammars;
    expect(language).toMatchObject({ id: 'tessere', extensions: ['.tess'] });
    expect(grammar.fileTypes.map((type) => `.${type}`)).toEqual(language?.extensions);
    expect(contribution).toMatchObject({ language: 'tessere', scopeName: grammar.scopeName });
    expect(new URL(`../${contribution?.path ?? ''}`, import.meta.url).href).toBe(grammarPath.href);
    for (const scope of Object.keys(contribution?.embeddedLanguages ?? {})) {
      expect(grammarText).toContain(`"contentName": "${scope}"`);
    }
  });
});
