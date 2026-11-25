import { isEqual, isLike, isPlainObject, show } from './Values';

/**
 * The matchers of a check, as a test file gives them: each a comparison the
 * checked value must pass. `not` holds matchers none of which may hold.
 */
export type Matchers = {
  readonly equals?: unknown;
  readonly like?: unknown;
  readonly oneOf?: readonly unknown[];
  readonly greaterThan?: number;
  readonly greaterThanOrEqual?: number;
  readonly lessThan?: number;
  readonly lessThanOrEqual?: number;
  readonly closeTo?: number;
  readonly tolerance?: number;
  readonly length?: number;
  readonly contains?: unknown;
  readonly matches?: string;
  readonly startsWith?: string;
  readonly endsWith?: string;
  readonly type?: string;
  readonly defined?: boolean;
  readonly not?: Matchers;
};

/** How far `closeTo` lets a number be from another, if `tolerance` isn't given: Jest's two digits. */
export const DEFAULT_TOLERANCE = 0.005;

// The names of the matchers, in the order a report names them. `tolerance`
// only qualifies `closeTo`.
const NAMES = [
  'equals',
  'like',
  'oneOf',
  'greaterThan',
  'greaterThanOrEqual',
  'lessThan',
  'lessThanOrEqual',
  'closeTo',
  'length',
  'contains',
  'matches',
  'startsWith',
  'endsWith',
  'type',
  'defined',
] as const;

type Name = (typeof NAMES)[number];

/** A pattern as `matches` reads it: the whole text must match, as a schema's `pattern` (SCH-005). */
export function patternOf(pattern: string): RegExp {
  return new RegExp(`^(?:${pattern})$`, 'u');
}

// The type of a value, as the schema language names types (SCH-002), or
// `null`.
function typeOf(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  if (typeof value === 'number') {
    return Number.isInteger(value) ? 'integer' : 'number';
  }
  return isPlainObject(value) ? 'object' : typeof value;
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && !Number.isNaN(value);
}

// Whether one matcher holds for a value, and what it says of it, such as
// "greater than 30".
function evaluate(name: Name, matchers: Matchers, value: unknown): { holds: boolean; says: string } {
  switch (name) {
    case 'equals':
      return { holds: isEqual(matchers.equals, value), says: `equal to ${show(matchers.equals)}` };
    case 'like':
      return { holds: isLike(matchers.like, value), says: `like ${show(matchers.like)}` };
    case 'oneOf': {
      const values = matchers.oneOf ?? [];
      return { holds: values.some((each) => isEqual(each, value)), says: `one of ${show(values)}` };
    }
    case 'greaterThan': {
      const limit = matchers.greaterThan ?? 0;
      return { holds: isNumber(value) && value > limit, says: `greater than ${limit}` };
    }
    case 'greaterThanOrEqual': {
      const limit = matchers.greaterThanOrEqual ?? 0;
      return { holds: isNumber(value) && value >= limit, says: `greater than or equal to ${limit}` };
    }
    case 'lessThan': {
      const limit = matchers.lessThan ?? 0;
      return { holds: isNumber(value) && value < limit, says: `less than ${limit}` };
    }
    case 'lessThanOrEqual': {
      const limit = matchers.lessThanOrEqual ?? 0;
      return { holds: isNumber(value) && value <= limit, says: `less than or equal to ${limit}` };
    }
    case 'closeTo': {
      const target = matchers.closeTo ?? 0;
      const tolerance = matchers.tolerance ?? DEFAULT_TOLERANCE;
      return {
        holds: isNumber(value) && Math.abs(value - target) < tolerance,
        says: `close to ${target}, within ${tolerance}`,
      };
    }
    case 'length': {
      const length = matchers.length ?? 0;
      const holds = (Array.isArray(value) || typeof value === 'string') && value.length === length;
      return { holds, says: `of length ${length}` };
    }
    case 'contains': {
      const { contains } = matchers;
      const holds = Array.isArray(value)
        ? value.some((entry) => isLike(contains, entry))
        : typeof value === 'string' && typeof contains === 'string' && value.includes(contains);
      return { holds, says: `containing ${show(contains)}` };
    }
    case 'matches': {
      const pattern = matchers.matches ?? '';
      return { holds: typeof value === 'string' && patternOf(pattern).test(value), says: `matching /${pattern}/` };
    }
    case 'startsWith': {
      const start = matchers.startsWith ?? '';
      return { holds: typeof value === 'string' && value.startsWith(start), says: `starting with ${show(start)}` };
    }
    case 'endsWith': {
      const end = matchers.endsWith ?? '';
      return { holds: typeof value === 'string' && value.endsWith(end), says: `ending with ${show(end)}` };
    }
    case 'type': {
      const type = matchers.type ?? '';
      const actual = typeOf(value);
      // An integer is a number too.
      return { holds: actual === type || (type === 'number' && actual === 'integer'), says: `of type ${type}` };
    }
    case 'defined':
      return {
        holds: (value !== undefined) === (matchers.defined ?? true),
        says: matchers.defined === false ? 'undefined' : 'defined',
      };
  }
}

/**
 * What a value fails of the matchers, each as what it should have been, such
 * as "greater than 30", or "not containing 3" for a matcher of `not` that
 * holds. Empty if it passes them all.
 */
export function failedMatchers(matchers: Matchers, value: unknown): string[] {
  const failed: string[] = [];
  for (const name of NAMES) {
    if (matchers[name] === undefined) {
      continue;
    }
    const { holds, says } = evaluate(name, matchers, value);
    if (!holds) {
      failed.push(says);
    }
  }
  if (matchers.not !== undefined) {
    for (const name of NAMES) {
      if (matchers.not[name] === undefined) {
        continue;
      }
      const { holds, says } = evaluate(name, matchers.not, value);
      if (holds) {
        failed.push(`not ${says}`);
      }
    }
  }
  return failed;
}

/** Whether matchers give any matcher at all, `not`'s included. */
export function hasMatchers(matchers: Matchers): boolean {
  return NAMES.some((name) => matchers[name] !== undefined || matchers.not?.[name] !== undefined);
}
