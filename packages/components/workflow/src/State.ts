import { DomainError } from '@tessere/core';

/**
 * The serialized state of an execution at a point in time, from which it can
 * be restored, for example to continue a durable workflow after a crash.
 */
export type WorkflowSnapshot =
  Record<string, unknown> | string | number | boolean | null;

/**
 * A node of an execution's state: a value of its own, or one built from its
 * child states, by their ids.
 */
export interface IWorkflowState {
  getId(): string;
  getValue(): unknown;
  setValue(value: unknown): void;
  addState(state: IWorkflowState): void;
  getState(id: string): IWorkflowState;
  getStates(): Map<string, IWorkflowState>;
  hydrate(snapshot: WorkflowSnapshot): void;
  reset(): void;
}

export abstract class StateError extends DomainError {}

export class StateNotFoundError extends StateError {
  constructor(id: string) {
    super(`State with id '${id}' not found`);
  }
}

export class StateDuplicateError extends StateError {
  constructor(id: string) {
    super(`State with id '${id}' already exists`);
  }
}

export class State implements IWorkflowState {
  protected id: string;
  protected value: unknown;
  protected states: Map<string, IWorkflowState>;

  constructor(id: string) {
    this.id = id;
    this.value = undefined; // Make sure initial value is undefined
    this.states = new Map();
  }

  getId(): string {
    return this.id;
  }

  getValue(): unknown {
    // If the state value is set then return that value.
    if (this.value !== undefined) {
      return this.value;
    }

    // Otherwise, aggregate the values of the child states.
    const value: Record<string, unknown> = {};

    for (const state of this.states.values()) {
      value[state.getId()] = state.getValue();
    }

    // And cache the aggregated value.
    this.value = value;

    return value;
  }

  setValue(value: unknown): void {
    this.value = value;
  }

  addState(state: IWorkflowState): void {
    if (this.states.has(state.getId())) {
      throw new StateDuplicateError(state.getId());
    }

    // Adding a child should only invalidate this node's aggregate cache.
    this.value = undefined;

    this.states.set(state.getId(), state);
  }

  getState(id: string): IWorkflowState {
    const state = this.states.get(id);

    if (!state) {
      throw new StateNotFoundError(id);
    }

    return state;
  }

  getStates(): Map<string, IWorkflowState> {
    return this.states;
  }

  hydrate(snapshot: WorkflowSnapshot): void {
    if (snapshot !== null && typeof snapshot === 'object') {
      for (const [key, value] of Object.entries(snapshot)) {
        const childState = new State(key);

        if (value !== null && typeof value === 'object') {
          childState.hydrate(value as WorkflowSnapshot);
        } else {
          childState.setValue(value);
        }

        this.addState(childState);
      }
    } else {
      this.setValue(snapshot);
    }
  }

  reset(): void {
    this.value = undefined;

    for (const state of this.getStates().values()) {
      state.reset();
    }
  }
}
