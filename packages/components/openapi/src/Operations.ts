import { isRecord, toPointer, valueAt } from './Pointer';

/** Where a parameter is. */
export type ParameterLocation = 'path' | 'query' | 'header' | 'cookie';

/** A parameter of an operation. */
export type Parameter = {
  readonly name: string;
  readonly in: ParameterLocation;
  readonly required: boolean;
  readonly style: string;
  readonly explode: boolean;
  /** Where its schema is in the document, as a JSON Pointer. Undefined for one without a schema. */
  readonly schema?: string | undefined;
  /** The media type of a parameter given with `content` rather than `schema`. */
  readonly mediaType?: string | undefined;
};

/**
 * How a property of a form body is written, as the `encoding` of its media
 * type gives it. Each is undefined where the document doesn't give it.
 */
export type Encoding = {
  /** The media type, or types, as the document writes it. */
  readonly contentType?: string | undefined;
  readonly style?: string | undefined;
  readonly explode?: boolean | undefined;
};

/** A media type of a body: its type or range, in lower case, and where its schema is. */
export type MediaType = {
  readonly type: string;
  readonly schema?: string | undefined;
  /** How its properties are written, by name. Undefined for a media type without `encoding`. */
  readonly encoding?: Readonly<Record<string, Encoding>> | undefined;
};

/** A header of a documented response. */
export type ResponseHeader = {
  readonly name: string;
  readonly required: boolean;
  readonly schema?: string | undefined;
  readonly mediaType?: string | undefined;
};

/** A documented response: its key, such as `201`, `4XX` or `default`, its headers, and its content. */
export type DocumentedResponse = {
  readonly key: string;
  readonly headers: readonly ResponseHeader[];
  /** Undefined for a response without a body. */
  readonly content?: readonly MediaType[] | undefined;
};

/** An operation of the document. */
export type Operation = {
  /** Its operationId. Undefined for one without. */
  readonly id?: string | undefined;
  /** In upper case, such as `POST`. */
  readonly method: string;
  /** As the document writes it, such as `/orders/{orderId}`. */
  readonly path: string;
  readonly parameters: readonly Parameter[];
  readonly body?: { readonly required: boolean; readonly content: readonly MediaType[] } | undefined;
  readonly responses: readonly DocumentedResponse[];
};

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

// The headers that OpenAPI says a parameter can't describe: they are part of
// the request's media type, its accepted types and its authorization.
const IGNORED_HEADERS = new Set(['accept', 'content-type', 'authorization']);

// A value of the document, with the `$ref`s that lead to it followed, and
// where it is in the document. The document has been checked, so a `$ref`
// that leads nowhere gives an empty object.
function resolved(data: unknown, value: unknown, pointer: string): { value: Record<string, unknown>; pointer: string } {
  let current = value;
  let at = pointer;
  for (let hops = 0; hops < 32 && isRecord(current) && typeof current.$ref === 'string'; hops += 1) {
    at = current.$ref.slice(1);
    current = valueAt(data, at);
  }
  return { value: isRecord(current) ? current : {}, pointer: at };
}

// A media type's type, without its parameters, in lower case.
function mediaKey(type: string): string {
  return (type.split(';', 1)[0] ?? '').trim().toLowerCase();
}

// The `encoding` of a media type, by property.
function encodingOf(value: Record<string, unknown>): Record<string, Encoding> {
  return Object.fromEntries(
    Object.entries(value).flatMap(([name, entry]): [string, Encoding][] =>
      isRecord(entry)
        ? [
            [
              name,
              {
                ...(typeof entry.contentType === 'string' ? { contentType: entry.contentType } : {}),
                ...(typeof entry.style === 'string' ? { style: entry.style } : {}),
                ...(typeof entry.explode === 'boolean' ? { explode: entry.explode } : {}),
              },
            ],
          ]
        : [],
    ),
  );
}

function contentOf(data: unknown, value: Record<string, unknown>, pointer: string): MediaType[] | undefined {
  if (!isRecord(value.content)) {
    return undefined;
  }
  return Object.entries(value.content).map(([type, entry]) => ({
    type: mediaKey(type),
    ...(isRecord(entry) && entry.schema !== undefined
      ? { schema: `${pointer}${toPointer(['content', type, 'schema'])}` }
      : {}),
    ...(isRecord(entry) && isRecord(entry.encoding) ? { encoding: encodingOf(entry.encoding) } : {}),
  }));
}

// What describes a parameter's or a header's value: a schema, or a media
// type with its schema.
function valueOf(
  data: unknown,
  value: Record<string, unknown>,
  pointer: string,
): Pick<Parameter, 'schema' | 'mediaType'> {
  if (value.schema !== undefined) {
    return { schema: `${pointer}/schema` };
  }
  const [media] = contentOf(data, value, pointer) ?? [];
  return media === undefined ? {} : { mediaType: media.type, schema: media.schema };
}

function parameterOf(data: unknown, entry: unknown, pointer: string): Parameter | undefined {
  const { value, pointer: at } = resolved(data, entry, pointer);
  const { name } = value;
  const location = value.in;
  if (typeof name !== 'string' || !['path', 'query', 'header', 'cookie'].includes(location as string)) {
    return undefined;
  }
  if (location === 'header' && IGNORED_HEADERS.has(name.toLowerCase())) {
    return undefined;
  }
  const where = location as ParameterLocation;
  const style =
    typeof value.style === 'string' ? value.style : where === 'query' || where === 'cookie' ? 'form' : 'simple';
  return {
    name,
    in: where,
    required: value.required === true || where === 'path',
    style,
    explode: typeof value.explode === 'boolean' ? value.explode : style === 'form',
    ...valueOf(data, value, at),
  };
}

function responsesOf(data: unknown, value: unknown, pointer: string): DocumentedResponse[] {
  if (!isRecord(value)) {
    return [];
  }
  return Object.entries(value).map(([key, entry]) => {
    const { value: response, pointer: at } = resolved(data, entry, `${pointer}${toPointer([key])}`);
    const headers = isRecord(response.headers)
      ? Object.entries(response.headers).flatMap(([name, header]): ResponseHeader[] => {
          if (name.toLowerCase() === 'content-type') {
            return [];
          }
          const { value: described, pointer: headerAt } = resolved(
            data,
            header,
            `${at}${toPointer(['headers', name])}`,
          );
          return [{ name, required: described.required === true, ...valueOf(data, described, headerAt) }];
        })
      : [];
    return { key: key.toUpperCase(), headers, content: contentOf(data, response, at) };
  });
}

/** The operations of a document's data, in the order it writes them. */
export function operationsOf(data: Readonly<Record<string, unknown>>): Operation[] {
  const paths = isRecord(data.paths) ? data.paths : {};
  return Object.entries(paths).flatMap(([path, entry]) => {
    const { value: item, pointer: itemAt } = resolved(data, entry, toPointer(['paths', path]));
    const shared = Array.isArray(item.parameters) ? item.parameters : [];
    return METHODS.flatMap((method): Operation[] => {
      const operation = item[method];
      if (!isRecord(operation)) {
        return [];
      }
      const at = `${itemAt}/${method}`;
      // The operation's parameters replace those of its path that have the
      // same name and place.
      const parameters = new Map<string, Parameter>();
      shared.forEach((parameter, index) => {
        const read = parameterOf(data, parameter, `${itemAt}/parameters/${index}`);
        if (read !== undefined) {
          parameters.set(`${read.in}:${read.name}`, read);
        }
      });
      (Array.isArray(operation.parameters) ? operation.parameters : []).forEach((parameter, index) => {
        const read = parameterOf(data, parameter, `${at}/parameters/${index}`);
        if (read !== undefined) {
          parameters.set(`${read.in}:${read.name}`, read);
        }
      });
      const body =
        operation.requestBody === undefined ? undefined : resolved(data, operation.requestBody, `${at}/requestBody`);
      return [
        {
          ...(typeof operation.operationId === 'string' ? { id: operation.operationId } : {}),
          method: method.toUpperCase(),
          path,
          parameters: [...parameters.values()],
          ...(body === undefined
            ? {}
            : {
                body: {
                  required: body.value.required === true,
                  content: contentOf(data, body.value, body.pointer) ?? [],
                },
              }),
          responses: responsesOf(data, operation.responses, `${at}/responses`),
        },
      ];
    });
  });
}

/**
 * The operationIds that more than one operation has, in the order the
 * document first writes them, each with the operations that have it.
 */
export function duplicateIds(operations: readonly Operation[]): { id: string; operations: Operation[] }[] {
  const byId = new Map<string, Operation[]>();
  for (const operation of operations) {
    if (operation.id !== undefined) {
      byId.set(operation.id, [...(byId.get(operation.id) ?? []), operation]);
    }
  }
  return [...byId].flatMap(([id, having]) => (having.length > 1 ? [{ id, operations: having }] : []));
}

/** How an operation is named in messages: by its operationId, or else by its method and path. */
export function nameOf(operation: Operation): string {
  return operation.id === undefined ? `${operation.method} ${operation.path}` : `'${operation.id}'`;
}
