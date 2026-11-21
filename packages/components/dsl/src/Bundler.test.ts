import { describe, expect, it } from '@jest/globals';
import type { ExpressionEngines } from '@tessere/core';
import { Bundler } from './Bundler';
import { decodeDataUrl } from './DataUrl';

const engines: ExpressionEngines = {
  default: 'js',
  engines: {
    js: {
      scan: 'code',
      check: () => ({ errors: [], warnings: [], reads: [], readsComplete: true, deterministic: true }),
      compile: () => {
        throw new Error('not used');
      },
    },
    mus: {
      scan: 'text',
      check: () => ({ errors: [], warnings: [], reads: [], readsComplete: true, deterministic: true }),
      compile: () => {
        throw new Error('not used');
      },
    },
  },
};

function reader(files: Record<string, string>) {
  return (path: string): Promise<string> => {
    const source = files[path];
    return source === undefined ? Promise.reject(new Error(`No such file: ${path}`)) : Promise.resolve(source);
  };
}

async function bundle(files: Record<string, string>, path = 'app/src/main.tess', root = 'app') {
  return new Bundler(reader(files), engines).bundle(path, root);
}

// The bundle without its first line, which says what it was bundled from.
async function body(files: Record<string, string>, path?: string, root?: string): Promise<string> {
  const { source } = await bundle(files, path, root);
  return source.slice(source.indexOf('\n') + 1);
}

describe('Bundler', () => {
  it('says what it was bundled from, and lists the files it read', async () => {
    const result = await bundle({
      'app/src/main.tess': 'Project {\n  Items [\n    import "item.tess"\n  ]\n}\n',
      'app/src/item.tess': 'Item(a) {}\n',
    });
    expect(result.source.split('\n')[0]).toBe(
      '// Bundled by tessere bundle from src/main.tess. Edit the sources instead.',
    );
    expect(result.sources).toEqual([
      expect.stringMatching(/app\/src\/main\.tess$/),
      expect.stringMatching(/app\/src\/item\.tess$/),
    ]);
  });

  it('splices each import in, indented to its place, with its comments, recursively', async () => {
    const files = {
      'app/src/main.tess': [
        '// The project.',
        'Project {',
        '  Items [',
        '    // Comes first.',
        '    import "items/a.tess"',
        '    import "items/b.tess"',
        '  ]',
        '}',
        '',
      ].join('\n'),
      'app/src/items/a.tess': '\n// Item a.\nItem(a) {\n  Parts [\n    import "../parts/p.tess"\n  ]\n}\n\n',
      'app/src/items/b.tess': 'Item(b) {}',
      'app/src/parts/p.tess': 'Part(p) {\n  size = 2\n}\n',
    };
    expect(await body(files)).toBe(
      [
        '// The project.',
        'Project {',
        '  Items [',
        '    // Comes first.',
        '    // src/items/a.tess',
        '    // Item a.',
        '    Item(a) {',
        '      Parts [',
        '        // src/parts/p.tess',
        '        Part(p) {',
        '          size = 2',
        '        }',
        '      ]',
        '    }',
        '    // src/items/b.tess',
        '    Item(b) {}',
        '  ]',
        '}',
        '',
      ].join('\n'),
    );
  });

  it('gives each import of a file its own copy', async () => {
    const text = await body({
      'app/src/main.tess': 'Project {\n  Items [\n    import "a.tess"\n    import "a.tess"\n  ]\n}',
      'app/src/a.tess': 'Item {}',
    });
    expect(text.match(/Item \{\}/g)).toHaveLength(2);
    expect(text.endsWith('}\n')).toBe(true);
  });

  it('ignores an import in a comment', async () => {
    const text = await body({
      'app/src/main.tess': 'Project {\n  Items [\n    // import "missing.tess"\n  ]\n}\n',
    });
    expect(text).toContain('// import "missing.tess"');
  });

  it('embeds each file as a data URL, read relative to the file that names it', async () => {
    const files = {
      'app/src/main.tess':
        'Project {\n  shop = %yaml("../data/shop.yaml")%\n  Items [\n    import "deep/er/item.tess"\n  ]\n}\n',
      'app/src/deep/er/item.tess': 'Item {\n  prompt = %file( \'prompts/a.md\' )%\n  rates = %json("r.json")%\n}\n',
      'app/data/shop.yaml': 'name: Thé {{ shop }}\n',
      'app/src/deep/er/prompts/a.md': '# Prompt\n\nHello, {{ name }}.\n',
      'app/src/deep/er/r.json': '{"a": 1}',
    };
    const text = await body(files);
    const urls = [...text.matchAll(/%(file|json|yaml)\("([^"]*)"\)%/g)].map(([, kind, url]) => [
      kind,
      decodeDataUrl(url ?? ''),
    ]);
    expect(urls).toEqual([
      ['yaml', files['app/data/shop.yaml']],
      ['file', files['app/src/deep/er/prompts/a.md']],
      ['json', files['app/src/deep/er/r.json']],
    ]);
    expect(text).toContain('%yaml("data:application/yaml;base64,');
    expect(text).toContain('%file("data:text/markdown;base64,');
    expect(text).toContain('%json("data:application/json;base64,');
  });

  it('leaves a data URL as it is', async () => {
    const text = await body({ 'app/src/main.tess': 'Project {\n  page = %file("data:,hi")%\n}\n' });
    expect(text).toContain('page = %file("data:,hi")%');
  });

  it('indents a JavaScript expression, but not one whose whitespace may be its value', async () => {
    const files = {
      'app/src/main.tess': 'Project {\n  Items [\n    import "a.tess"\n  ]\n}\n',
      'app/src/a.tess': [
        'Item {',
        '  code = {{',
        '    return 1',
        '  }}',
        '  text = {{',
        '    return `a',
        '  b`',
        '  }}',
        '  page = (mus){{',
        '  Hello',
        '  }}',
        '}',
      ].join('\n'),
    };
    expect(await body(files)).toBe(
      [
        'Project {',
        '  Items [',
        '    // src/a.tess',
        '    Item {',
        '      code = {{',
        '        return 1',
        '      }}',
        '      text = {{',
        '    return `a',
        '  b`',
        '  }}',
        '      page = (mus){{',
        '  Hello',
        '  }}',
        '    }',
        '  ]',
        '}',
        '',
      ].join('\n'),
    );
  });

  it('keeps the line endings of each file', async () => {
    const text = await body(
      {
        'main.tess': 'Project {\r\n  Items [\r\n    import "a.tess"\r\n  ]\r\n}\r\n',
        'a.tess': 'Item {\r\n  size = 1\r\n}\r\n',
      },
      'main.tess',
      '.',
    );
    expect(text).toBe(
      'Project {\r\n  Items [\r\n    // a.tess\r\n    Item {\r\n      size = 1\r\n    }\r\n  ]\r\n}\r\n',
    );
  });

  it('rejects imports that lead in a circle', async () => {
    await expect(
      bundle({
        'app/src/main.tess': 'Project {\n  Items [\n    import "a.tess"\n  ]\n}\n',
        'app/src/a.tess': 'Item {\n  Items [\n    import "a.tess"\n  ]\n}\n',
      }),
    ).rejects.toThrow('Circular import of app/src/a.tess');
  });
});
