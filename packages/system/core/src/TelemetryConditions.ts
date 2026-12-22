import type { ExpressionContext, IResolver } from './Resolver';

import type { ISpan, ITelemetry } from './Telemetry';
import { capture, captures } from './Telemetry';
import { REDACTED } from './TelemetryCapture';

// Why a branch was taken, as a span captures it under `conditions`
// (OBS-014): the values of the paths that a block's condition read, and the
// value a switch switched on, each masked as the values of the block's `Telemetry`
// are, by the paths its expression reads (OBS-012, OBS-015).

/** The attribute that gives what a block's condition read (OBS-014). */
export const CONDITION_READS = 'tessere.condition.reads';

/** The attribute that gives the value a switch switched on (OBS-014). */
export const SWITCH_VALUE = 'tessere.switch.value';

/**
 * What a value is recorded as in place of its own, by what its expression
 * reads, as `TracedMaps` masks a block's `Telemetry` (`TracedMapsOptions.mask`):
 * `SENSITIVE_MASK` for what a schema marks `sensitive`, `REDACTED` for a
 * header, a query parameter or a credential of OBS-012, which `headerMask`
 * tells; undefined to record it.
 */
export type ReadsMask = (resolver: IResolver) => string | undefined;

/**
 * Whether a path that an expression reads, such as `vars.token`, is in
 * `vars`, or is `vars` itself, which a span never holds (OBS-012).
 */
export function readsVars(read: string): boolean {
  return read === 'vars' || read.startsWith('vars.');
}

// Whether an expression's reads are known in full: they are given, and its
// engine could tell all of them.
function knownReads(resolver: IResolver): readonly string[] | undefined {
  return resolver.reads === undefined || resolver.readsComplete === false ? undefined : resolver.reads;
}

// A resolver that reads one path, for a mask that tells by what a resolver
// reads. It is never evaluated.
function reading(path: string): IResolver {
  return {
    resolve: () => Promise.reject(new Error(`'${path}' is only a path that an expression read`)),
    reads: [path],
    readsComplete: true,
  };
}

// A method found on a value, or its prototypes, such as a string's
// `toLowerCase`, without calling a getter.
function isMethod(value: object, name: string): boolean {
  for (let holder: object | null = value; holder !== null; holder = Object.getPrototypeOf(holder) as object | null) {
    const descriptor = Object.getOwnPropertyDescriptor(holder, name);
    if (descriptor !== undefined) {
      return typeof descriptor.value === 'function';
    }
  }
  return false;
}

// The value at a path that an expression read, following own properties
// only, and the path it was found at: a path that ends in a method, such as
// `params.name.toLowerCase`, gives the value it is called on, at
// `params.name`. Undefined for a path that can't be followed, past a value
// that is undefined or null, or that ends in a function.
function follow(context: ExpressionContext, read: string): { path: string; value: unknown } | undefined {
  const parts = read.split('.');
  let value: unknown = context;
  for (const [index, part] of parts.entries()) {
    if (value === undefined || value === null) {
      return undefined;
    }
    const holder = Object(value) as Record<string, unknown>;
    if (!Object.hasOwn(holder, part)) {
      return index > 0 && isMethod(holder, part) ? { path: parts.slice(0, index).join('.'), value } : undefined;
    }
    value = holder[part];
  }
  return typeof value === 'function' ? undefined : { path: read, value };
}

/**
 * What a condition read, as a span captures it under `conditions`
 * (OBS-014): the value of each path its expression reads, read again from
 * `context`, the context it was evaluated in, as a map from the path to the
 * value, such as `{ "state.order.status": "awaiting stock" }`. Masked path
 * by path: one in `vars` is `REDACTED`, and any other is what `mask` gives
 * for an expression that reads only it, such as `REDACTED` for a header of
 * OBS-012 and `‹sensitive›` for what a schema marks `sensitive`. A path that
 * ends in a method gives the value it is called on, by the path of that
 * value, and a path that can't be followed, past a value that is undefined
 * or null, is left out. The whole is `REDACTED` when the expression's reads
 * are unknown, or its engine can't tell all of them, since what it read
 * can't be listed, nor masked. Called inside the function a component gives
 * `capture`; the provider masks the script's secrets, writes the map as
 * JSON, and cuts it (OBS-015, OBS-016).
 */
export function conditionReads(
  condition: IResolver,
  context: ExpressionContext,
  mask?: ReadsMask,
): Readonly<Record<string, unknown>> | typeof REDACTED {
  const reads = knownReads(condition);
  if (reads === undefined) {
    return REDACTED;
  }
  const values: Record<string, unknown> = {};
  for (const read of reads) {
    if (readsVars(read)) {
      values[read] = REDACTED;
      continue;
    }
    const found = follow(context, read);
    if (found !== undefined && !Object.hasOwn(values, found.path)) {
      values[found.path] = mask?.(reading(found.path)) ?? found.value;
    }
  }
  return values;
}

/**
 * A value that an expression gave, as a span captures it under `conditions`
 * (OBS-014), such as the value a switch switched on, masked by what the
 * expression reads, whole: `REDACTED` when its reads are unknown, or its
 * engine can't tell all of them, or it reads `vars`; else what `mask` gives
 * for it, such as `‹sensitive›`; else the value itself.
 */
export function readValue(resolver: IResolver, value: unknown, mask?: ReadsMask): unknown {
  const reads = knownReads(resolver);
  if (reads === undefined || reads.some(readsVars)) {
    return REDACTED;
  }
  return mask?.(resolver) ?? value;
}

/**
 * Gives a block's span what its condition read, as `tessere.condition.reads`
 * (`conditionReads`), which the span builds when it ends, if the operator
 * captures `conditions` and it qualifies (OBS-014). Called before the
 * condition is evaluated, so that a condition that fails is captured too.
 * Nothing is kept, nor any closure made, for a block without a condition,
 * while `conditions` isn't captured, or the span isn't recording.
 *
 * @param context What the condition reads, which is held until the span ends.
 */
export function captureConditionReads(
  telemetry: ITelemetry,
  span: ISpan,
  condition: IResolver | undefined,
  context: ExpressionContext,
  mask?: ReadsMask,
): void {
  if (condition === undefined || !captures(telemetry, 'conditions') || !span.isRecording()) {
    return;
  }
  capture(span, 'conditions', () => ({ [CONDITION_READS]: conditionReads(condition, context, mask) }));
}
