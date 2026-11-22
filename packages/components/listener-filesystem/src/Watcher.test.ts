import { describe, expect, it } from '@jest/globals';
import { baseOf, Watcher } from './Watcher';
import type { ChangeKind } from './Watcher';
import { AgentCall, WorkflowCall } from './WorkflowCall';

function watcherOf(
  paths: string[],
  options: { ignore?: string[]; on?: ChangeKind[]; existing?: boolean; enabled?: boolean } = {},
): Watcher {
  return new Watcher(
    'orders',
    'Orders',
    paths,
    options.ignore,
    options.on,
    options.existing,
    options.enabled,
    new WorkflowCall('import-order', undefined),
    undefined,
  );
}

describe('baseOf', () => {
  it('gives the directory part of a pattern, up to its first wildcard', () => {
    expect(baseOf('inbox/*.json')).toBe('inbox');
    expect(baseOf('inbox/2026/**/*.csv')).toBe('inbox/2026');
    expect(baseOf('*.json')).toBe('.');
    expect(baseOf('**')).toBe('.');
    expect(baseOf('inbox/{a,b}/x.json')).toBe('inbox');
  });

  it("gives a file's own path for a pattern without wildcards", () => {
    expect(baseOf('config/prices.yaml')).toBe('config/prices.yaml');
  });
});

describe('Watcher', () => {
  it('describes itself, with its patterns cleaned up', () => {
    const watcher = watcherOf(['./inbox//*.json', 'config/prices.yaml']);
    expect([watcher.getId(), watcher.getDescription()]).toEqual(['orders', 'Orders']);
    expect(watcher.getPaths()).toEqual(['inbox/*.json', 'config/prices.yaml']);
    expect(watcher.getKinds()).toEqual(['created', 'changed']);
    expect([watcher.takesExisting(), watcher.isEnabled()]).toEqual([false, true]);
    expect(watcher.getCall().getWorkflowId()).toBe('import-order');
    expect(watcher.bases()).toEqual(['inbox', 'config/prices.yaml']);
  });

  it('matches one file, a pattern, files below a directory, or any file', () => {
    expect(watcherOf(['config/prices.yaml']).handles('changed', 'config/prices.yaml', false)).toBe(true);
    expect(watcherOf(['config/prices.yaml']).handles('changed', 'config/other.yaml', false)).toBe(false);
    const json = watcherOf(['inbox/*.json']);
    expect(json.handles('created', 'inbox/a.json', false)).toBe(true);
    expect(json.handles('created', 'inbox/sub/a.json', false)).toBe(false);
    expect(json.handles('created', 'inbox/a.csv', false)).toBe(false);
    const deep = watcherOf(['inbox/**/*.csv']);
    expect(deep.handles('created', 'inbox/a.csv', false)).toBe(true);
    expect(deep.handles('created', 'inbox/x/y/a.csv', false)).toBe(true);
    const any = watcherOf(['**']);
    expect(any.handles('created', 'a/b/c.txt', false)).toBe(true);
    expect(watcherOf(['inbox/*.{json,csv}']).handles('created', 'inbox/a.csv', false)).toBe(true);
  });

  it('leaves out hidden files, unless a pattern names the dot', () => {
    expect(watcherOf(['**']).handles('created', 'inbox/.a.json.1234.tmp', false)).toBe(false);
    expect(watcherOf(['**']).handles('created', '.git/config', false)).toBe(false);
    expect(watcherOf(['inbox/.*']).handles('created', 'inbox/.marker', false)).toBe(true);
  });

  it('leaves out what it ignores, the kinds it does not take, and everything when it is turned off', () => {
    const watcher = watcherOf(['inbox/**'], { ignore: ['inbox/drafts/**'], on: ['deleted'] });
    expect(watcher.handles('deleted', 'inbox/a.json', false)).toBe(true);
    expect(watcher.handles('deleted', 'inbox/drafts/a.json', false)).toBe(false);
    expect(watcher.handles('created', 'inbox/a.json', false)).toBe(false);
    expect(watcherOf(['**'], { enabled: false }).handles('created', 'a.json', false)).toBe(false);
  });

  it('takes the files that were there when the listener started only with existing', () => {
    expect(watcherOf(['*.json']).handles('created', 'a.json', true)).toBe(false);
    expect(watcherOf(['*.json'], { existing: true }).handles('created', 'a.json', true)).toBe(true);
  });

  it('refuses patterns that leave the root, that are not ones, or that negate', () => {
    expect(() => watcherOf(['../*.json'])).toThrow("The pattern '../*.json' leaves the root, in the watcher 'orders'");
    expect(() => watcherOf(['/var/spool/*.json'])).toThrow("The pattern '/var/spool/*.json' is absolute");
    expect(() => watcherOf(['inbox\\*.json'])).toThrow("contains '\\'");
    expect(() => watcherOf(['inbox/*'], { ignore: ['a/../b'] })).toThrow("contains '..'");
    expect(() => watcherOf(['!inbox/*.tmp'])).toThrow("starts with '!': put what to leave out in ignore");
    expect(() => watcherOf(['.'])).toThrow("names no file: give one such as '**'");
    expect(() => watcherOf([7 as unknown as string])).toThrow("The paths of the watcher 'orders' must be strings");
    expect(() => watcherOf([])).toThrow("The watcher 'orders' needs at least one pattern in paths");
  });

  it('refuses a kind of change that is not one', () => {
    expect(() => watcherOf(['*'], { on: ['renamed' as ChangeKind] })).toThrow(
      "The watcher 'orders' takes 'renamed', which is not one of created, changed, deleted",
    );
  });

  it('calls exactly one workflow or agent', () => {
    const workflow = new WorkflowCall('a', undefined);
    const agent = new AgentCall('b', undefined);
    expect(
      () => new Watcher('w', undefined, ['*'], undefined, undefined, undefined, undefined, undefined, undefined),
    ).toThrow("The watcher 'w' calls exactly one workflow or agent");
    expect(
      () => new Watcher('w', undefined, ['*'], undefined, undefined, undefined, undefined, workflow, agent),
    ).toThrow('exactly one');
    expect(
      new Watcher('w', undefined, ['*'], undefined, undefined, undefined, undefined, undefined, agent).getCall().kind,
    ).toBe('agent');
  });
});
