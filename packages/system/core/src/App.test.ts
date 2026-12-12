import { isApp } from './App';
import { isService } from './Service';

const root = {
  getName: () => 'tool',
  getConfig: () => ({}),
  getConnectors: () => [],
  getWorkflows: () => [],
  getWorkflow: () => {
    throw new Error('none');
  },
};

describe('isApp', () => {
  it('accepts a root that runs a command line', () => {
    expect(isApp({ ...root, run: () => Promise.resolve(0) })).toBe(true);
  });

  it('accepts an instance whose methods come from its class', () => {
    class App {
      getConfig(): Record<string, unknown> {
        return {};
      }

      getWorkflow(): never {
        throw new Error('none');
      }

      run(): Promise<number> {
        return Promise.resolve(0);
      }
    }
    expect(isApp(new App())).toBe(true);
  });

  it('refuses a service, and anything else', () => {
    expect(isApp({ ...root, getListeners: () => [] })).toBe(false);
    expect(isApp({ ...root, run: 'yes' })).toBe(false);
    expect(isApp(null)).toBe(false);
    expect(isApp('app')).toBe(false);
  });
});

describe('isService', () => {
  it('accepts a root with listeners', () => {
    expect(isService({ ...root, getListeners: () => [] })).toBe(true);
  });

  it('refuses an app, and anything else', () => {
    expect(isService({ ...root, run: () => Promise.resolve(0) })).toBe(false);
    expect(isService(undefined)).toBe(false);
    expect(isService(42)).toBe(false);
  });
});
