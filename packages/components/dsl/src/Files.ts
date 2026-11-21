import { isAbsolute, relative, resolve, sep } from 'node:path';
import { parseDocument } from 'yaml';

/**
 * The data a file holds, as `%json(...)%` and `%yaml(...)%` read it
 * (DSL-052): JSON, or one YAML 1.2 document in its core schema, without
 * duplicate keys or the tags of YAML 1.1, such as `!!binary`, so that the
 * value is JSON data either way. The DSL checks each file with it when it
 * validates a script, and the framework reads each with it when the service
 * starts.
 *
 * @throws Error saying, on one line, what is wrong with the text.
 */
export function parseData(source: 'json' | 'yaml', text: string): unknown {
  if (source === 'json') {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  }
  const document = parseDocument(text, { resolveKnownTags: false });
  const [problem] = [...document.errors, ...document.warnings];
  if (problem === undefined) {
    return document.toJS();
  }
  if (problem.code === 'MULTIPLE_DOCS') {
    const at = problem.linePos?.[0];
    const where = at === undefined ? '' : `, the second at line ${at.line}, column ${at.col}`;
    throw new Error(`The file holds more than one document${where}`);
  }
  // The library's message is followed by a picture of the line, after a
  // colon, which does not fit on one line.
  throw new Error((problem.message.split('\n')[0] ?? '').replace(/:$/, ''));
}

// True if `file` is `directory` or inside it, after resolving both.
export function isInside(file: string, directory: string): boolean {
  const path = relative(resolve(directory), resolve(file));
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
}
