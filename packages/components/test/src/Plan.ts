import { SERVICE_MODEL_VALUE_KEY } from '@tessere/core';
import type { ServiceModelNode, ServiceModelValue, SourceLocation } from '@tessere/core';
import { patternOf } from './Matchers';

/** A suite nested in a test file, as a report names it, around the tests it holds. */
export type SuiteLabel = {
  readonly id: string;
  readonly description?: string | undefined;
  readonly source?: SourceLocation | undefined;
};

/** One test of a test file, ready to be built with its mocks in place. */
export type PlannedTest = {
  readonly id: string;
  readonly description?: string | undefined;
  readonly source?: SourceLocation | undefined;
  /** The suites nested in the file that hold the test, the outermost first. */
  readonly suites: readonly SuiteLabel[];
  /** The test's node, which is built beside the service. */
  readonly node: ServiceModelNode;
  /**
   * For a test whose call is a command, the app that runs it, built beside
   * the test, since a command runs as its app runs a line that names it
   * (APP-017): the script's root, without its connectors, models, workflows
   * and agents, which the test builds only when its call reaches them.
   * Undefined for any other test.
   */
  readonly root?: ServiceModelNode | undefined;
  /**
   * The environment the script's placeholders read: the file's `env`, with
   * the values of each suite around the test, and then of the test, in place
   * of those with the same names.
   */
  readonly env: Readonly<Record<string, string>>;
  /**
   * The values of `process` that the script's `Config` reads in place of the
   * distribution's (CORE-045): the file's, with those of each suite around the
   * test, and then of the test, in place of those with the same names.
   */
  readonly process: Readonly<Record<string, unknown>>;
  /**
   * The values the test's expressions read as `fixtures`, as the model
   * writes them: the file's, with those of each suite around the test, and
   * then of the test, in place of those with the same names. A level that
   * reads its fixtures from a file as a whole is used as it is.
   */
  readonly fixtures: ServiceModelValue;
  /**
   * For each of the service's nodes that the test replaces, the node built in
   * its place: its mock, merged from those of the test and of the suites
   * around it, or one that refuses every call, for each connector and model,
   * and the test's log for the script's `Logger`.
   */
  readonly substitutes: ReadonlyMap<ServiceModelNode, ServiceModelNode>;
  /** The mocks in place for the test, built beside the service so that their use can be checked. */
  readonly mocks: readonly ServiceModelNode[];
  /** For each mock, the node it replaces, whose type tells it what to check. */
  readonly replaced: ReadonlyMap<ServiceModelNode, ServiceModelNode>;
  /** What is wrong with the test that the DSL can't tell, such as a step its workflow doesn't have. */
  readonly problems: readonly string[];
};

/** The tests of a test file, attached to the script they test. */
export type Plan = {
  /** The script's root, without the test file. */
  readonly service: ServiceModelNode;
  readonly suite: ServiceModelNode;
  /** The description of the file's suite, which the report names the file by. */
  readonly description?: string | undefined;
  /** The service's workflows and agents, by their ids, which a listener calls by id. */
  readonly workflows: ReadonlyMap<string, ServiceModelNode>;
  /** Every test of the file, at any depth, in the order they are written. */
  readonly tests: readonly PlannedTest[];
};

// The kinds of the definitions a test builds only when its call reaches
// them, so that one it doesn't use can't fail it.
const REACHED = new Set(['connector', 'model', 'workflow', 'agent']);

// A root without the definitions a test builds only when its call reaches
// them.
function withoutReached(root: ServiceModelNode): ServiceModelNode {
  const children: Record<string, ServiceModelNode | ServiceModelNode[]> = {};
  for (const [name, child] of Object.entries(root.children)) {
    if (!Array.isArray(child)) {
      if (!REACHED.has(child.kind)) {
        children[name] = child;
      }
      continue;
    }
    const kept = child.filter((each) => !REACHED.has(each.kind));
    if (kept.length > 0) {
      children[name] = kept;
    }
  }
  return { ...root, children };
}

function childrenOf(node: ServiceModelNode | undefined, name: string): ServiceModelNode[] {
  const child = node?.children[name];
  return child === undefined ? [] : [child].flat();
}

// The entries of an object of the model, as data. Anything else, such as a
// placeholder, gives none.
function entriesOf(value: ServiceModelValue | undefined): Record<string, unknown> {
  return isEntries(value) ? { ...value } : {};
}

function stringsOf(value: ServiceModelValue | undefined): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, entry]) => (typeof entry === 'string' ? [[key, entry]] : [])),
  );
}

// Whether a value of the model is an object written as its entries, rather
// than a placeholder, such as a file, whose value is known only when it is
// built.
function isEntries(value: ServiceModelValue | undefined): value is Record<string, ServiceModelValue> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !Object.hasOwn(value, SERVICE_MODEL_VALUE_KEY)
  );
}

// A level's fixtures merged into those around it, by their names. Fixtures
// read from a file as a whole are known only when they are built, so they
// can only stand alone.
function withFixtures(
  around: ServiceModelValue | undefined,
  level: ServiceModelValue | undefined,
): { fixtures: ServiceModelValue | undefined; problem?: string } {
  if (level === undefined) {
    return { fixtures: around };
  }
  if (around === undefined) {
    return { fixtures: level };
  }
  if (isEntries(around) && isEntries(level)) {
    return { fixtures: { ...around, ...level } };
  }
  return {
    fixtures: level,
    problem:
      "fixtures read from a file as a whole can't be merged with those of the levels around them: give each of them as an entry, which can be read from a file",
  };
}

function textOf(value: ServiceModelValue | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

// The definitions the mocks of one level replace: each mock, by the node of
// the definition its id refers to.
function mocksOf(mocks: ServiceModelNode | undefined): Map<ServiceModelNode, ServiceModelNode> {
  const byTarget = new Map<ServiceModelNode, ServiceModelNode>();
  for (const mock of childrenOf(mocks, 'Definitions')) {
    if (mock.target !== undefined) {
      byTarget.set(mock.target.target, mock);
    }
  }
  return byTarget;
}

// The mocks of a level, a suite or a test, merged into those of the levels
// around it. A mock of a connector, a workflow or an agent keeps the calls of
// the mock around it, after its own, so that its calls are tried first and
// the level gives only what differs; its other entries replace those around
// it. A mock that says `replace`, and a mock of a model, whose replies are
// one conversation, replace the mock around it as a whole.
function withLevel(
  around: ReadonlyMap<ServiceModelNode, ServiceModelNode>,
  level: ReadonlyMap<ServiceModelNode, ServiceModelNode>,
  modelType: string,
): Map<ServiceModelNode, ServiceModelNode> {
  const merged = new Map(around);
  for (const [target, mock] of level) {
    const outer = around.get(target);
    if (outer === undefined || mock.type === modelType || mock.attributes.replace === true) {
      merged.set(target, mock);
      continue;
    }
    const { replace: _replace, ...kept } = outer.attributes;
    merged.set(target, {
      ...mock,
      attributes: { ...kept, ...mock.attributes },
      children: {
        ...outer.children,
        ...mock.children,
        Calls: [...childrenOf(mock, 'Calls'), ...childrenOf(outer, 'Calls')],
      },
    });
  }
  return merged;
}

// The ids of a workflow's steps, at every depth.
function stepIds(node: ServiceModelNode, ids: string[] = []): string[] {
  for (const child of Object.values(node.children).flat()) {
    if (child.kind === 'step' && child.id !== undefined) {
      ids.push(child.id);
    }
    stepIds(child, ids);
  }
  return ids;
}

// What a test's step, state, item and index give that its workflow doesn't
// have.
function stepProblems(call: ServiceModelNode): string[] {
  const step = textOf(call.attributes.step);
  const state = call.attributes.state;
  const workflow = call.target?.target;
  const given = (['state', 'item', 'index'] as const).filter((name) => call.attributes[name] !== undefined);
  if (workflow === undefined || (step === undefined && given.length === 0)) {
    return [];
  }
  const ids = stepIds(workflow);
  const available = ids.length === 0 ? 'none' : ids.join(', ');
  const problems: string[] = [];
  if (step === undefined) {
    for (const name of given) {
      problems.push(
        name === 'state'
          ? `state is the state before a step, so it needs step: one of ${available}`
          : `${name} is what a step inside a CollectionStep reads, so it needs step: one of ${available}`,
      );
    }
  } else if (!ids.includes(step)) {
    problems.push(`@${call.id ?? ''} has no step '${step}'. Its steps: ${available}`);
  }
  if (typeof state === 'object' && state !== null && !Array.isArray(state)) {
    for (const key of Object.keys(state)) {
      if (!ids.includes(key)) {
        problems.push(`state gives '${key}', which is not a step of @${call.id ?? ''}. Its steps: ${available}`);
      }
    }
  }
  return problems;
}

// What a test's checks give that can't be used, such as a pattern that is
// not a regular expression.
function checkProblems(expect: ServiceModelNode | undefined): string[] {
  const problems: string[] = [];
  for (const [index, check] of childrenOf(expect, 'Checks').entries()) {
    const label = check.id === undefined ? `Check ${index + 1}` : `Check ${check.id}`;
    const matchers = [check.attributes, check.attributes.not];
    const given = Object.keys(check.attributes).filter((name) => name !== 'value' && name !== 'tolerance');
    if (given.length === 0) {
      problems.push(`${label} gives no matcher, so it checks nothing`);
    }
    for (const each of matchers) {
      if (typeof each !== 'object' || each === null || Array.isArray(each)) {
        continue;
      }
      const pattern = (each as Record<string, ServiceModelValue>).matches;
      if (typeof pattern !== 'string') {
        continue;
      }
      try {
        patternOf(pattern);
      } catch (error) {
        problems.push(
          `${label}'s matches is not a regular expression: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
  return problems;
}

// What a level gives the levels inside it: its mocks, merged into those
// around it, its environment, and the suites it is inside.
type Inherited = {
  readonly mocks: ReadonlyMap<ServiceModelNode, ServiceModelNode>;
  readonly env: Readonly<Record<string, string>>;
  readonly process: Readonly<Record<string, unknown>>;
  readonly fixtures: ServiceModelValue | undefined;
  /** What is wrong with what the levels give, such as fixtures that can't be merged. */
  readonly problems: readonly string[];
  readonly suites: readonly SuiteLabel[];
};

// How many times each id of a test or a nested suite is written in a file, at
// any depth: each must be written once, so that a report and --only name one.
function idCounts(suite: ServiceModelNode, suiteType: string, counts = new Map<string, number>()): Map<string, number> {
  for (const entry of childrenOf(suite, 'Tests')) {
    if (entry.id !== undefined) {
      counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
    }
    if (entry.type === suiteType) {
      idCounts(entry, suiteType, counts);
    }
  }
  return counts;
}

/**
 * Plans the tests of a test file, from the model of the script it is
 * attached to: for each test, at any depth of the suites it is nested in,
 * its environment, the nodes built in place of the service's, and the mocks
 * whose use it checks.
 *
 * @param model The script's root, which holds the test file's root block.
 * @param suiteType The type of that block, such as `TestSuite`, whose nested
 *   types are those of its mocks and log, and of which the suites nested in
 *   it are.
 * @throws Error if the model holds no test file.
 */
export function planTests(model: ServiceModelNode, suiteType: string): Plan {
  const suite = childrenOf(model, suiteType)[0];
  if (suite === undefined) {
    throw new Error(`The script holds no ${suiteType}`);
  }
  const service: ServiceModelNode = {
    ...model,
    children: Object.fromEntries(Object.entries(model.children).filter(([name]) => name !== suiteType)),
  };
  const definitions = Object.values(service.children).flat();
  const app = withoutReached(service);
  const modelType = `${suiteType}/Mocks/Model`;
  const counts = idCounts(suite, suiteType);
  const twice = (id: string | undefined) => id !== undefined && (counts.get(id) ?? 0) > 1;

  const plan = (test: ServiceModelNode, inherited: Inherited): PlannedTest => {
    const chosen = withLevel(inherited.mocks, mocksOf(childrenOf(test, 'Mocks')[0]), modelType);
    const substitutes = new Map<ServiceModelNode, ServiceModelNode>();
    const replaced = new Map<ServiceModelNode, ServiceModelNode>();
    for (const [target, mock] of chosen) {
      substitutes.set(target, mock);
      replaced.set(mock, target);
    }
    // Every connector and model is replaced, so that no test reaches a real
    // system: one that no mock names, by a mock without calls or replies.
    for (const definition of definitions) {
      if (substitutes.has(definition)) {
        continue;
      }
      if (definition.kind === 'connector' || definition.kind === 'model') {
        const type = definition.kind === 'connector' ? 'Connector' : 'Model';
        const refusing: ServiceModelNode = {
          type: `${suiteType}/Mocks/${type}`,
          kind: 'mock',
          ...(definition.id === undefined ? {} : { id: definition.id }),
          attributes: {},
          children: {},
        };
        substitutes.set(definition, refusing);
        replaced.set(refusing, definition);
      } else if (definition.kind === 'logger') {
        substitutes.set(definition, { type: `${suiteType}/Log`, kind: 'logger', attributes: {}, children: {} });
      }
    }
    const repeated = [...inherited.suites.map(({ id }) => id), test.id].filter(twice);
    const fixtures = withFixtures(inherited.fixtures, test.attributes.fixtures);
    const problems = [
      ...inherited.problems,
      ...(fixtures.problem === undefined ? [] : [fixtures.problem]),
      ...repeated.map((id) => `The id '${id ?? ''}' is given to more than one test or suite of this file`),
      ...childrenOf(test, 'Workflow').flatMap(stepProblems),
      ...checkProblems(childrenOf(test, 'Expect')[0]),
    ];
    return {
      id: test.id ?? '',
      description: textOf(test.attributes.description),
      source: test.source,
      suites: inherited.suites,
      node: test,
      root: childrenOf(test, 'Command').length > 0 ? app : undefined,
      env: { ...inherited.env, ...stringsOf(test.attributes.env) },
      process: { ...inherited.process, ...entriesOf(test.attributes.process) },
      fixtures: fixtures.fixtures ?? {},
      substitutes,
      mocks: [...replaced.keys()],
      replaced,
      problems,
    };
  };

  // Each suite gives the tests and suites inside it its mocks and its
  // environment, merged into those of the suites around it.
  const walk = (level: ServiceModelNode, inherited: Inherited): PlannedTest[] =>
    childrenOf(level, 'Tests').flatMap((entry) => {
      if (entry.type !== suiteType) {
        return [plan(entry, inherited)];
      }
      const fixtures = withFixtures(inherited.fixtures, entry.attributes.fixtures);
      return walk(entry, {
        mocks: withLevel(inherited.mocks, mocksOf(childrenOf(entry, 'Mocks')[0]), modelType),
        env: { ...inherited.env, ...stringsOf(entry.attributes.env) },
        process: { ...inherited.process, ...entriesOf(entry.attributes.process) },
        fixtures: fixtures.fixtures,
        problems: fixtures.problem === undefined ? inherited.problems : [...inherited.problems, fixtures.problem],
        suites: [
          ...inherited.suites,
          { id: entry.id ?? '', description: textOf(entry.attributes.description), source: entry.source },
        ],
      });
    });

  const tests = walk(suite, {
    mocks: mocksOf(childrenOf(suite, 'Mocks')[0]),
    env: stringsOf(suite.attributes.env),
    process: entriesOf(suite.attributes.process),
    fixtures: suite.attributes.fixtures,
    problems: [],
    suites: [],
  });
  const workflows = new Map(
    definitions.flatMap((definition) =>
      (definition.kind === 'workflow' || definition.kind === 'agent') && definition.id !== undefined
        ? [[definition.id, definition] as const]
        : [],
    ),
  );
  return { service, suite, description: textOf(suite.attributes.description), workflows, tests };
}
