import { State, StateDuplicateError, StateNotFoundError } from './State';

describe('State', () => {
  it('should resolve a nested state', () => {
    const rootState = new State('root');

    const childNode1 = new State('child1');
    childNode1.setValue('value1');

    const childNode2 = new State('child2');
    childNode2.setValue('value2');

    const childNodeA = new State('childA');
    childNodeA.setValue('valueA');

    const childNodeB = new State('childB');
    childNodeB.setValue('valueB');

    childNode2.addState(childNodeA);
    childNode2.addState(childNodeB);

    const childNode3 = new State('child3');
    childNode3.setValue('value3');

    rootState.addState(childNode1);
    rootState.addState(childNode2);
    rootState.addState(childNode3);

    const value = rootState.getValue();

    expect(value).toEqual({
      child1: 'value1',
      child2: {
        childA: 'valueA',
        childB: 'valueB',
      },
      child3: 'value3',
    });
  });

  it('should hydrate a nested object snapshot recursively into child states', () => {
    const rootState = new State('root');
    const snapshot = {
      child1: 'value1',
      child2: {
        childA: 'valueA',
        childB: 'valueB',
      },
      child3: {
        nested: {
          leaf: 'value3',
        },
      },
    };

    rootState.hydrate(snapshot);

    expect(rootState.getValue()).toEqual(snapshot);
    expect(rootState.getState('child1').getValue()).toBe('value1');
    expect(rootState.getState('child2').getValue()).toEqual({
      childA: 'valueA',
      childB: 'valueB',
    });
    expect(rootState.getState('child3').getValue()).toEqual({
      nested: {
        leaf: 'value3',
      },
    });
    expect(
      rootState
        .getState('child3')
        .getState('nested')
        .getState('leaf')
        .getValue(),
    ).toBe('value3');
  });

  it('should hydrate primitive and null snapshots directly onto the node value', () => {
    const stringState = new State('string');
    stringState.hydrate('hello');

    expect(stringState.getValue()).toBe('hello');
    expect(stringState.getStates().size).toBe(0);

    const nullState = new State('null');
    nullState.hydrate(null);

    expect(nullState.getValue()).toBeNull();
  });

  it('should reject duplicate child state ids', () => {
    const parent = new State('parent');
    const child = new State('child');
    parent.addState(child);

    expect(() => {
      parent.addState(new State('child'));
    }).toThrow(StateDuplicateError);
  });

  it('should throw when retrieving a missing child state', () => {
    const parent = new State('parent');

    expect(() => parent.getState('missing')).toThrow(StateNotFoundError);
  });

  it('should invalidate cached aggregate value when child states are added', () => {
    const rootState = new State('root');
    const childState = new State('child');
    childState.setValue('value');

    rootState.setValue('direct-value');
    expect(rootState.getValue()).toBe('direct-value');

    rootState.addState(childState);
    expect(rootState.getValue()).toEqual({ child: 'value' });
  });

  it('should reset the aggregate cache and child state values', () => {
    const rootState = new State('root');
    const childState = new State('child');
    childState.setValue('value');
    rootState.addState(childState);

    expect(rootState.getValue()).toEqual({ child: 'value' });

    rootState.reset();

    expect(rootState.getValue()).toEqual({ child: {} });
    expect(childState.getValue()).toEqual({});
  });
});
