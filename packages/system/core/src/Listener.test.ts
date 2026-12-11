import { isInjectable } from './Listener';

describe('isInjectable', () => {
  it('accepts an object with inject', () => {
    expect(isInjectable({ inject: () => Promise.resolve(null) })).toBe(true);
  });

  it('accepts an instance whose inject comes from its class', () => {
    class Listener {
      inject(): Promise<null> {
        return Promise.resolve(null);
      }
    }
    expect(isInjectable(new Listener())).toBe(true);
  });

  it('refuses anything else', () => {
    expect(isInjectable({ start: () => Promise.resolve() })).toBe(false);
    expect(isInjectable({ inject: 'yes' })).toBe(false);
    expect(isInjectable(null)).toBe(false);
    expect(isInjectable('listener')).toBe(false);
  });
});
