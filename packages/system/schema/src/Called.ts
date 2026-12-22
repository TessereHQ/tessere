import type { IResolver, IWorkflow, WorkflowSignature } from '@tessere/core';
import { SENSITIVE_MASK } from '@tessere/core';
import { hasSensitive, readsSensitive } from './Model';

/**
 * What a block of a listener or an app may call, such as a route, a field's
 * resolver or a command, by the name its expressions read the result as,
 * `workflow` or `agent`: the signature of each workflow or agent, which says
 * what of its result is sensitive.
 */
export type Callees = Readonly<Record<string, readonly WorkflowSignature[]>>;

/** A block's call of a workflow or an agent, as `callees` reads it. */
export type CalleeCall = {
  /** The name its result is kept as, such as `workflow` or `agent`. */
  readonly kind: string;
  /** What it calls, `$target`. Undefined for a call made in code without it, which says nothing. */
  getTarget(): IWorkflow | undefined;
};

/** What a block's calls may give back, by the name each result is kept as, for `calledMask`. */
export function callees(calls: Iterable<CalleeCall | undefined>): Callees {
  const found: Record<string, WorkflowSignature[]> = {};
  for (const call of calls) {
    const signature = call?.getTarget()?.getSignature();
    if (call !== undefined && signature !== undefined) {
      (found[call.kind] ??= []).push(signature);
    }
  }
  return found;
}

/**
 * Whether a workflow or an agent holds a value that a schema of it marks
 * `sensitive`: as its signature says, or else as its `Params` or `Result` do.
 */
export function holdsSensitive(signature: WorkflowSignature): boolean {
  return (
    signature.holdsSensitive ??
    [signature.params, signature.result].some((schema) => schema !== undefined && hasSensitive(schema))
  );
}

/**
 * The mask of a `traced` map's value that reads what a call gave back
 * (OBS-013), such as `workflow.card.number` in a listener's route:
 * `SENSITIVE_MASK` for an expression that reads, at a name of `callees`, a
 * path that the `Result` of a workflow or an agent the value may come from
 * marks `sensitive`, as `readsSensitive` tells. A callee without a `Result`,
 * or a part of its `Result` of type `any`, which says nothing of what it
 * holds, counts as sensitive when the callee holds anything sensitive
 * (`holdsSensitive`), which it may have copied into its result, as a
 * workflow's own map counts a step's value. An expression whose engine can't
 * tell all it reads, or a resolver that doesn't say what it reads, counts as
 * reading every name. Undefined for any other expression, and for a callee
 * that the block doesn't know, such as one of a call made in code.
 */
export function calledMask(resolver: IResolver, called: Callees): string | undefined {
  const { reads } = resolver;
  if (reads === undefined || resolver.readsComplete === false) {
    return Object.values(called).some((signatures) => signatures.some(holdsSensitive)) ? SENSITIVE_MASK : undefined;
  }
  const masked = reads.some((read) => {
    const [root = '', ...path] = read.split('.');
    const signatures = Object.hasOwn(called, root) ? called[root] : undefined;
    return (signatures ?? []).some((signature) => {
      const any = holdsSensitive(signature);
      return signature.result === undefined ? any : readsSensitive(signature.result, path, { any });
    });
  });
  return masked ? SENSITIVE_MASK : undefined;
}
