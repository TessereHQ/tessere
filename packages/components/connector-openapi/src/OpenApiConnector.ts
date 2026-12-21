import type { IConnector, IEventEmitter, ITelemetry, SourceLocation } from '@tessere/core';
import { HttpConnector, HttpConnectorRequestError } from '@tessere/connector-http';
import type { HttpConnectorConfig, HttpConnectorEvent, HttpConnectorResponse } from '@tessere/connector-http';
import { OpenApiDocumentError, readDocument } from '@tessere/openapi';
import type { CheckError } from '@tessere/openapi';
import { OpenApiConnectorConfigError, OpenApiConnectorError, Problem } from './Errors';
import { Operations } from './Request';
import type { OpenApiConnectorRequest } from './Request';

/** An `OpenApiConnector`'s `Config`: the HTTP connector's, and the document. */
export type OpenApiConnectorConfig = HttpConnectorConfig & {
  /** The OpenAPI document of the API the connector calls, as data, such as `%yaml("warehouse.yaml")%` reads it. */
  spec: Readonly<Record<string, unknown>>;
};

/**
 * The events an OpenAPI connector emits: the HTTP connector's, for each call
 * it sends, that the document was read, and a request it didn't send.
 */
export type OpenApiConnectorEvent = HttpConnectorEvent | 'document.checked' | 'call.rejected';

/** What an `OpenApiConnector` may be made without. */
export type OpenApiConnectorOptions = {
  /** Where the script defines the connector, its `$source`, for its spans. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
};

const TYPE = 'OpenApiConnector';

// The problems of a request's errors, one by one, for an event: where each
// is, its code and its message, as the OpenAPI listener reports those of a
// request it refuses.
function problemsOf(errors: readonly CheckError[]): Record<string, unknown>[] {
  return errors.flatMap((error) =>
    error.problems.map(({ code, message }) => ({
      in: error.in,
      ...(error.name === undefined ? {} : { name: error.name }),
      path: error.path,
      code,
      message,
    })),
  );
}

// How a request names its operation, for an error: its operationId, or its
// method and path. Undefined for a request that names none.
function labelOf(request: OpenApiConnectorRequest): string | undefined {
  if (typeof request.operationId === 'string') {
    return request.operationId;
  }
  return typeof request.method === 'string' && typeof request.path === 'string'
    ? `${request.method.toUpperCase()} ${request.path}`
    : undefined;
}

/**
 * Calls the operations an OpenAPI document describes: the script type
 * `OpenApiConnector`. A request names its operation, by its operationId or
 * by its method and path, and gives its parameters and its body; the
 * connector writes them as the document says, and checks the request against
 * the document before it sends anything. Everything else is an HTTP
 * connector's, which it calls through: the timeout, the retries, the
 * response, and the events of a call.
 */
export class OpenApiConnector implements IConnector<OpenApiConnectorRequest, HttpConnectorResponse> {
  private readonly http: HttpConnector;
  private reading: Promise<Operations> | undefined;

  /**
   * @param telemetry The connector's `$telemetry`, which the HTTP connector
   *   it calls through records each attempt's span in, named for this
   *   connector, `OpenApiConnector(@stock)`. Undefined to record nothing.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    private readonly config: OpenApiConnectorConfig,
    private readonly events: IEventEmitter<OpenApiConnectorEvent>,
    private readonly telemetry?: ITelemetry,
    options: OpenApiConnectorOptions = {},
  ) {
    const { spec: _spec, ...http } = config;
    this.http = new HttpConnector(id, description, http, events, telemetry, { source: options.source, spanType: TYPE });
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getType(): string {
    return TYPE;
  }

  getConfig(): OpenApiConnectorConfig {
    return this.config;
  }

  /**
   * Reads the document when the service starts, so that one the connector
   * can't use stops the start. Its operations are checked as they are
   * called, since a connector doesn't know which ones its steps name.
   *
   * @throws OpenApiConnectorConfigError that lists every problem of the
   *   document, if there is one.
   */
  async checkDocument(): Promise<void> {
    await this.operations();
  }

  /**
   * Calls one operation of the document.
   *
   * @throws OpenApiConnectorError if the request names no operation of the
   *   document, doesn't match it, in which case nothing is sent, or gets no
   *   answer. A response with an error status is an answer.
   */
  async do(request: OpenApiConnectorRequest): Promise<HttpConnectorResponse> {
    const operations = await this.operations();
    const label = labelOf(request);
    let operation;
    let prepared;
    try {
      operation = operations.find(request);
      prepared = operations.prepare(operation, request, this.config.headers);
    } catch (error) {
      if (error instanceof Problem) {
        throw new OpenApiConnectorError(`OpenApiConnector '${this.id}': ${error.message}`, error.code, this.id, label);
      }
      throw error;
    }
    if ('errors' in prepared) {
      const { errors } = prepared;
      this.events.emit('call.rejected', {
        ...(operation.id === undefined ? {} : { operationId: operation.id }),
        method: operation.method,
        url: `${this.http.getConfig().baseUrl}${operation.path}`,
        problems: problemsOf(errors),
      });
      const messages = errors.flatMap(({ problems }) => problems.map(({ message }) => message));
      throw new OpenApiConnectorError(
        `OpenApiConnector '${this.id}': the request for ${label ?? 'the operation'} doesn't match the document, and wasn't sent: ${messages.join('; ')}`,
        'OPENAPI_INVALID_REQUEST',
        this.id,
        label,
        { errors },
      );
    }
    try {
      // The span's attributes are built only while telemetry is on (OBS-006).
      const spanAttributes =
        this.telemetry?.enabled === true && operation.id !== undefined
          ? { 'tessere.operation.id': operation.id }
          : undefined;
      return await this.http.do(
        prepared.request,
        spanAttributes === undefined ? prepared.options : { ...prepared.options, spanAttributes },
      );
    } catch (error) {
      if (error instanceof HttpConnectorRequestError) {
        throw new OpenApiConnectorError(
          `OpenApiConnector '${this.id}': the call of ${label ?? 'the operation'} failed`,
          'OPENAPI_CALL_FAILED',
          this.id,
          label,
          { attempts: error.attempts },
          { cause: error },
        );
      }
      throw error;
    }
  }

  // The document's operations, read once: when the service starts, or else
  // on the first call, for a connector that code builds without the check.
  private operations(): Promise<Operations> {
    this.reading ??= this.read();
    return this.reading;
  }

  private async read(): Promise<Operations> {
    let document;
    try {
      document = await readDocument(this.config.spec);
    } catch (error) {
      if (!(error instanceof OpenApiDocumentError)) {
        throw error;
      }
      const { problems } = error;
      throw new OpenApiConnectorConfigError(
        problems.length === 1
          ? `The OpenAPI connector '${this.id}' can't read its document: ${problems[0] ?? ''}`
          : `The OpenAPI connector '${this.id}' can't read its document:\n${problems.map((problem) => `- ${problem}`).join('\n')}`,
        this.id,
        problems,
        { cause: error },
      );
    }
    const operations = new Operations(document);
    this.events.emit('document.checked', { version: document.version, operations: operations.count });
    return operations;
  }
}
