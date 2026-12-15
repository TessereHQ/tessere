import { describe, expect, it } from '@jest/globals';
import { terminalText } from './Documentation';

describe('a type’s documentation in a terminal', () => {
  it('highlights its bold words, writes its code as it is, and aligns its tables', () => {
    const markdown = [
      '**HttpListener** · listener · `@tessere/listener-http`\n\nReceives HTTP requests.',
      '| Parameters | Description |\n| :--- | :--- |\n| **`id!`** | Its id, as in `HttpListener(id)` |',
      '| Attributes | Description |\n| :--- | :--- |\n| **`description?`** | string |\n| **`port!`** | one of `"a"`, `"b\\|c"` |',
    ].join('\n\n---\n\n&nbsp;\n\n');
    expect(terminalText(markdown)).toBe(
      [
        '<highlight>HttpListener</highlight> · listener · @tessere/listener-http',
        '',
        'Receives HTTP requests.',
        '',
        '<highlight>Parameters  Description</highlight>',
        '  id!         Its id, as in HttpListener(id)',
        '',
        '<highlight>Attributes    Description</highlight>',
        '  description?  string',
        '  port!         one of "a", "b|c"',
      ].join('\n'),
    );
  });

  it('keeps the `**` of its code as text, apart from its bold words', () => {
    const markdown = [
      '**FilesystemListener.Watcher** · type',
      'The paths, such as `inbox/*.json`. `*` stands for any characters in a name, `**` for any number of directories, as in `inbox/**/*.csv`.',
      '| Fields | Description |\n| :--- | :--- |\n| **`paths!`** | as `**/*.json` or `a/**`, by **glob** `x` |',
    ].join('\n\n---\n\n&nbsp;\n\n');
    expect(terminalText(markdown)).toBe(
      [
        '<highlight>FilesystemListener.Watcher</highlight> · type',
        '',
        'The paths, such as inbox/*.json. * stands for any characters in a name, ** for any number of directories, as in inbox/**/*.csv.',
        '',
        '<highlight>Fields  Description</highlight>',
        '  paths!  as **/*.json or a/**, by glob x',
      ].join('\n'),
    );
  });

  it('highlights a bold word next to code that holds `**`', () => {
    expect(terminalText('**Glob** `src/**` and **more**')).toBe(
      '<highlight>Glob</highlight> src/** and <highlight>more</highlight>',
    );
  });

  it('writes a table below its title, and the text between them', () => {
    const markdown = [
      '**PostgresConnector** · connector',
      '**Request: the options of a ConnectorStep**\n\nobject, with exactly one of `query` and `sql`\n\n| Fields | Description |\n| :--- | :--- |\n| **`sql?`** | string |',
      'Other types are named `Query` too.',
    ].join('\n\n---\n\n&nbsp;\n\n');
    expect(terminalText(markdown)).toBe(
      [
        '<highlight>PostgresConnector</highlight> · connector',
        '',
        '<highlight>Request: the options of a ConnectorStep</highlight>',
        '',
        'object, with exactly one of query and sql',
        '',
        '<highlight>Fields  Description</highlight>',
        '  sql?    string',
        '',
        'Other types are named Query too.',
      ].join('\n'),
    );
  });
});
