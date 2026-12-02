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
});
