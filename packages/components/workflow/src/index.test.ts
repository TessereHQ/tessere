import { jest } from '@jest/globals';
import type { IEventDispatcher, IResolver } from '@tessere/core';
import { Workflow } from '.';
import { DataStep } from './Step/DataStep';
import { DataResolver } from '@tessere/core';

const mockEventDispatcher: IEventDispatcher = {
  dispatch: jest.fn(),
  addListener: jest.fn(),
};

const greeting: IResolver = {
  resolve: (context) => {
    const state = context.state as Record<string, string>;
    return Promise.resolve(`${state.step1} ${state.step2}`);
  },
};

describe('Workflow', () => {
  it('should execute steps and return the final state', async () => {
    const workflow = new Workflow(
      mockEventDispatcher,
      'test-workflow',
      'A test workflow',
    );

    const step1 = new DataStep(
      mockEventDispatcher,
      'step1',
      'First step',
      new DataResolver('Hello'),
    );
    const step2 = new DataStep(
      mockEventDispatcher,
      'step2',
      'Second step',
      new DataResolver('World'),
    );
    const step3 = new DataStep(
      mockEventDispatcher,
      'step3',
      'Third step',
      greeting,
    );

    workflow.addStep(step1);
    workflow.addStep(step2);
    workflow.addStep(step3);

    const request = {};

    const state = await workflow.getState(request);
    // console.log('state:', state);

    const value = state.getValue();

    expect(value).toEqual({
      step1: 'Hello',
      step2: 'World',
      step3: 'Hello World',
    });
  });

  it('should give each step the state of the steps before it', async () => {
    const workflow = new Workflow(mockEventDispatcher, 'test-workflow');
    const seen = (id: string): DataStep =>
      new DataStep(mockEventDispatcher, id, id, {
        resolve: ({ state }) =>
          Promise.resolve(Object.keys(state as Record<string, unknown>)),
      });

    workflow.addStep(seen('first_step'));
    workflow.addStep(seen('second_step'));
    workflow.addStep(seen('third_step'));

    const state = await workflow.getState({});

    expect(state.getValue()).toEqual({
      first_step: [],
      second_step: ['first_step'],
      third_step: ['first_step', 'second_step'],
    });
  });

  it('should resume from a partial state', async () => {
    const workflow = new Workflow(
      mockEventDispatcher,
      'test-workflow',
      'A test workflow',
    );

    const step1 = new DataStep(
      mockEventDispatcher,
      'step1',
      'First step',
      new DataResolver('Hello'),
    );
    const step2 = new DataStep(
      mockEventDispatcher,
      'step2',
      'Second step',
      new DataResolver('World'),
    );
    const step3 = new DataStep(
      mockEventDispatcher,
      'step3',
      'Third step',
      greeting,
    );

    workflow.addStep(step1);
    workflow.addStep(step2);
    workflow.addStep(step3);

    const request = {};

    const partialState = {
      step1: 'Hello',
    };

    const resumedState = await workflow.getState(request, partialState);

    expect(resumedState.getValue()).toEqual({
      step1: 'Hello',
      step2: 'World',
      step3: 'Hello World',
    });
  });

  it('should resume from a full state', async () => {
    const workflow = new Workflow(
      mockEventDispatcher,
      'test-workflow',
      'A test workflow',
    );

    const step1 = new DataStep(
      mockEventDispatcher,
      'step1',
      'First step',
      new DataResolver('Hello'),
    );
    const step2 = new DataStep(
      mockEventDispatcher,
      'step2',
      'Second step',
      new DataResolver('World'),
    );
    const step3 = new DataStep(
      mockEventDispatcher,
      'step3',
      'Third step',
      greeting,
    );

    workflow.addStep(step1);
    workflow.addStep(step2);
    workflow.addStep(step3);

    const request = {};

    const fullState = {
      step1: 'Hello',
      step2: 'World',
      step3: 'Hello World',
    };

    const finalState = await workflow.getState(request, fullState);

    const finalValue = finalState.getValue();

    expect(finalValue).toEqual({
      step1: 'Hello',
      step2: 'World',
      step3: 'Hello World',
    });
  });
});
