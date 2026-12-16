import { ValueError } from './Errors';
import type { Grpc } from './Libraries';
import { grpc } from './Libraries';

/**
 * A call's metadata as a script reads it: by lower-case name, a text. A name
 * given more than once has one text, its values joined with `, `, as HTTP/2
 * gives them to a server or a client. A binary value, whose name ends in
 * `-bin`, is its Base64, and a list of them for a name given more than once.
 */
export type MetadataValues = Readonly<Record<string, string | readonly string[]>>;

/** Metadata to send, checked: each name, lower case, with a text, or bytes for a name that ends in `-bin`. */
export type MetadataEntries = readonly (readonly [string, string | Buffer])[];

// gRPC's own headers, and HTTP/2's, which a script neither reads nor sends.
const RESERVED = new Set(['content-type', 'te', 'user-agent', 'host', 'connection', 'transfer-encoding', 'date']);

function isReserved(name: string): boolean {
  return RESERVED.has(name) || name.startsWith('grpc-') || name.startsWith(':');
}

/**
 * Reads metadata that grpc-js gives, leaving out gRPC's own headers. The
 * values of a text name are joined with `, ` (`; ` for `cookie`), as a call's are when they
 * arrive, since Node's HTTP/2 joins them, so that metadata that didn't come
 * through a call, such as an injected call's, reads as a call's would.
 */
export function readMetadata(metadata: Grpc.Metadata | undefined): MetadataValues {
  const values: Record<string, string | string[]> = {};
  for (const [name, list] of Object.entries(metadata?.toJSON() ?? {})) {
    if (isReserved(name) || list.length === 0) {
      continue;
    }
    const texts = list.map((value) => (typeof value === 'string' ? value : Buffer.from(value).toString('base64')));
    // grpc-js splits a binary name's values, which joined would not be Base64.
    values[name] = name.endsWith('-bin') && texts.length > 1 ? texts : texts.join(name === 'cookie' ? '; ' : ', ');
  }
  return values;
}

/**
 * Checks metadata a script gives, by name: a text, a number or a boolean, or
 * a list of them, of printable ASCII; for a name that ends in `-bin`, the
 * Base64 of the bytes. A value that is null or undefined leaves its name out.
 *
 * @param path Where it is, for the problems, such as `metadata`.
 * @throws ValueError with every problem, each naming where it is.
 */
export function writeMetadata(value: unknown, path: string): MetadataEntries {
  if (value === undefined || value === null) {
    return [];
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ValueError([`${path} must be an object of names and values`]);
  }
  const problems: string[] = [];
  const entries: [string, string | Buffer][] = [];
  for (const [given, item] of Object.entries(value)) {
    const name = given.toLowerCase();
    const where = `${path}.${given}`;
    if (!/^[0-9a-z_.-]+$/.test(name)) {
      problems.push(`${where}: a name of metadata is letters, digits, -, _ and .`);
      continue;
    }
    if (isReserved(name)) {
      problems.push(`${where}: ${name} is gRPC's own, which it sets itself`);
      continue;
    }
    if (item === undefined || item === null) {
      continue;
    }
    for (const [index, one] of (Array.isArray(item) ? item : [item]).entries()) {
      const at = Array.isArray(item) ? `${where}[${String(index)}]` : where;
      if (name.endsWith('-bin')) {
        if (typeof one !== 'string' || !/^[A-Za-z0-9+/_-]*={0,2}$/.test(one)) {
          problems.push(`${at} must be bytes in Base64, as its name ends in -bin`);
          continue;
        }
        entries.push([name, Buffer.from(one, 'base64')]);
        continue;
      }
      if (typeof one !== 'string' && typeof one !== 'number' && typeof one !== 'boolean') {
        problems.push(`${at} must be a text`);
        continue;
      }
      const text = String(one);
      if (!/^[\x20-\x7e]*$/.test(text)) {
        problems.push(`${at} must be printable ASCII; send other bytes under a name that ends in -bin`);
        continue;
      }
      entries.push([name, text]);
    }
  }
  if (problems.length > 0) {
    throw new ValueError(problems);
  }
  return entries;
}

/** Metadata in `later` replaces that of the same names in `earlier`. */
export function mergeMetadata(earlier: MetadataEntries, later: MetadataEntries): MetadataEntries {
  const replaced = new Set(later.map(([name]) => name));
  return [...earlier.filter(([name]) => !replaced.has(name)), ...later];
}

/** Checked metadata as a script reads it, as `readMetadata` gives it. */
export function metadataValues(entries: MetadataEntries): MetadataValues {
  return readMetadata(toGrpcMetadata(entries));
}

/** @internal grpc-js's form of checked metadata. */
export function toGrpcMetadata(entries: MetadataEntries | undefined): Grpc.Metadata {
  const metadata = new grpc.Metadata();
  for (const [name, value] of entries ?? []) {
    metadata.add(name, value);
  }
  return metadata;
}
