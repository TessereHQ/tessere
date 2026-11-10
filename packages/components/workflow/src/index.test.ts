import { describe, expect, it } from '@jest/globals';
import type { ExpressionContext, ILogger, IResolver } from '@tessere/core';
import { WorkflowParamsError } from '@tessere/core';
import type { FieldType } from '.';
import { DataStep, Field, HaltStep, Workflow, WorkflowResultError } from '.';

const quiet: ILogger = {
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  fatal: () => undefined,
};

function resolver(read: (context: ExpressionContext) => unknown): IResolver {
  return { resolve: (context) => Promise.resolve(read(context)) };
}

function field(
  id: string,
  type: FieldType,
  options: { required?: boolean; default?: unknown } = {},
): Field {
  return new Field(id, type, undefined, options.required, options.default);
}

function workflow(
  steps: (DataStep | HaltStep)[],
  options: { params?: Field[]; result?: Field[] } = {},
): Workflow {
  return new Workflow(
    'greet',
    undefined,
    options.params,
    options.result,
    steps,
    quiet,
  );
}

describe('Workflow', () => {
  it('returns the value of the last step', async () => {
    const greet = workflow(
      [
        new DataStep(
          'greeting',
          resolver(({ config }) => (config as { word: string }).word),
        ),
        new DataStep(
          'message',
          resolver(({ params, state }) => ({
            message: `${(state as { greeting: string }).greeting}, ${(params as { name: string }).name}!`,
          })),
        ),
      ],
      { params: [field('name', 'string')] },
    );
    expect(await greet.run({ name: 'Ada' }, { word: 'Hello' })).toEqual({
      message: 'Hello, Ada!',
    });
  });

  it('gives each step config, params and state, and nothing else', async () => {
    const seen: unknown[] = [];
    const record = (id: string) =>
      new DataStep(
        id,
        resolver((context) => {
          seen.push(structuredClone(context));
          return id;
        }),
      );
    await workflow([record('a'), record('b')]).run({}, { c: 1 });
    expect(seen).toEqual([
      { config: { c: 1 }, params: {}, state: {} },
      { config: { c: 1 }, params: {}, state: { a: 'a' } },
    ]);
  });

  it('applies defaults to parameters', async () => {
    const echo = workflow(
      [
        new DataStep(
          'out',
          resolver(({ params }) => params),
        ),
      ],
      {
        params: [
          field('name', 'string'),
          field('tone', 'string', { default: 'friendly' }),
          field('note', 'string', { required: false }),
        ],
      },
    );
    expect(await echo.run({ name: 'Ada' }, {})).toEqual({
      name: 'Ada',
      tone: 'friendly',
    });
  });

  it('rejects invalid parameters with every problem', async () => {
    const greet = workflow(
      [
        new DataStep(
          'out',
          resolver(() => 1),
        ),
      ],
      {
        params: [
          field('name', 'string'),
          field('age', 'integer'),
          field('email', 'email'),
        ],
      },
    );
    const run = greet.run({ age: 1.5, email: 'nope', extra: true }, {});
    await expect(run).rejects.toBeInstanceOf(WorkflowParamsError);
    await expect(run).rejects.toMatchObject({
      problems: [
        "'extra' is not declared",
        "'name' is required",
        "'age' must be an integer",
        "'email' must be an email",
      ],
    });
  });

  it('rejects parameters that are not an object', async () => {
    await expect(
      workflow([
        new DataStep(
          'out',
          resolver(() => 1),
        ),
      ]).run('x', {}),
    ).rejects.toThrow(
      "The parameters of workflow 'greet' are not valid: The parameters must be an object",
    );
  });

  it('ends early with the result of a halt step whose condition holds', async () => {
    const later: string[] = [];
    const halted = workflow([
      new HaltStep(
        'check',
        resolver(() => true),
        resolver(() => ({ status: 'error' })),
      ),
      new DataStep(
        'never',
        resolver(() => {
          later.push('ran');
          return 1;
        }),
      ),
    ]);
    expect(await halted.run({}, {})).toEqual({ status: 'error' });
    expect(later).toEqual([]);
  });

  it('goes on after a halt step whose condition does not hold', async () => {
    const steps = workflow([
      new HaltStep(
        'check',
        resolver(() => false),
        undefined,
      ),
      new DataStep(
        'next',
        resolver(({ state }) => state),
      ),
    ]);
    expect(await steps.run({}, {})).toEqual({ check: false });
  });

  it('checks the result against its declared fields', async () => {
    const bad = workflow(
      [
        new DataStep(
          'out',
          resolver(() => ({ message: 1 })),
        ),
      ],
      {
        result: [field('message', 'string')],
      },
    );
    await expect(bad.run({}, {})).rejects.toBeInstanceOf(WorkflowResultError);
  });
});
