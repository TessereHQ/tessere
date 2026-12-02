import { GrpcError } from './Errors';
import type { Protobuf } from './Libraries';
import { protobuf } from './Libraries';
import { MessageType } from './Values';

/** The kind of a method: what it takes and gives, one message or a stream. */
export type MethodKind = 'unary' | 'server-streaming' | 'client-streaming' | 'bidi-streaming';

/** One method of a service, as a `.proto` declares it. */
export type GrpcMethod = {
  /** Its service's name, with its package, such as `shop.v1.Orders`. */
  readonly service: string;
  /** Its own name, such as `PlaceOrder`. */
  readonly name: string;
  /** `<service>/<name>`, such as `shop.v1.Orders/PlaceOrder`, as a route names it. */
  readonly fullName: string;
  /** The path of its calls in HTTP/2: `/` and its full name. */
  readonly path: string;
  readonly kind: MethodKind;
  readonly requestType: MessageType;
  readonly responseType: MessageType;
  /**
   * Whether its `.proto` marks it safe to repeat, with
   * `idempotency_level = IDEMPOTENT` or `NO_SIDE_EFFECTS`.
   */
  readonly idempotent: boolean;
};

/** One service, as a `.proto` declares it, with its methods by name. */
export type GrpcService = {
  /** Its name, with its package, such as `shop.v1.Orders`. */
  readonly name: string;
  readonly methods: ReadonlyMap<string, GrpcMethod>;
};

/**
 * The services and types of a set of `.proto` files, read together. Each
 * type a file uses resolves to one of any of the files, or of Protocol
 * Buffers' own, such as `google.protobuf.Timestamp`.
 */
export class ProtoSchema {
  readonly services: ReadonlyMap<string, GrpcService>;

  /** @internal Made by `loadProtos`. */
  constructor(readonly root: Protobuf.Root) {
    const services = new Map<string, GrpcService>();
    for (const service of servicesOf(root)) {
      const name = service.fullName.replace(/^\./, '');
      const methods = new Map<string, GrpcMethod>();
      for (const method of service.methodsArray) {
        methods.set(method.name, methodOf(name, service, method));
      }
      services.set(name, { name, methods });
    }
    this.services = services;
  }

  /**
   * A method by its full name, `<package>.<Service>/<Method>`.
   *
   * @param what Names who asks, for the error.
   * @throws GrpcError if the files declare no such method, listing those they declare.
   */
  method(fullName: string, what: string): GrpcMethod {
    const slash = fullName.lastIndexOf('/');
    const service = this.services.get(fullName.slice(0, slash).replace(/^\//, ''));
    const method = slash < 0 ? undefined : service?.methods.get(fullName.slice(slash + 1));
    if (method === undefined) {
      throw new GrpcError(
        `${what}: the .proto files declare no method '${fullName}'. They declare ${this.listMethods()}`,
        'GRPC_INVALID_PROTO',
      );
    }
    return method;
  }

  /**
   * A service by its name, with its package.
   *
   * @throws GrpcError if the files declare no such service, listing those they declare.
   */
  service(name: string, what: string): GrpcService {
    const service = this.services.get(name);
    if (service === undefined) {
      const names = [...this.services.keys()];
      throw new GrpcError(
        `${what}: the .proto files declare no service '${name}'. ` +
          (names.length === 0 ? 'They declare none' : `They declare ${names.map((n) => `'${n}'`).join(', ')}`),
        'GRPC_INVALID_PROTO',
      );
    }
    return service;
  }

  private listMethods(): string {
    const names = [...this.services.values()].flatMap((service) =>
      [...service.methods.values()].map((m) => m.fullName),
    );
    return names.length === 0 ? 'none' : names.map((name) => `'${name}'`).join(', ');
  }
}

/**
 * Reads the text of `.proto` files, one or several, into the services and
 * types they declare. Their `import`s of each other are resolved by the
 * names of the types, since the texts have no file names: every text is
 * read, with Protocol Buffers' own files, such as `timestamp.proto`.
 *
 * @param texts The text of each file, as `%file("orders.proto")%` reads it.
 * @param what Names who reads them, for the error, such as `GrpcListener 'orders'`.
 * @throws GrpcError `GRPC_INVALID_PROTO` if a text isn't one, a file can't be
 *   parsed, or a type it uses resolves to none.
 */
export function loadProtos(texts: unknown, what: string): ProtoSchema {
  const list = typeof texts === 'string' ? [texts] : texts;
  if (!Array.isArray(list) || list.length === 0 || !list.every((text) => typeof text === 'string')) {
    throw new GrpcError(
      `${what}: proto must be the text of a .proto file, or a list of them, as %file("service.proto")% reads it`,
      'GRPC_INVALID_PROTO',
    );
  }
  const root = new protobuf.Root();
  // Protocol Buffers' own files, which a .proto imports as
  // google/protobuf/<name>.proto, are always there.
  for (const name of Object.keys(protobuf.common).filter((key) => key.endsWith('.proto'))) {
    addCommon(root, protobuf.common.get(name)?.nested ?? {});
  }
  (list as readonly string[]).forEach((text, index) => {
    try {
      // Field names as the files write them, which the JSON names are made from.
      protobuf.parse(text, root, { keepCase: true, alternateCommentMode: true });
    } catch (error) {
      const which = list.length === 1 ? 'The .proto file' : `The .proto file ${String(index + 1)} of the list`;
      throw new GrpcError(`${what}: ${which} can't be read: ${messageOf(error)}`, 'GRPC_INVALID_PROTO', undefined, {
        cause: error,
      });
    }
  });
  try {
    root.resolveAll();
  } catch (error) {
    throw new GrpcError(
      `${what}: a type of the .proto files resolves to none of their types: ${messageOf(error)}. ` +
        'Give every file it imports in proto, as a list',
      'GRPC_INVALID_PROTO',
      undefined,
      { cause: error },
    );
  }
  return new ProtoSchema(root);
}

// Adds the types of one of Protocol Buffers' own files, but those another
// of them added already: some declare the same types, such as SourceContext.
function addCommon(namespace: Protobuf.NamespaceBase, nested: NonNullable<Protobuf.INamespace['nested']>): void {
  for (const [name, json] of Object.entries(nested)) {
    const existing = namespace.get(name);
    const inner = (json as Protobuf.INamespace).nested;
    const isNamespace = inner !== undefined && !('fields' in json) && !('values' in json) && !('methods' in json);
    if (isNamespace && existing instanceof protobuf.Namespace) {
      addCommon(existing, inner);
    } else if (existing === null) {
      namespace.addJSON({ [name]: json });
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Every service of a root, at any depth, but those of Protocol Buffers' own
// files, which declare none.
function servicesOf(namespace: Protobuf.NamespaceBase): Protobuf.Service[] {
  return namespace.nestedArray.flatMap((nested) => {
    if (nested instanceof protobuf.Service) {
      return [nested];
    }
    return nested instanceof protobuf.Namespace ? servicesOf(nested) : [];
  });
}

const IDEMPOTENT: ReadonlySet<unknown> = new Set(['IDEMPOTENT', 'NO_SIDE_EFFECTS', 1, 2]);

function methodOf(service: string, declared: Protobuf.Service, method: Protobuf.Method): GrpcMethod {
  const { requestStream, responseStream } = method;
  const kind: MethodKind =
    requestStream === true
      ? responseStream === true
        ? 'bidi-streaming'
        : 'client-streaming'
      : responseStream === true
        ? 'server-streaming'
        : 'unary';
  const fullName = `${service}/${method.name}`;
  const options = (method.options ?? {}) as Record<string, unknown>;
  return {
    service,
    name: method.name,
    fullName,
    path: `/${fullName}`,
    kind,
    // As the method resolves them, from its service.
    requestType: new MessageType(declared.lookupType(method.requestType)),
    responseType: new MessageType(declared.lookupType(method.responseType)),
    idempotent: IDEMPOTENT.has(options.idempotency_level),
  };
}
