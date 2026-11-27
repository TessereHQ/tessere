import type { Handler } from '@tessere/listener-http';
import type { Operation } from '@tessere/openapi';

/** A status a route's responders give, and how a message names the responder that gives it. */
export type GivenStatus = { readonly status: number; readonly responder: string };

/** A documented response that no responder of its route gives (rule 2 of section 8 of the proposal). */
export type Unanswered = {
  readonly status: string;
  /**
   * The id of the listener-level responder that would give the document's
   * body, for a response only the listener's own gives, without it.
   */
  readonly responder?: string | undefined;
};

function ordinal(position: number): string {
  const tens = position % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][position % 10] ?? 'th');
  return `${position}${suffix}`;
}

/**
 * The statuses a route's handlers' responders give: a responder's own, or
 * 200 for one that gives none. Aliases are the instances they stand for, so
 * a reused handler's statuses are those of every route that uses it.
 */
export function givenStatuses(handlers: readonly Handler[]): GivenStatus[] {
  return handlers.flatMap((handler, handlerIndex) =>
    handler.getResponders().map((responder, index) => {
      const id = responder.getId();
      const of =
        handler.getId() === undefined ? `the ${ordinal(handlerIndex + 1)} handler` : `handler '${handler.getId()}'`;
      return {
        status: responder.getStatusCode?.() ?? 200,
        responder: id === undefined ? `the ${ordinal(index + 1)} responder of ${of}` : `responder '${id}'`,
      };
    }),
  );
}

/** Whether a documented response's key, such as `404`, `4XX` or `DEFAULT`, stands for a status. */
export function keyCovers(key: string, status: number): boolean {
  return key === String(status) || key === `${Math.floor(status / 100)}XX` || key === 'DEFAULT';
}

/**
 * The documented responses, other than `default`, that no responder of a
 * route gives. A status the listener gives itself counts as given, unless
 * the document gives that response a body that only a listener-level
 * responder can give in its place.
 *
 * @param given The statuses the route's responders give.
 * @param ownStatuses The statuses the listener gives itself for the operation.
 * @param replacing The id of the listener-level responder that replaces the
 *   listener's response for a status, if the script gives one.
 * @param replacementIds The id a responder takes to replace the listener's
 *   response for a status.
 */
export function unanswered(
  operation: Operation,
  given: readonly number[],
  ownStatuses: readonly number[],
  replacing: (status: number) => string | undefined,
  replacementIds: Readonly<Record<number, string>>,
): Unanswered[] {
  return operation.responses.flatMap((response): Unanswered[] => {
    const { key } = response;
    if (key === 'DEFAULT') {
      return [];
    }
    const covers = (status: number) => keyCovers(key, status);
    if (given.some(covers)) {
      return [];
    }
    const own = ownStatuses.find(covers);
    if (own === undefined) {
      return [{ status: key.toLowerCase() }];
    }
    if (response.content !== undefined && replacing(own) === undefined) {
      return [{ status: key.toLowerCase(), responder: replacementIds[own] }];
    }
    return [];
  });
}
