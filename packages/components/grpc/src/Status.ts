/** gRPC's status codes, by name, as a script writes them. */
export const STATUS_NAMES = [
  'OK',
  'CANCELLED',
  'UNKNOWN',
  'INVALID_ARGUMENT',
  'DEADLINE_EXCEEDED',
  'NOT_FOUND',
  'ALREADY_EXISTS',
  'PERMISSION_DENIED',
  'RESOURCE_EXHAUSTED',
  'FAILED_PRECONDITION',
  'ABORTED',
  'OUT_OF_RANGE',
  'UNIMPLEMENTED',
  'INTERNAL',
  'UNAVAILABLE',
  'DATA_LOSS',
  'UNAUTHENTICATED',
] as const;

/** The name of one of gRPC's status codes, such as `NOT_FOUND`. */
export type StatusName = (typeof STATUS_NAMES)[number];

/** Whether a value is the name of one of gRPC's status codes. */
export function isStatusName(value: unknown): value is StatusName {
  return typeof value === 'string' && (STATUS_NAMES as readonly string[]).includes(value);
}

/** The number of a status, as gRPC sends it: its place in `STATUS_NAMES`. */
export function statusCode(name: StatusName): number {
  return STATUS_NAMES.indexOf(name);
}

/** The name of a status's number. A number gRPC doesn't define is `UNKNOWN`, as gRPC reads it. */
export function statusName(code: number): StatusName {
  return STATUS_NAMES[code] ?? 'UNKNOWN';
}

// The statuses that are a server's fault, which fail a server's span, as
// OpenTelemetry's conventions for RPC say. A client's span fails for every
// status but OK.
const SERVER_FAULTS: ReadonlySet<StatusName> = new Set([
  'UNKNOWN',
  'DEADLINE_EXCEEDED',
  'UNIMPLEMENTED',
  'INTERNAL',
  'UNAVAILABLE',
  'DATA_LOSS',
]);

/** Whether a status a server answers with is its own fault, rather than the client's. */
export function isServerFault(name: StatusName): boolean {
  return SERVER_FAULTS.has(name);
}
