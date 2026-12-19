import { ExpressionError } from './Expression';

/**
 * A helper that a distribution mounts on an expression engine's `util`, as
 * the service locator loads it from the service definition (CORE-051): the
 * value of a module's export, and what the definition says of it.
 */
export type UtilEntry = {
  /**
   * A function, an object of functions at any depth, a function with
   * functions as its properties, or data.
   */
  readonly value: unknown;
  /** What it is for, for people, as the distribution's export carries it. */
  readonly description?: string | undefined;
  /**
   * True if the helper gives a different value on each run, or the dotted
   * paths of its members that do, such as `random`: what a durable workflow
   * can't replay (DUR-005). False if none does.
   */
  readonly varies: boolean | readonly string[];
  /**
   * What its members are for, by their dotted paths, such as `url.encode`,
   * for the export and an editor, as `description` says what the helper is
   * for.
   */
  readonly descriptions?: Readonly<Record<string, string>> | undefined;
};

/** The helpers of an engine's `util`, by the name that expressions write after `util.`. */
export type Util = Readonly<Record<string, UtilEntry>>;

/** What a member of `util` is. */
export type UtilMemberKind = 'function' | 'object' | 'value';

/** A member of `util`, without its code, as the export carries it for an editor. */
export type UtilMember = {
  readonly kind: UtilMemberKind;
  readonly description?: string;
  /** True if it gives a different value on each run (DUR-005). */
  readonly varies?: true;
  /** Its own members, by name. Undefined when they aren't known, which leaves them unchecked. */
  readonly members?: UtilDescription;
};

/** What an engine's expressions find on `util`, without its code: for the export and the editor. */
export type UtilDescription = Readonly<Record<string, UtilMember>>;

/** Helpers as an engine offers them: the read-only copy that expressions get, and its description. */
export type MountedUtil = {
  /** Frozen copies of the helpers, which expressions get as `util`. */
  readonly value: Readonly<Record<string, unknown>>;
  readonly description: UtilDescription;
};

/** What reading a path of `util`, such as `util.lodash.groupBy`, means for an expression. */
export type UtilRead = {
  /**
   * Whether what it reads gives a different value on each run, or can reach
   * a member that does, as reading `util` as a whole can (DUR-005).
   */
  readonly varies: boolean;
  /** Why it can't be read, such as a helper that isn't mounted. Undefined if it can. */
  readonly problem?: string;
};

// Never mounted, since they lead to the Function constructor or to an
// object's prototype.
const BLOCKED: ReadonlySet<string> = new Set([
  'constructor',
  '__proto__',
  'prototype',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

// The longest list of names a problem gives in full.
const LISTED = 20;

// What stand-ins describe, by the stand-in: their description is taken as
// it is, so that members that aren't known stay unchecked.
const standIns = new WeakMap<object, UtilMember>();

type MutableMember = {
  kind: UtilMemberKind;
  description?: string;
  varies?: true;
  members?: Record<string, MutableMember>;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isAsync(value: (...args: never[]) => unknown): boolean {
  const tag = Object.prototype.toString.call(value);
  return tag === '[object AsyncFunction]' || tag === '[object AsyncGeneratorFunction]';
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

// The names of an object's or a function's own enumerable properties that
// can be mounted.
function namesOf(value: object): string[] {
  return Object.keys(value).filter((name) => !BLOCKED.has(name));
}

// Whether a value can be mounted: functions, plain objects, arrays and data.
// Other objects, such as the instance of a class or a RegExp, can't be
// copied without losing what makes them work, and are left out.
function isMountable(value: unknown): boolean {
  return (
    typeof value === 'function' ||
    isPlainObject(value) ||
    Array.isArray(value) ||
    value === null ||
    (typeof value !== 'object' && typeof value !== 'symbol')
  );
}

// A function that calls the helper with the `this` its caller gives, so that
// a Mustache lambda gets the view, and fails an expression whose helper
// gives a promise, which it couldn't wait for.
function wrap(original: (...args: unknown[]) => unknown, path: string): (...args: unknown[]) => unknown {
  const wrapper = function (this: unknown, ...args: unknown[]): unknown {
    const result: unknown = Reflect.apply(original, this, args);
    if (isThenable(result)) {
      // Keep a promise that rejects from failing the process as well.
      Promise.resolve(result).catch(() => undefined);
      throw new ExpressionError(`${path} gave a promise: a helper must give its value synchronously`);
    }
    return result;
  };
  Object.defineProperty(wrapper, 'name', { value: original.name });
  Object.defineProperty(wrapper, 'length', { value: original.length });
  return wrapper;
}

// Copies and describes a helper, at any depth. A function or an object met
// again, as in a cycle, gets the same copy, and is described without its
// members, which are then not checked.
class Mounter {
  private readonly copies = new Map<unknown, unknown>();

  mount(value: unknown, path: string): { copy: unknown; member: MutableMember } {
    const standIn =
      value !== null && (typeof value === 'object' || typeof value === 'function') ? standIns.get(value) : undefined;
    if (standIn !== undefined) {
      return { copy: value, member: structuredClone(standIn) };
    }
    if (typeof value === 'function') {
      return this.mountFunction(value as (...args: unknown[]) => unknown, path);
    }
    if (isPlainObject(value) || Array.isArray(value)) {
      return this.mountObject(value, path);
    }
    return { copy: value, member: { kind: 'value' } };
  }

  private mountFunction(
    original: (...args: unknown[]) => unknown,
    path: string,
  ): { copy: unknown; member: MutableMember } {
    if (isAsync(original)) {
      throw new Error(`${path} is an async function: a helper must give its value synchronously`);
    }
    const known = this.copies.get(original);
    if (known !== undefined) {
      return { copy: known, member: { kind: 'function' } };
    }
    const copy = wrap(original, path);
    this.copies.set(original, copy);
    const names = namesOf(original).filter((name) =>
      isMountable((original as unknown as Record<string, unknown>)[name]),
    );
    const member: MutableMember = { kind: 'function' };
    if (names.length > 0) {
      member.members = this.mountMembers(original, names, copy, path);
    }
    Object.freeze(copy);
    return { copy, member };
  }

  private mountObject(original: object, path: string): { copy: unknown; member: MutableMember } {
    const known = this.copies.get(original);
    if (known !== undefined) {
      return { copy: known, member: { kind: Array.isArray(original) ? 'value' : 'object' } };
    }
    if (Array.isArray(original)) {
      const copy: unknown[] = [];
      this.copies.set(original, copy);
      original.forEach((item, index) => {
        if (isMountable(item)) {
          copy.push(this.mount(item, `${path}[${index}]`).copy);
        }
      });
      return { copy: Object.freeze(copy), member: { kind: 'value' } };
    }
    const copy: Record<string, unknown> = {};
    this.copies.set(original, copy);
    const names = namesOf(original).filter((name) => isMountable((original as Record<string, unknown>)[name]));
    const members = this.mountMembers(original, names, copy, path);
    return { copy: Object.freeze(copy), member: { kind: 'object', members } };
  }

  private mountMembers(
    original: object,
    names: readonly string[],
    copy: object,
    path: string,
  ): Record<string, MutableMember> {
    const members: Record<string, MutableMember> = {};
    for (const name of names) {
      const mounted = this.mount((original as Record<string, unknown>)[name], `${path}.${name}`);
      Object.defineProperty(copy, name, { value: mounted.copy, enumerable: true });
      members[name] = mounted.member;
    }
    return members;
  }
}

// The member of a helper at a dotted path, such as `url.encode`.
function memberAt(name: string, member: MutableMember, path: string, purpose: string): MutableMember {
  let current: MutableMember | undefined = member;
  for (const part of path.split('.')) {
    current =
      current?.members !== undefined && Object.hasOwn(current.members, part) ? current.members[part] : undefined;
  }
  if (current === undefined) {
    throw new Error(`util.${name} has no member '${path}' to ${purpose}`);
  }
  return current;
}

// Marks the members that `varies` names, by their dotted paths.
function markVaries(name: string, member: MutableMember, varies: UtilEntry['varies']): void {
  if (varies === true) {
    member.varies = true;
    return;
  }
  if (varies === false) {
    return;
  }
  for (const path of varies) {
    memberAt(name, member, path, 'mark as varying').varies = true;
  }
}

// Describes the members that `descriptions` names, by their dotted paths.
function describeMembers(name: string, member: MutableMember, descriptions: UtilEntry['descriptions']): void {
  for (const [path, description] of Object.entries(descriptions ?? {})) {
    memberAt(name, member, path, 'describe').description = description;
  }
}

/**
 * Checks the helpers a distribution mounts on an engine, and gives what the
 * engine offers its expressions as `util`: frozen copies of them, which
 * never freeze or change the originals, and their description (CORE-051).
 * Each function of the copy calls the original with the `this` its caller
 * gives, and fails the expression if it gives a promise. An object's own
 * enumerable properties are mounted, and not `constructor`, `prototype` or
 * `__proto__`; within a helper, an object that is neither plain nor an
 * array, such as the instance of a class, is left out.
 *
 * @throws Error for a name that an expression couldn't write after `util.`,
 *   a helper that is the instance of a class, an async function, or a path
 *   in `varies` or `descriptions` that the helper doesn't have.
 */
export function mountUtil(util: Util): MountedUtil {
  const mounter = new Mounter();
  const value: Record<string, unknown> = {};
  const description: Record<string, MutableMember> = {};
  for (const [name, entry] of Object.entries(util)) {
    if (!IDENTIFIER.test(name) || BLOCKED.has(name)) {
      throw new Error(
        `'${name}' can't be the name of a helper: it must be a name that an expression writes after util.`,
      );
    }
    if (!isMountable(entry.value) && !standIns.has(entry.value as object)) {
      throw new Error(
        `util.${name} is neither a function nor a plain object of them, such as the instance of a class: mount its functions`,
      );
    }
    const mounted = mounter.mount(entry.value, `util.${name}`);
    markVaries(name, mounted.member, entry.varies);
    describeMembers(name, mounted.member, entry.descriptions);
    if (entry.description !== undefined) {
      mounted.member.description = entry.description;
    }
    value[name] = mounted.copy;
    description[name] = mounted.member;
  }
  return { value: Object.freeze(value), description };
}

function listOf(names: readonly string[]): string {
  if (names.length === 0) {
    return 'nothing';
  }
  const sorted = [...names].sort();
  return sorted.length <= LISTED
    ? sorted.join(', ')
    : `${sorted.slice(0, LISTED).join(', ')} and ${sorted.length - LISTED} more`;
}

function anyVaries(members: UtilDescription | undefined): boolean {
  return Object.values(members ?? {}).some((member) => member.varies === true || anyVaries(member.members));
}

/**
 * What an expression that reads a path of `util` reads, for the engine's
 * checks: whether the path is mounted, and whether it varies (DUR-005).
 * Members of a member whose members aren't known are not checked.
 *
 * @param path The names after `util`, such as `['lodash', 'groupBy']`, up to
 *   the first that is only known when the expression runs. Empty for `util`
 *   read as a whole.
 */
export function readUtil(description: UtilDescription, path: readonly string[]): UtilRead {
  let members: UtilDescription | undefined = description;
  let at = 'util';
  for (const name of path) {
    if (members === undefined) {
      return { varies: false };
    }
    const member: UtilMember | undefined = Object.hasOwn(members, name) ? members[name] : undefined;
    if (member === undefined) {
      return { varies: false, problem: `${at} has no '${name}'. It has: ${listOf(Object.keys(members))}` };
    }
    if (member.varies === true) {
      return { varies: true };
    }
    members = member.members;
    at = `${at}.${name}`;
  }
  // Read as a whole, it can reach any member below it.
  return { varies: anyVaries(members) };
}

function standInOf(member: UtilMember, path: string): unknown {
  if (member.kind === 'value') {
    return null;
  }
  const standIn =
    member.kind === 'function'
      ? () => {
          throw new Error(`${path} is a stand-in, for checking expressions: it can't be called`);
        }
      : {};
  for (const [name, child] of Object.entries(member.members ?? {})) {
    Object.defineProperty(standIn, name, { value: standInOf(child, `${path}.${name}`), enumerable: true });
  }
  standIns.set(standIn, member);
  return Object.freeze(standIn);
}

/**
 * Stand-ins for the helpers that a description describes, for a tool that
 * checks expressions without evaluating them, such as an editor: an engine
 * given them checks what an expression reads of `util` as it would with the
 * helpers, members that aren't known included, and a stand-in that is
 * called throws.
 */
export function standInUtil(description: UtilDescription): Util {
  return Object.fromEntries(
    Object.entries(description).map(([name, member]) => [
      name,
      { value: standInOf(member, `util.${name}`), description: member.description, varies: false },
    ]),
  );
}
